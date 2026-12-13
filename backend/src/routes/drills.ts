import { Router, Response } from "express";
import { z } from "zod";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import type { Difficulty, Exam, Language, Subject } from "../generated/prisma/enums";
import { parseExamOrNull } from "../lib/exams";
import { parseLanguage } from "../lib/i18n";
import { drillConfig, type DrillConfigValues } from "../lib/drills/config";
import type { MasteryState } from "../lib/drills/mastery";
import {
  conceptStateOf,
  focusFor,
  masterySummary,
  nextFocus,
  nextUpFor,
  outcomeNote,
  type ConceptState,
  type QuestionFocus,
} from "../lib/drills/narrate";
import { conceptLabel, isValidConceptId, masteryLevel, MASTERY_LEVELS } from "../lib/drills/concepts";
import { addDays, istDay } from "../lib/drills/day";
import { ensureDrill, findDrill, DRILL_SELECT } from "../lib/drills/generate";
import { expireIfStale, isSubmitError, submitDrillAnswer } from "../lib/drills/attempt";
import { asSnapshot, presentAnswered, presentUnanswered, snapshotLanguages } from "../lib/drills/snapshot";
import { loadPool } from "../lib/drills/pool";
import { achievementCatalogue, MASTERED_AT, streakAsOf, type UnlockedAchievements } from "../lib/drills/stats";
import type { DrillPlan } from "../lib/drills/select";

/**
 * Daily drills, over HTTP.
 *
 * Every route here is authenticated and scoped to the caller. A drill is one
 * person's training session: there is no route that reads somebody else's,
 * and "not yours" is answered as "not found" rather than "forbidden", because
 * confirming that a drill exists is itself information.
 *
 * The answer key never leaves this process before the candidate has
 * committed. An unanswered question goes out through `presentUnanswered`,
 * which strips both halves of the key; the key and the written solution come
 * back only in the response to the answer itself, and afterwards in the
 * review. That asymmetry is the whole security model of the feature and it
 * lives in two functions rather than at every select.
 */

const router = Router();
router.use(authenticate);

/**
 * Which examination this request is about.
 *
 * `?exam=` wins, so a candidate preparing for both can open either without
 * changing their standing preference; otherwise the preference on the
 * account. Progress is keyed by exam everywhere, so switching between them
 * reads two separate records and cannot blend them.
 */
async function resolveExam(req: AuthRequest): Promise<Exam> {
  const asked = parseExamOrNull(req.query.exam);
  if (asked) return asked;
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { preferredExam: true },
  });
  return user?.preferredExam ?? "SSC_CGL";
}

function planOf(raw: unknown): DrillPlan | null {
  return raw && typeof raw === "object" ? (raw as DrillPlan) : null;
}

/** The card's own figures, which the dashboard renders without the questions. */
async function summarise(
  drill: { id: string; exam: Exam; drillDate: string; status: string; language: Language; totalQuestions: number; plan: unknown; startedAt: Date | null; completedAt: Date | null },
  userId: string,
  today: string,
) {
  const cfg = await drillConfig(drill.exam);
  const [answered, stats] = await Promise.all([
    prisma.drillQuestionAttempt.count({ where: { drillQuestion: { drillId: drill.id } } }),
    prisma.userDrillStats.findUnique({ where: { userId_exam: { userId, exam: drill.exam } } }),
  ]);

  const plan = planOf(drill.plan);
  return {
    id: drill.id,
    exam: drill.exam,
    drillDate: drill.drillDate,
    status: drill.status,
    language: drill.language,
    totalQuestions: drill.totalQuestions,
    answeredCount: answered,
    // Rounded up and never zero: "0 min" on a card with questions on it reads
    // as a bug rather than as a short drill.
    estimatedMinutes: Math.max(1, Math.round((drill.totalQuestions * cfg.secondsPerQuestion) / 60)),
    startedAt: drill.startedAt,
    completedAt: drill.completedAt,
    diagnostic: plan?.diagnostic ?? false,
    focus: plan?.focus ?? [],
    // What the drill is actually made of, by section. The homepage uses it
    // in place of concept names for a diagnostic, which spreads too widely
    // for three names to describe.
    spread: plan?.spread ?? [],
    short: plan?.short ?? false,
    cooldownRelaxed: plan?.cooldownRelaxed ?? false,
    streak: streakAsOf(
      {
        currentStreak: stats?.currentStreak ?? 0,
        longestStreak: stats?.longestStreak ?? 0,
        lastCompletedDate: stats?.lastCompletedDate ?? null,
      },
      today,
    ),
    longestStreak: stats?.longestStreak ?? 0,
    totalDrillsCompleted: stats?.totalDrillsCompleted ?? 0,
  };
}

/**
 * A drill with its questions.
 *
 * One query for the rows, then each question is presented from its own
 * snapshot — answered ones with the key and the solution, unanswered ones
 * without either. The split is per question rather than per drill so that
 * resuming halfway through shows the explanations already earned and gives
 * nothing away about what is still to come.
 */
/**
 * One question in the room's payload.
 *
 * `question` is deliberately loose. An unanswered question and an answered
 * one are genuinely different shapes — one has had its answer key removed —
 * and a union of the two inferred types is unusable at the call site for no
 * gain, because this is a JSON response and the contract that matters is the
 * one on the client. `answered` is the discriminator the client reads.
 */
