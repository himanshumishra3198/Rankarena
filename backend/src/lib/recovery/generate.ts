import prisma from "../prisma";
import { judge, type Markable } from "../answers";
import { ONLY_SAFE_TO_REVEAL } from "../questionSafety";
import { conceptOf, type ConceptRef } from "../drills/concepts";
import { drillConfig, DRILL_QUESTION_TYPES } from "../drills/config";
import { readSnapshots, type DrillQuestionSnapshot } from "../drills/snapshot";
import { difficultyFallbacks } from "../drills/mastery";
import {
  findOpportunities,
  opportunityBudget,
  transferDifficulty,
  type MarkedQuestion,
  type Opportunity,
} from "./opportunities";
import type { Difficulty, Exam, Language, Subject } from "../../generated/prisma/enums";

/**
 * Building a recovery session from a finished paper.
 *
 * ── When a session may exist at all ────────────────────────────────────
 *
 * Only once the paper's answers are releasable. A recovery session shows the
 * candidate the correct answer and the explanation, so generating one for a
 * contest that is still running would hand out the key — the same leak the
 * practice archive exists to prevent. Two gates, and both are needed:
 *
 *   the attempt is submitted, and the paper itself has finished
 *   each individual question passes ONLY_SAFE_TO_REVEAL
 *
 * The second is not implied by the first. A question can sit in a contest
 * that has ended *and* in a mock that has not been published, and reusing it
 * that way is exactly how a leak would happen.
 *
 * ── What a session is made of ──────────────────────────────────────────
 *
 * Each opportunity becomes two items in order: the original question again,
 * then an unseen question on the same concept. The retry is where the
 * explanation is read; the transfer is where we find out whether any of it
 * stuck. Only the second moves mastery.
 *
 * ── When an opportunity is dropped ─────────────────────────────────────
 *
 * If no unseen variant exists for a concept, the opportunity is recorded in
 * the plan as uncovered and no item is generated for it. The roadmap asks
 * for this to be visible rather than silently padded, and the alternative —
 * offering a question from some other concept and calling it a variant — is
 * the fiction the whole feature is meant to avoid.
 */

export type SourceType = "CONTEST" | "MOCK";

export interface GenerateInput {
  userId: string;
  sourceType: SourceType;
  sourceId: string;
  language?: Language;
  /** Items in the session, counting retries and transfers together. */
  questionCount?: number;
}

export interface UncoveredOpportunity {
  questionId: string;
  conceptId: string;
  conceptLabel: string;
  reason: string;
  why: string;
}

export interface GenerationPlan {
  opportunitiesFound: number;
  opportunitiesUsed: number;
  recoverableMarks: number;
  uncovered: UncoveredOpportunity[];
  bySubject: { subject: Subject; opportunities: number }[];
}

export class RecoveryUnavailable extends Error {
  constructor(
    readonly code:
      | "NO_ATTEMPT"
      | "NOT_SUBMITTED"
      | "PAPER_UNFINISHED"
      | "NOTHING_TO_RECOVER",
    message: string,
  ) {
    super(message);
  }
}

interface PaperQuestion {
  questionId: string;
  marks: number;
  negativeMarks: number;
  subject: Subject;
  topic: string | null;
  difficulty: Difficulty;
  questionType: string;
  exam: Exam;
  correctOption: string | null;
  answerConfig: unknown;
  subtopicSlugs: string[];
}

/** The paper, the answers and whether it is finished enough to recover from. */
async function readSource(input: GenerateInput): Promise<{
  exam: Exam;
  language: Language;
  answers: Record<string, unknown>;
  timeSpent: Record<string, number>;
  questions: PaperQuestion[];
}> {
  const questionSelect = {
    id: true,
    subject: true,
    topic: true,
    difficulty: true,
    questionType: true,
    exam: true,
    correctOption: true,
    answerConfig: true,
    tags: { select: { tag: { select: { category: true, slug: true } } } },
  } as const;

  const shape = (
    rows: { marks: unknown; negativeMarks: unknown; question: Record<string, unknown> }[],
  ): PaperQuestion[] =>
    rows.map((r) => {
      const q = r.question as never as {
        id: string; subject: Subject; topic: string | null; difficulty: Difficulty;
        questionType: string; exam: Exam; correctOption: string | null; answerConfig: unknown;
        tags: { tag: { category: string; slug: string } }[];
      };
      return {
        questionId: q.id,
        marks: Number(r.marks),
        negativeMarks: Number(r.negativeMarks),
        subject: q.subject,
        topic: q.topic,
        difficulty: q.difficulty,
        questionType: q.questionType,
        exam: q.exam,
        correctOption: q.correctOption,
        answerConfig: q.answerConfig,
        subtopicSlugs: q.tags.filter((t) => t.tag.category === "SUBTOPIC").map((t) => t.tag.slug),
      };
    });

  if (input.sourceType === "CONTEST") {
    const p = await prisma.participation.findUnique({
      where: { userId_contestId: { userId: input.userId, contestId: input.sourceId } },
      select: {
        answers: true, timeSpent: true, submittedAt: true, language: true,
        contest: {
          select: {
            exam: true, status: true,
            contestQuestions: { select: { marks: true, negativeMarks: true, question: { select: questionSelect } } },
          },
        },
      },
    });
    if (!p) throw new RecoveryUnavailable("NO_ATTEMPT", "You did not sit this contest.");
    if (!p.submittedAt) throw new RecoveryUnavailable("NOT_SUBMITTED", "That attempt was never submitted.");
    if (p.contest.status !== "ENDED") {
      throw new RecoveryUnavailable(
        "PAPER_UNFINISHED",
        "This contest is still running. Recovery opens once it has ended and the answers are released.",
      );
    }
    return {
      exam: p.contest.exam,
      language: p.language,
      answers: (p.answers ?? {}) as Record<string, unknown>,
      timeSpent: (p.timeSpent ?? {}) as Record<string, number>,
      questions: shape(p.contest.contestQuestions as never),
    };
  }

  const a = await prisma.mockAttempt.findUnique({
    where: { userId_mockTestId: { userId: input.userId, mockTestId: input.sourceId } },
    select: {
      answers: true, timeSpent: true, submittedAt: true, language: true,
      mockTest: {
        select: {
          exam: true, isPublished: true,
          mockTestQuestions: { select: { marks: true, negativeMarks: true, question: { select: questionSelect } } },
        },
      },
    },
  });
  if (!a) throw new RecoveryUnavailable("NO_ATTEMPT", "You did not sit this mock test.");
  if (!a.submittedAt) throw new RecoveryUnavailable("NOT_SUBMITTED", "That attempt was never submitted.");
  if (!a.mockTest.isPublished) {
    throw new RecoveryUnavailable("PAPER_UNFINISHED", "This mock test is not published yet.");
  }
  return {
    exam: a.mockTest.exam,
    language: a.language,
    answers: (a.answers ?? {}) as Record<string, unknown>,
    timeSpent: (a.timeSpent ?? {}) as Record<string, number>,
    questions: shape(a.mockTest.mockTestQuestions as never),
  };
}

/**
 * Every question this candidate has already met, anywhere.
 *
 * "Unseen" has to mean unseen across the whole platform, not just unseen on
 * this paper. A candidate who failed a percentage question in a contest and
 * is handed a percentage question they already answered in a drill last week
 * is being tested on recall, not transfer.
 *
 * And "met" means *shown*, not *answered*. The obvious implementation reads
 * the keys of each attempt's `answers` map, and it is wrong: a question the
 * candidate skipped never appears there, yet they sat in front of it for the
 * length of the paper. Offering it back as their unseen variant would be the
 * worst case of all — the transfer question for a skip would be the very
 * question that was skipped. So the whole paper counts, answered or not.
 */
async function seenQuestionIds(userId: string): Promise<Set<string>> {
  const [participations, mocks, drills, recoveries] = await Promise.all([
    // Every question on every contest paper they sat.
    prisma.contestQuestion.findMany({
      where: { contest: { participations: { some: { userId } } } },
      select: { questionId: true },
    }),
    prisma.mockTestQuestion.findMany({
      where: { mockTest: { attempts: { some: { userId } } } },
      select: { questionId: true },
    }),
    prisma.dailyDrillQuestion.findMany({
      where: { drill: { userId } },
      select: { questionId: true },
    }),
    prisma.recoveryItem.findMany({
      where: { session: { userId } },
      select: { questionId: true },
    }),
  ]);

  const seen = new Set<string>();
  for (const r of [...participations, ...mocks, ...drills, ...recoveries]) {
    if (r.questionId) seen.add(r.questionId);
  }
  return seen;
}

export interface GeneratedSession {
  sessionId: string;
  created: boolean;
}