interface RoomQuestion {
  position: number;
  questionId: string;
  selectionReason: string;
  conceptId: string;
  conceptLabel: string;
  difficulty: string;
  availableLanguages: Language[];
  answered: boolean;
  question: Record<string, unknown>;
  /**
   * Where this candidate stands on the concept, as the engine has it.
   *
   * Sent per question rather than per drill because the room's mastery card
   * tracks the question on screen, and one drill walks through six or seven
   * concepts.
   */
  concept: {
    conceptId: string;
    label: string;
    subject: Subject;
    masteryScore: number;
    level: { level: number; name: string };
    state: ConceptState;
    stateLabel: string;
    totalAttempts: number;
    correctAttempts: number;
    incorrectAttempts: number;
  };
  /** Why the engine chose this one, from the candidate's own record. */
  focus: QuestionFocus;
  bookmarked: boolean;
  /** Admin-authored, and null far more often than not. Answered only. */
  tip: string | null;
  /** What the engine did with the answer. Answered only. */
  outcomeNote: string | null;
  attempt?: {
    answer: unknown;
    result: string;
    timeTakenSeconds: number;
    masteryDelta: number;
    answeredAt: Date;
  };
}

/**
 * Everything the room needs, in four queries.
 *
 * The drill's rows, then — batched across the whole drill rather than per
 * question — the candidate's mastery for the concepts on it, which of its
 * questions they have bookmarked, and any authored tips for those concepts.
 * Per-question lookups here would be three round trips times fifteen.
 */
async function withQuestions(
  drill: { id: string; userId: string; exam: Exam; plan: unknown },
  language: Language,
  cfg: DrillConfigValues,
  now: Date,
): Promise<RoomQuestion[]> {
  const rows = await prisma.dailyDrillQuestion.findMany({
    where: { drillId: drill.id },
    orderBy: { position: "asc" },
    select: {
      id: true,
      questionId: true,
      position: true,
      selectionReason: true,
      conceptId: true,
      difficultyAtAssignment: true,
      snapshot: true,
      attempt: {
        select: { answer: true, result: true, timeTakenSeconds: true, masteryDelta: true, answeredAt: true },
      },
    },
  });

  const conceptIds = [...new Set(rows.map((r) => r.conceptId))];
  const questionIds = rows.map((r) => r.questionId).filter((id): id is string => id !== null);

  const [masteryRows, bookmarks, tips] = await Promise.all([
    prisma.userConceptMastery.findMany({
      where: { userId: drill.userId, exam: drill.exam, conceptId: { in: conceptIds } },
    }),
    questionIds.length
      ? prisma.bookmark.findMany({
          where: { userId: drill.userId, questionId: { in: questionIds } },
          select: { questionId: true },
        })
      : [],
    conceptIds.length
      ? prisma.drillConceptTip.findMany({
          where: { exam: drill.exam, conceptId: { in: conceptIds }, language },
          select: { conceptId: true, tip: true },
        })
      : [],
  ]);

  // Frozen into the plan when the drill was built, so narrating every
  // question costs nothing here. See DrillPlan.priors.
  const priors = planOf(drill.plan)?.priors ?? {};

  const mastery = new Map(masteryRows.map((m) => [m.conceptId, toMasteryState(m)]));
  const bookmarked = new Set(bookmarks.map((b) => b.questionId));
  const tipOf = new Map(tips.map((t) => [t.conceptId, t.tip]));

  return rows.flatMap((r): RoomQuestion[] => {
    const snapshot = asSnapshot(r.snapshot);
    if (!snapshot) return [];

    const label = snapshot.topic?.trim() || conceptLabel(r.conceptId, snapshot.subject);
    const m = mastery.get(r.conceptId) ?? null;
    const state = conceptStateOf(m, cfg, now);

    const base = {
      position: r.position,
      questionId: snapshot.questionId,
      selectionReason: r.selectionReason,
      conceptId: r.conceptId,
      conceptLabel: label,
      difficulty: r.difficultyAtAssignment,
      availableLanguages: snapshotLanguages(snapshot),
      concept: {
        conceptId: r.conceptId,
        label,
        subject: snapshot.subject,
        masteryScore: m?.masteryScore ?? 0,
        level: masteryLevel(m?.masteryScore ?? 0),
        state,
        stateLabel: masterySummary(state),
        totalAttempts: m?.totalAttempts ?? 0,
        correctAttempts: m?.correctAttempts ?? 0,
        incorrectAttempts: m?.incorrectAttempts ?? 0,
      },
      focus: focusFor(r.selectionReason, label, m, cfg, now, priors[r.conceptId] ?? null),
      bookmarked: r.questionId !== null && bookmarked.has(r.questionId),
    };

    if (!r.attempt) {
      return [
        {
          ...base,
          answered: false,
          tip: null,
          outcomeNote: null,
          question: presentUnanswered(snapshot, language) as unknown as Record<string, unknown>,
        },
      ];
    }
    return [
      {
        ...base,
        answered: true,
        // The tip and the engine's note are both post-answer: one is content
        // the candidate has now earned, the other describes what their answer
        // just did.
        tip: tipOf.get(r.conceptId) ?? null,
        outcomeNote: m
          ? outcomeNote(r.attempt.result, label, r.attempt.masteryDelta, m, cfg, now)
          : null,
        question: presentAnswered(snapshot, language) as unknown as Record<string, unknown>,
        attempt: {
          answer: r.attempt.answer,
          result: r.attempt.result,
          timeTakenSeconds: r.attempt.timeTakenSeconds,
          masteryDelta: r.attempt.masteryDelta,
          answeredAt: r.attempt.answeredAt,
        },
      },
    ];
  });
}