export async function generateRecoverySession(input: GenerateInput): Promise<GeneratedSession> {
  const existing = await prisma.recoverySession.findUnique({
    where: {
      userId_sourceType_sourceId: {
        userId: input.userId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      },
    },
    select: { id: true },
  });
  if (existing) return { sessionId: existing.id, created: false };

  const source = await readSource(input);
  const cfg = await drillConfig(source.exam);
  const language = input.language ?? source.language;
  const itemBudget = input.questionCount ?? 8;

  // ── Mark the paper again ───────────────────────────────────────────────
  //
  // Through the same `judge` the paper was scored with, rather than trusting
  // a stored verdict, so a multiple-select answer counts here exactly as it
  // did on the day.
  const marked: MarkedQuestion[] = [];
  const conceptById = new Map<string, ConceptRef>();
  for (const q of source.questions) {
    const verdict = judge(
      {
        questionType: q.questionType,
        exam: q.exam,
        correctOption: q.correctOption,
        answerConfig: q.answerConfig,
      } as never as Markable,
      source.answers[q.questionId],
    );
    const concept = conceptOf(
      { subject: q.subject, topic: q.topic, subtopicSlugs: q.subtopicSlugs },
      cfg.conceptGranularity,
    );
    conceptById.set(q.questionId, concept);
    marked.push({
      questionId: q.questionId,
      concept,
      subject: q.subject,
      difficulty: q.difficulty,
      marks: q.marks,
      negativeMarks: q.negativeMarks,
      answered: verdict.answered,
      correct: verdict.correct,
      secondsSpent: Number(source.timeSpent[q.questionId] ?? 0),
    });
  }

  const masteryRows = await prisma.userConceptMastery.findMany({
    where: { userId: input.userId, exam: source.exam },
    select: { conceptId: true, masteryScore: true },
  });
  const mastery = new Map(masteryRows.map((m) => [m.conceptId, m.masteryScore]));

  const opportunities = findOpportunities(marked, mastery);
  if (opportunities.length === 0) {
    throw new RecoveryUnavailable(
      "NOTHING_TO_RECOVER",
      "Nothing to recover from this paper — every question was answered correctly and at pace.",
    );
  }

  // ── Transfer variants ──────────────────────────────────────────────────
  const budget = opportunityBudget(itemBudget);
  const shortlist = opportunities.slice(0, budget);
  const seen = await seenQuestionIds(input.userId);

  const conceptIds = [...new Set(shortlist.map((o) => o.concept.id))];
  const candidates = await prisma.question.findMany({
    where: {
      ...ONLY_SAFE_TO_REVEAL,
      exam: source.exam,
      questionType: { in: DRILL_QUESTION_TYPES },
      drillEnabled: true,
      OR: conceptIds
        .map((id) => shortlist.find((o) => o.concept.id === id)!.concept)
        .map((c) => ({ subject: c.subject, topic: c.topic })),
    },
    select: {
      id: true, subject: true, topic: true, difficulty: true,
      tags: { select: { tag: { select: { category: true, slug: true } } } },
    },
  });

  /**
   * Which of those have a written explanation.
   *
   * Asked as a separate ids-only query rather than selecting `solution`
   * into the list above: the column holds rich text, and pulling it for
   * every candidate to compute one boolean would move megabytes to throw
   * them away. Same approach the drill pool takes, and this returns the
   * smaller side of the split.
   */
  const unexplained = new Set(
    (
      await prisma.question.findMany({
        where: { id: { in: candidates.map((c) => c.id) }, OR: [{ solution: null }, { solution: "" }] },
        select: { id: true },
      })
    ).map((r) => r.id),
  );

  const byConcept = new Map<string, { id: string; difficulty: Difficulty; explained: boolean }[]>();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    const concept = conceptOf(
      {
        subject: c.subject,
        topic: c.topic,
        subtopicSlugs: c.tags.filter((t) => t.tag.category === "SUBTOPIC").map((t) => t.tag.slug),
      },
      cfg.conceptGranularity,
    );
    const list = byConcept.get(concept.id) ?? [];
    list.push({ id: c.id, difficulty: c.difficulty, explained: !unexplained.has(c.id) });
    byConcept.set(concept.id, list);
  }

  interface Planned {
    opportunity: Opportunity;
    transferId: string;
    transferDifficulty: Difficulty;
  }
  const planned: Planned[] = [];
  const uncovered: UncoveredOpportunity[] = [];
  const claimed = new Set<string>();

  for (const o of shortlist) {
    const available = (byConcept.get(o.concept.id) ?? []).filter((c) => !claimed.has(c.id));
    if (available.length === 0) {
      uncovered.push({
        questionId: o.questionId,
        conceptId: o.concept.id,
        conceptLabel: o.concept.label,
        reason: o.reason,
        why: "No unseen question on this concept is released yet.",
      });
      continue;
    }
    /**
     * The band we want, then the nearest bands either side — a variant at
     * the wrong level still tests transfer, where no variant tests nothing.
     *
     * An explained question is preferred at every band before an unexplained
     * one is considered at any. The session's whole shape is retry, read the
     * explanation, then transfer: a variant the candidate gets wrong and
     * learns nothing from wastes the half of the session that was supposed
     * to teach. Preference rather than requirement, because an unexplained
     * variant still measures transfer, and measuring beats not asking.
     */
    const want = transferDifficulty(o);
    const ladder = [want, ...difficultyFallbacks(want)];
    const byPreference = [
      ...ladder.map((d) => available.find((c) => c.difficulty === d && c.explained)),
      ...ladder.map((d) => available.find((c) => c.difficulty === d)),
    ];
    const pick = byPreference.find(Boolean) ?? available[0];
    claimed.add(pick.id);
    planned.push({ opportunity: o, transferId: pick.id, transferDifficulty: pick.difficulty });
  }

  if (planned.length === 0) {
    throw new RecoveryUnavailable(
      "NOTHING_TO_RECOVER",
      "There are mistakes to recover, but no unseen question on those concepts has been released yet.",
    );
  }

  // ── Snapshots ──────────────────────────────────────────────────────────
  const needed = [...new Set(planned.flatMap((p) => [p.opportunity.questionId, p.transferId]))];
  const snapshots = await readSnapshots(needed);

  // A retry whose own question is no longer releasable is dropped rather
  // than shown: the explanation is the point, and we must not reveal it.
  const usable = planned.filter((p) => snapshots.has(p.opportunity.questionId) && snapshots.has(p.transferId));
  for (const p of planned) {
    if (usable.includes(p)) continue;
    uncovered.push({
      questionId: p.opportunity.questionId,
      conceptId: p.opportunity.concept.id,
      conceptLabel: p.opportunity.concept.label,
      reason: p.opportunity.reason,
      why: "This question's answer is not releasable yet — it is still on an unfinished paper.",
    });
  }
  if (usable.length === 0) {
    throw new RecoveryUnavailable(
      "NOTHING_TO_RECOVER",
      "The questions you missed are still on unfinished papers, so their answers cannot be shown yet.",
    );
  }

  const bySubject = new Map<Subject, number>();
  for (const p of usable) bySubject.set(p.opportunity.subject, (bySubject.get(p.opportunity.subject) ?? 0) + 1);

  const plan: GenerationPlan = {
    opportunitiesFound: opportunities.length,
    opportunitiesUsed: usable.length,
    recoverableMarks: Math.round(usable.reduce((n, p) => n + p.opportunity.recoverableMarks, 0) * 100) / 100,
    uncovered,
    bySubject: [...bySubject.entries()].map(([subject, opportunities]) => ({ subject, opportunities })),
  };

  const session = await prisma.recoverySession.create({
    data: {
      userId: input.userId,
      exam: source.exam,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      language,
      itemCount: usable.length * 2,
      recoverableMarks: plan.recoverableMarks,
      plan: plan as never,
      items: {
        create: usable.flatMap((p, i) => {
          const retry = snapshots.get(p.opportunity.questionId)!;
          const transfer = snapshots.get(p.transferId)!;
          return [
            {
              position: i * 2 + 1,
              kind: "RETRY" as const,
              reason: p.opportunity.reason,
              questionId: p.opportunity.questionId,
              originQuestionId: p.opportunity.questionId,
              conceptId: p.opportunity.concept.id,
              difficultyAtAssignment: p.opportunity.difficulty,
              snapshot: retry as never,
            },
            {
              position: i * 2 + 2,
              kind: "TRANSFER" as const,
              reason: p.opportunity.reason,
              questionId: p.transferId,
              originQuestionId: p.opportunity.questionId,
              conceptId: p.opportunity.concept.id,
              difficultyAtAssignment: p.transferDifficulty,
              snapshot: transfer as never,
            },
          ];
        }),
      },
    },
    select: { id: true },
  });

  return { sessionId: session.id, created: true };
}

/** Re-exported so routes can narrow a snapshot without importing drills. */
export type { DrillQuestionSnapshot };