/** A stored mastery row, as the pure engine modules want it. */
function toMasteryState(r: {
  masteryScore: number;
  currentDifficulty: Difficulty;
  totalAttempts: number;
  correctAttempts: number;
  incorrectAttempts: number;
  skippedAttempts: number;
  consecutiveCorrect: number;
  consecutiveIncorrect: number;
  avgTimeSeconds: number;
  lastAttemptedAt: Date | null;
  lastCorrectAt: Date | null;
  nextRevisionAt: Date | null;
  revisionStage: number;
}): MasteryState {
  return {
    masteryScore: r.masteryScore,
    currentDifficulty: r.currentDifficulty,
    totalAttempts: r.totalAttempts,
    correctAttempts: r.correctAttempts,
    incorrectAttempts: r.incorrectAttempts,
    skippedAttempts: r.skippedAttempts,
    consecutiveCorrect: r.consecutiveCorrect,
    consecutiveIncorrect: r.consecutiveIncorrect,
    avgTimeSeconds: r.avgTimeSeconds,
    lastAttemptedAt: r.lastAttemptedAt,
    lastCorrectAt: r.lastCorrectAt,
    nextRevisionAt: r.nextRevisionAt,
    revisionStage: r.revisionStage,
  };
}

/** The room payload: the card's figures, the questions, and what is still ahead. */
async function roomPayload(
  drill: { id: string; userId: string; exam: Exam; drillDate: string; status: string; language: Language; totalQuestions: number; plan: unknown; startedAt: Date | null; completedAt: Date | null },
  language: Language,
  today: string,
) {
  const cfg = await drillConfig(drill.exam);
  const now = new Date();
  const questions = await withQuestions(drill, language, cfg, now);

  const remaining = questions
    .filter((q) => !q.answered)
    .map((q) => ({ conceptId: q.conceptId, label: q.conceptLabel }));

  return {
    ...(await summarise(drill, drill.userId, today)),
    language,
    // Summed from the attempts rather than taken from the wall clock: a drill
    // left open overnight has not been sat for fourteen hours, and the
    // session timer must not say so.
    answeredSeconds: questions.reduce((n, q) => n + (q.attempt?.timeTakenSeconds ?? 0), 0),
    nextUp: nextUpFor(remaining),
    questions,
  };
}

// ── GET /drills/today ────────────────────────────────────────────────────
//
// The dashboard card, and the thing that brings a drill into existence.
//
// Generation is lazy and happens here: the first request of the day builds
// the drill, every other request reads it. Nothing runs at midnight, so a
// platform with a hundred thousand accounts does no work for the ninety
// thousand who will not open the app today.
router.get("/today", async (req: AuthRequest, res: Response) => {
  const exam = await resolveExam(req);
  const cfg = await drillConfig(exam);
  const today = istDay();

  if (!cfg.enabled) {
    res.json({ available: false, reason: "DISABLED", exam, drillDate: today, drill: null });
    return;
  }

  const language = parseLanguage(req.query.language);
  const { drill } = await ensureDrill({ userId: req.user!.id, exam, language });

  if (drill.totalQuestions === 0) {
    // Nothing drillable for this exam. Almost always a young platform: a
    // drill reveals its answers, so a question is only eligible once a paper
    // it was written for has finished. Said plainly rather than shown as an
    // empty drill the candidate cannot start.
    res.json({
      available: false,
      reason: "NO_QUESTIONS",
      exam,
      drillDate: drill.drillDate,
      drill: await summarise(drill, req.user!.id, today),
    });
    return;
  }

  res.json({
    available: true,
    exam,
    drillDate: drill.drillDate,
    drill: await summarise(drill, req.user!.id, today),
  });
});

// ── GET /drills/history ──────────────────────────────────────────────────
router.get("/history", async (req: AuthRequest, res: Response) => {
  const exam = await resolveExam(req);
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 60);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const today = istDay();

  const where = { userId: req.user!.id, exam };
  const [total, rows] = await Promise.all([
    prisma.dailyDrill.count({ where }),
    prisma.dailyDrill.findMany({
      where,
      orderBy: { drillDate: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        drillDate: true,
        status: true,
        totalQuestions: true,
        language: true,
        plan: true,
        completedAt: true,
        // Aggregated in the same query rather than per row: a page of thirty
        // drills must not be thirty counts.
        questions: { select: { attempt: { select: { result: true, timeTakenSeconds: true } } } },
      },
    }),
  ]);

  const drills = rows.map((d) => {
    const attempts = d.questions.map((q) => q.attempt).filter((a) => a !== null);
    const correct = attempts.filter((a) => a!.result === "CORRECT").length;
    const wrong = attempts.filter((a) => a!.result === "INCORRECT").length;
    const skipped = attempts.filter((a) => a!.result === "SKIPPED").length;
    const seconds = attempts.reduce((n, a) => n + (a!.timeTakenSeconds ?? 0), 0);
    const plan = planOf(d.plan);
    return {
      id: d.id,
      drillDate: d.drillDate,
      // A past day that was never finished reads as expired here even if no
      // request has yet touched it, so the history does not show stale
      // "in progress" rows for ever.
      status: d.status !== "COMPLETED" && d.drillDate < today ? "EXPIRED" : d.status,
      totalQuestions: d.totalQuestions,
      language: d.language,
      answered: attempts.length,
      correct,
      wrong,
      skipped,
      accuracy: attempts.length ? Math.round((correct / attempts.length) * 100) : null,
      totalSeconds: seconds,
      diagnostic: plan?.diagnostic ?? false,
      focus: (plan?.focus ?? []).map((f) => f.label),
      completedAt: d.completedAt,
    };
  });

  res.json({ exam, total, page, pageSize: limit, pageCount: Math.max(Math.ceil(total / limit), 1), drills });
});

// ── GET /drills/stats ────────────────────────────────────────────────────
//
// The analytics page's single source: the counters, the activity calendar,
// accuracy over time and the mastery spread. One place rather than five
// endpoints, because every chart on that page is drawn from the same walk
// over the candidate's drills.
router.get("/stats", async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const exam = await resolveExam(req);
  const today = istDay();
  const since = addDays(today, -89);

  const [stats, drills, mastery, dueCount] = await Promise.all([
    prisma.userDrillStats.findUnique({ where: { userId_exam: { userId, exam } } }),
    prisma.dailyDrill.findMany({
      where: { userId, exam, drillDate: { gte: since } },
      orderBy: { drillDate: "asc" },
      select: {
        drillDate: true,
        status: true,
        questions: {
          select: {
            difficultyAtAssignment: true,
            attempt: { select: { result: true, timeTakenSeconds: true } },
          },
        },
      },
    }),
    prisma.userConceptMastery.findMany({
      where: { userId, exam },
      select: {
        conceptId: true,
        label: true,
        subject: true,
        masteryScore: true,
        currentDifficulty: true,
        totalAttempts: true,
        correctAttempts: true,
      },
    }),
    prisma.userConceptMastery.count({
      where: { userId, exam, nextRevisionAt: { lte: new Date() } },
    }),
  ]);

  // Day by day: how many questions were attempted and how many were right.
  // Shaped like /profile's heatmap so the existing calendar component renders
  // it with no change.
  const activity: Record<string, number> = {};
  const accuracyOverTime: { date: string; accuracy: number; questions: number }[] = [];
  const difficultyOverTime: { date: string; EASY: number; MEDIUM: number; HARD: number }[] = [];

  for (const d of drills) {
    const attempts = d.questions.filter((q) => q.attempt);
    if (attempts.length === 0) continue;
    activity[d.drillDate] = attempts.length;
    const correct = attempts.filter((q) => q.attempt!.result === "CORRECT").length;
    accuracyOverTime.push({
      date: d.drillDate,
      accuracy: Math.round((correct / attempts.length) * 100),
      questions: attempts.length,
    });
    const mix = { EASY: 0, MEDIUM: 0, HARD: 0 };
    for (const q of attempts) mix[q.difficultyAtAssignment]++;
    difficultyOverTime.push({ date: d.drillDate, ...mix });
  }

  const bySubject = new Map<Subject, { concepts: number; mastery: number; attempts: number; correct: number }>();
  for (const m of mastery) {
    const b = bySubject.get(m.subject) ?? { concepts: 0, mastery: 0, attempts: 0, correct: 0 };
    b.concepts++;
    b.mastery += m.masteryScore;
    b.attempts += m.totalAttempts;
    b.correct += m.correctAttempts;
    bySubject.set(m.subject, b);
  }

  const held = (stats?.achievements ?? {}) as UnlockedAchievements;

  // Counted from the drills themselves rather than from the running totals,
  // because a started-and-abandoned session never reaches the tally that
  // `attempt.ts` keeps when a drill is carried to the end.
  const byStatus = await prisma.dailyDrill.groupBy({
    by: ["status"],
    where: { userId, exam },
    _count: { _all: true },
  });
  const countOf = (st: string) => byStatus.find((r) => r.status === st)?._count._all ?? 0;
  const sessionCounts = {
    completed: countOf("COMPLETED"),
    inProgress: countOf("IN_PROGRESS"),
    expired: countOf("EXPIRED"),
    notStarted: countOf("NOT_STARTED"),
  };

  res.json({
    exam,
    streak: streakAsOf(
      {
        currentStreak: stats?.currentStreak ?? 0,
        longestStreak: stats?.longestStreak ?? 0,
        lastCompletedDate: stats?.lastCompletedDate ?? null,
      },
      today,
    ),
    longestStreak: stats?.longestStreak ?? 0,
    totalDrillsCompleted: stats?.totalDrillsCompleted ?? 0,
    /**
     * Sessions by state, so the overview can stop telling somebody with two
     * open sessions that they have no drills.
     *
     * `totalDrillsCompleted` counts only sessions carried to the end and is
     * the honest answer to "how many have you finished" — but alone it reads
     * as "you have done nothing", which the homepage then contradicts by
     * counting every session that produced an answer. All three are reported
     * so each page can say which it means.
     */
    sessions: sessionCounts,
    totalQuestionsAttempted: stats?.totalQuestionsAttempted ?? 0,
    totalCorrect: stats?.totalCorrect ?? 0,
    totalSkipped: stats?.totalSkipped ?? 0,
    bestAccuracy: stats?.bestAccuracy ?? 0,
    lastCompletedDate: stats?.lastCompletedDate ?? null,
    conceptsTouched: mastery.length,
    conceptsMastered: mastery.filter((m) => m.masteryScore >= MASTERED_AT).length,
    conceptsDue: dueCount,
    activity,
    accuracyOverTime,
    difficultyOverTime,
    subjectMastery: [...bySubject.entries()].map(([subject, b]) => ({
      subject,
      concepts: b.concepts,
      averageMastery: Math.round(b.mastery / Math.max(b.concepts, 1)),
      attempts: b.attempts,
      accuracy: b.attempts ? Math.round((b.correct / b.attempts) * 100) : null,
    })),
    achievements: achievementCatalogue().map((a) => ({ ...a, unlockedAt: held[a.code] ?? null })),
    masteryLevels: MASTERY_LEVELS,
  });
});

// ── GET /drills/mastery ──────────────────────────────────────────────────
//
// Every concept the candidate has met, plus the ones they have not. The
// unattempted ones come from the eligible pool, which is cached and shared,
// so "what is left to learn" costs no more than a cache read.
router.get("/mastery", async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const exam = await resolveExam(req);
  const cfg = await drillConfig(exam);
  const now = new Date();

  const [rows, pool] = await Promise.all([
    prisma.userConceptMastery.findMany({
      where: { userId, exam },
      orderBy: [{ masteryScore: "asc" }, { conceptId: "asc" }],
    }),
    loadPool(exam, cfg.subjects, cfg.conceptGranularity),
  ]);

  const seen = new Set(rows.map((r) => r.conceptId));

  const concepts = rows.map((r) => ({
    conceptId: r.conceptId,
    label: r.label,
    subject: r.subject,
    topic: r.topic,
    masteryScore: r.masteryScore,
    level: masteryLevel(r.masteryScore),
    currentDifficulty: r.currentDifficulty,
    totalAttempts: r.totalAttempts,
    correctAttempts: r.correctAttempts,
    incorrectAttempts: r.incorrectAttempts,
    skippedAttempts: r.skippedAttempts,
    consecutiveCorrect: r.consecutiveCorrect,
    consecutiveIncorrect: r.consecutiveIncorrect,
    accuracy: r.totalAttempts ? Math.round((r.correctAttempts / r.totalAttempts) * 100) : null,
    avgTimeSeconds: r.avgTimeSeconds,
    lastAttemptedAt: r.lastAttemptedAt,
    nextRevisionAt: r.nextRevisionAt,
    revisionStage: r.revisionStage,
    // The four states the brief asks to be told apart.
    state: conceptState(r, cfg.weakThreshold, cfg.strongThreshold, now),
    questionsAvailable: (pool.byConcept.get(r.conceptId) ?? []).length,
  }));

  const unexplored = [...pool.concepts.values()]
    .filter((c) => !seen.has(c.id))
    .map((c) => ({
      conceptId: c.id,
      label: c.label,
      subject: c.subject,
      topic: c.topic,
      masteryScore: 0,
      level: masteryLevel(0),
      state: "NEW" as const,
      questionsAvailable: (pool.byConcept.get(c.id) ?? []).length,
    }))
    .sort((a, b) => a.subject.localeCompare(b.subject) || a.label.localeCompare(b.label));

  res.json({
    exam,
    weakThreshold: cfg.weakThreshold,
    strongThreshold: cfg.strongThreshold,
    concepts,
    unexplored,
    masteryLevels: MASTERY_LEVELS,
  });
});

function conceptState(
  r: { masteryScore: number; consecutiveIncorrect: number; nextRevisionAt: Date | null; totalAttempts: number },
  weak: number,
  strong: number,
  now: Date,
): "NEEDS_WORK" | "DUE" | "MASTERED" | "NEW" | "LEARNING" {
  if (r.totalAttempts === 0) return "NEW";
  if (r.consecutiveIncorrect >= 1 || r.masteryScore < weak) return "NEEDS_WORK";
  if (r.nextRevisionAt && r.nextRevisionAt.getTime() <= now.getTime()) return "DUE";
  if (r.masteryScore >= MASTERED_AT) return "MASTERED";
  return r.masteryScore >= strong ? "MASTERED" : "LEARNING";
}

// ── GET /drills/mastery/:conceptId ───────────────────────────────────────
//
// One concept in detail, with the attempts behind the number — so a mastery
// score is evidence a candidate can inspect rather than a figure they have to
// take on trust.
//
// Declared as a wildcard because a concept id is a slug *path*
// ("QUANT/percentage"), and a single named parameter cannot hold a slash. The
// wildcard reads it as segments and rejoins them, so the readable URL
// /drills/mastery/QUANT/percentage works — and so does the percent-encoded
// form, for a client that encodes the id whole.
router.get("/mastery/*conceptPath", async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const exam = await resolveExam(req);
  const raw = (req.params as Record<string, string | string[]>).conceptPath;
  const conceptId = Array.isArray(raw) ? raw.join("/") : String(raw ?? "");

  if (!isValidConceptId(conceptId)) {
    res.status(400).json({ error: "That is not a concept." });
    return;
  }

  const [row, attempts] = await Promise.all([
    prisma.userConceptMastery.findUnique({
      where: { userId_exam_conceptId: { userId, exam, conceptId } },
    }),
    prisma.dailyDrillQuestion.findMany({
      where: { conceptId, drill: { userId, exam }, attempt: { isNot: null } },
      orderBy: { drill: { drillDate: "desc" } },
      take: 30,
      select: {
        difficultyAtAssignment: true,
        selectionReason: true,
        snapshot: true,
        drill: { select: { id: true, drillDate: true } },
        attempt: { select: { result: true, timeTakenSeconds: true, masteryDelta: true, answeredAt: true } },
      },
    }),
  ]);

  if (!row && attempts.length === 0) {
    res.status(404).json({ error: "You have not practised this concept yet." });
    return;
  }

  res.json({
    exam,
    conceptId,
    label: row?.label ?? conceptLabel(conceptId),
    subject: row?.subject ?? null,
    masteryScore: row?.masteryScore ?? 0,
    level: masteryLevel(row?.masteryScore ?? 0),
    currentDifficulty: row?.currentDifficulty ?? "EASY",
    totalAttempts: row?.totalAttempts ?? 0,
    correctAttempts: row?.correctAttempts ?? 0,
    incorrectAttempts: row?.incorrectAttempts ?? 0,
    skippedAttempts: row?.skippedAttempts ?? 0,
    avgTimeSeconds: row?.avgTimeSeconds ?? 0,
    nextRevisionAt: row?.nextRevisionAt ?? null,
    revisionStage: row?.revisionStage ?? 0,
    history: attempts.map((a) => {
      const snapshot = asSnapshot(a.snapshot);
      return {
        drillId: a.drill.id,
        drillDate: a.drill.drillDate,
        difficulty: a.difficultyAtAssignment,
        selectionReason: a.selectionReason,
        result: a.attempt!.result,
        timeTakenSeconds: a.attempt!.timeTakenSeconds,
        masteryDelta: a.attempt!.masteryDelta,
        answeredAt: a.attempt!.answeredAt,
        questionId: snapshot?.questionId ?? null,
      };
    }),
  });
});

// ── GET /drills/:drillId ─────────────────────────────────────────────────
//
// The drill room's payload: resumable, and safe to re-read at any point. The
// client holds no state it cannot rebuild from this — which is what makes a
// refresh, a second device and a dropped connection all recover the same way.
router.get("/:drillId", async (req: AuthRequest, res: Response) => {
  const drill = await ownDrill(req);
  if (!drill) {
    res.status(404).json({ error: "No such drill." });
    return;
  }
  const today = istDay();
  const status = await expireIfStale(drill, today);
  const language = req.query.language ? parseLanguage(req.query.language) : drill.language;

  res.json(await roomPayload({ ...drill, status }, language, today));
});

// ── POST /drills/:drillId/start ──────────────────────────────────────────
//
// Marks the session begun, and nothing else. Idempotent: a second call does
// not reset the clock or the progress, so two tabs both "starting" is
// harmless.
router.post("/:drillId/start", async (req: AuthRequest, res: Response) => {
  const drill = await ownDrill(req);
  if (!drill) {
    res.status(404).json({ error: "No such drill." });
    return;
  }

  const today = istDay();
  const status = await expireIfStale(drill, today);
  if (status === "EXPIRED") {
    res.status(409).json({ error: "That drill's day has passed. Today's drill is ready instead.", code: "EXPIRED" });
    return;
  }
  if (drill.totalQuestions === 0) {
    res.status(409).json({ error: "This drill has no questions.", code: "NO_QUESTIONS" });
    return;
  }

  const language = req.query.language ? parseLanguage(req.query.language) : drill.language;

  if (status === "NOT_STARTED") {
    await prisma.dailyDrill.update({
      where: { id: drill.id },
      data: { status: "IN_PROGRESS", startedAt: drill.startedAt ?? new Date(), language },
    });
  } else if (language !== drill.language) {
    // Switching language mid-drill is allowed and changes nothing but the
    // reading: the snapshot holds every translation, the question ids do not
    // move, and mastery is credited to the concept either way.
    await prisma.dailyDrill.update({ where: { id: drill.id }, data: { language } });
  }

  const fresh = await findDrill(drill.userId, drill.exam, drill.drillDate);
  res.json(await roomPayload(fresh ?? drill, language, today));
});

/**
 * One answer.
 *
 * The same shape every other submission on the platform uses — a letter, or
 * a list of letters for multiple-select — so `evaluate()` marks a drill
 * answer exactly as it marks a contest one. Deliberately not validated
 * against the question's own format here: `evaluate` marks anything
 * malformed as wrong, and rejecting the request instead would lose a
 * candidate's answer over a client bug.
 */
const answerSchema = z.object({
  answer: z.union([z.string().max(200), z.array(z.string().max(200)).max(8)]),
  timeTakenSeconds: z.number().int().min(0).max(24 * 3600).optional(),
});

const skipSchema = z.object({
  timeTakenSeconds: z.number().int().min(0).max(24 * 3600).optional(),
});

// ── POST /drills/:drillId/questions/:questionId/answer ───────────────────
//
// The one route that marks anything. The verdict, the key and the written
// solution come back in the response and not before it.
router.post("/:drillId/questions/:questionId/answer", async (req: AuthRequest, res: Response) => {
  const parsed = answerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Send an answer as a letter, or a list of letters." });
    return;
  }

  const outcome = await submitDrillAnswer({
    userId: req.user!.id,
    drillId: req.params.drillId as string,
    questionId: req.params.questionId as string,
    kind: "ANSWER",
    answer: parsed.data.answer,
    timeTakenSeconds: parsed.data.timeTakenSeconds ?? 0,
  });
  respondToSubmit(res, outcome);
});

// ── POST /drills/:drillId/questions/:questionId/skip ─────────────────────
//
// A skip is a verdict of its own, not a wrong answer: it costs less mastery,
// is counted apart in every statistic, and still reveals the solution —
// because the point of skipping in a drill is to be shown how it was done.
router.post("/:drillId/questions/:questionId/skip", async (req: AuthRequest, res: Response) => {
  const parsed = skipSchema.safeParse(req.body ?? {});
  const outcome = await submitDrillAnswer({
    userId: req.user!.id,
    drillId: req.params.drillId as string,
    questionId: req.params.questionId as string,
    kind: "SKIP",
    timeTakenSeconds: (parsed.success ? parsed.data.timeTakenSeconds : 0) ?? 0,
  });
  respondToSubmit(res, outcome);
});

function respondToSubmit(res: Response, outcome: Awaited<ReturnType<typeof submitDrillAnswer>>) {
  if (isSubmitError(outcome)) {
    switch (outcome.code) {
      case "NOT_FOUND":
        res.status(404).json({ error: "That question is not in this drill." });
        return;
      case "EXPIRED":
        res.status(409).json({ error: "That drill's day has passed.", code: "EXPIRED" });
        return;
      case "ALREADY_COMPLETE":
        res.status(409).json({ error: "This drill is already finished.", code: "ALREADY_COMPLETE" });
        return;
      default:
        res.status(409).json({ error: "That answer cannot be recorded." });
        return;
    }
  }
  // A duplicate is a success, not an error: the answer of record is returned
  // unchanged so a client that lost the first response can carry on.
  res.json(outcome);
}

// ── GET /drills/:drillId/result ──────────────────────────────────────────
//
// The completion summary, and the review. Readable for any drill of the
// caller's that has been answered at all — including an expired one, because
// the work was still done and the explanations are still worth reading.
router.get("/:drillId/result", async (req: AuthRequest, res: Response) => {
  const drill = await ownDrill(req);
  if (!drill) {
    res.status(404).json({ error: "No such drill." });
    return;
  }

  const today = istDay();
  const status = await expireIfStale(drill, today);
  const language = req.query.language ? parseLanguage(req.query.language) : drill.language;

  const rows = await prisma.dailyDrillQuestion.findMany({
    where: { drillId: drill.id },
    orderBy: { position: "asc" },
    select: {
      position: true,
      conceptId: true,
      selectionReason: true,
      difficultyAtAssignment: true,
      snapshot: true,
      attempt: { select: { answer: true, result: true, timeTakenSeconds: true, masteryDelta: true } },
    },
  });

  const answered = rows.filter((r) => r.attempt);
  if (answered.length === 0) {
    res.status(404).json({ error: "This drill has not been attempted yet." });
    return;
  }

  const correct = answered.filter((r) => r.attempt!.result === "CORRECT").length;
  const wrong = answered.filter((r) => r.attempt!.result === "INCORRECT").length;
  const skipped = answered.filter((r) => r.attempt!.result === "SKIPPED").length;
  const totalSeconds = answered.reduce((n, r) => n + r.attempt!.timeTakenSeconds, 0);

  // Mastery movement, per concept, summed from the deltas actually recorded
  // on each attempt. Never a nominal figure: the brief is explicit that the
  // result page must not present an increase the engine did not calculate.
  const byConcept = new Map<string, { label: string; subject: Subject; delta: number; correct: number; total: number }>();
  for (const r of answered) {
    const snapshot = asSnapshot(r.snapshot);
    const label = snapshot?.topic?.trim() || conceptLabel(r.conceptId, snapshot?.subject);
    const b = byConcept.get(r.conceptId) ?? {
      label,
      subject: (snapshot?.subject ?? "QUANT") as Subject,
      delta: 0,
      correct: 0,
      total: 0,
    };
    b.delta += r.attempt!.masteryDelta;
    b.total++;
    if (r.attempt!.result === "CORRECT") b.correct++;
    byConcept.set(r.conceptId, b);
  }

  const movements = [...byConcept.entries()].map(([conceptId, b]) => ({ conceptId, ...b }));

  // Where each concept now stands, and what is queued for reinforcement.
  const current = await prisma.userConceptMastery.findMany({
    where: { userId: drill.userId, exam: drill.exam, conceptId: { in: [...byConcept.keys()] } },
    select: { conceptId: true, masteryScore: true, nextRevisionAt: true, consecutiveIncorrect: true },
  });
  const nowByConcept = new Map(current.map((c) => [c.conceptId, c]));

  const stats = await prisma.userDrillStats.findUnique({
    where: { userId_exam: { userId: drill.userId, exam: drill.exam } },
  });

  // What tomorrow's drill will prioritise, read off the mastery rows as they
  // stand *now* — the same input the generator will use in the morning, so
  // this is a forecast from the real state rather than a restatement of
  // today's mistakes.
  const cfg = await drillConfig(drill.exam);
  const allMastery = await prisma.userConceptMastery.findMany({
    where: { userId: drill.userId, exam: drill.exam },
    select: {
      conceptId: true,
      label: true,
      subject: true,
      masteryScore: true,
      consecutiveIncorrect: true,
      totalAttempts: true,
      nextRevisionAt: true,
    },
  });
  const upcoming = nextFocus(allMastery, cfg, new Date());

  /**
   * Milestones unlocked by this drill.
   *
   * Taken from the date stamped on each badge rather than from the submit
   * response, so reloading the summary still shows them — the response that
   * carried `newAchievements` is long gone by then. A badge earned on this
   * drill's day is a badge this drill earned: a candidate completes one drill
   * per exam per day, so there is nothing else it could have been.
   */
  const held = (stats?.achievements ?? {}) as Record<string, string>;
  const earnedToday = achievementCatalogue()
    .filter((a) => held[a.code]?.slice(0, 10) === (drill.completedAt ?? new Date()).toISOString().slice(0, 10))
    .map((a) => ({ ...a, unlockedAt: held[a.code] }));

  res.json({
    id: drill.id,
    exam: drill.exam,
    drillDate: drill.drillDate,
    status,
    language,
    totalQuestions: drill.totalQuestions,
    answered: answered.length,
    correct,
    wrong,
    skipped,
    accuracy: Math.round((correct / answered.length) * 100),
    /**
     * Accuracy over the questions actually attempted.
     *
     * A skip is not a wrong answer anywhere else in this feature, so counting
     * it against accuracy here would contradict the engine — and would punish
     * the candidate twice for running out of time. Both figures are sent:
     * this is the headline, `accuracy` is the share of the whole drill.
     */
    accuracyAnswered:
      correct + wrong > 0 ? Math.round((correct / (correct + wrong)) * 100) : null,
    attemptedCount: correct + wrong,
    totalSeconds,
    averageSeconds: Math.round(totalSeconds / answered.length),
    diagnostic: planOf(drill.plan)?.diagnostic ?? false,
    streak: streakAsOf(
      {
        currentStreak: stats?.currentStreak ?? 0,
        longestStreak: stats?.longestStreak ?? 0,
        lastCompletedDate: stats?.lastCompletedDate ?? null,
      },
      today,
    ),
    longestStreak: stats?.longestStreak ?? 0,
    totalDrillsCompleted: stats?.totalDrillsCompleted ?? 0,
    // Improved, and needing work, read off this drill's own results — then
    // ordered by the size of the movement so the lists are about today.
    masteryChanges: movements
      .map((m) => ({
        ...m,
        masteryScore: nowByConcept.get(m.conceptId)?.masteryScore ?? null,
        level: masteryLevel(nowByConcept.get(m.conceptId)?.masteryScore ?? 0),
      }))
      .sort((a, b) => b.delta - a.delta || a.label.localeCompare(b.label)),
    needsPractice: movements
      .filter((m) => m.correct < m.total)
      .map((m) => ({
        conceptId: m.conceptId,
        label: m.label,
        subject: m.subject,
        missed: m.total - m.correct,
        nextRevisionAt: nowByConcept.get(m.conceptId)?.nextRevisionAt ?? null,
      }))
      .sort((a, b) => b.missed - a.missed || a.label.localeCompare(b.label)),
    // Named separately from `needsPractice`, which is about today: this is
    // what the next drill will actually open with, reinforcement and revision
    // alike.
    nextFocus: upcoming,
    achievementsEarned: earnedToday,
    questions: rows.flatMap((r) => {
      const snapshot = asSnapshot(r.snapshot);
      if (!snapshot) return [];
      return [
        {
          position: r.position,
          questionId: snapshot.questionId,
          conceptId: r.conceptId,
          conceptLabel: snapshot.topic?.trim() || conceptLabel(r.conceptId, snapshot.subject),
          selectionReason: r.selectionReason,
          difficulty: r.difficultyAtAssignment,
          availableLanguages: snapshotLanguages(snapshot),
          // The paper is over for this question either way: an unanswered one
          // on a finished or expired drill can be read with its solution,
          // which is the only useful thing left to do with it.
          question: presentAnswered(snapshot, language),
          attempt: r.attempt
            ? {
                answer: r.attempt.answer,
                result: r.attempt.result,
                timeTakenSeconds: r.attempt.timeTakenSeconds,
                masteryDelta: r.attempt.masteryDelta,
              }
            : null,
        },
      ];
    }),
  });
});

/**
 * The caller's own drill, by id.
 *
 * The ownership check is the `where`, not a comparison afterwards, so there
 * is no branch in which a drill belonging to somebody else is read into
 * memory at all.
 */
async function ownDrill(req: AuthRequest) {
  const id = req.params.drillId as string;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return prisma.dailyDrill.findFirst({
    where: { id, userId: req.user!.id },
    select: DRILL_SELECT,
  });
}

export default router;
