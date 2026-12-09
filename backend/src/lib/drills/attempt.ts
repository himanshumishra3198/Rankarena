import prisma from "../prisma";
import { Prisma } from "../../generated/prisma/client";
import type { Difficulty, DrillResult, Exam, Language, Subject } from "../../generated/prisma/enums";
import { evaluate } from "../answers";
import { drillConfig } from "./config";
import { conceptLabel, masteryLevel } from "./concepts";
import { conceptStateOf, masterySummary, outcomeNote } from "./narrate";
import { istDay } from "./day";
import { applyAttempt, INITIAL_MASTERY, type MasteryState } from "./mastery";
import { asSnapshot, markableOfSnapshot, type DrillQuestionSnapshot } from "./snapshot";
import {
  advanceStreak,
  MASTERED_AT,
  newAchievements,
  type UnlockedAchievements,
} from "./stats";

/**
 * Submitting one answer.
 *
 * ── The three things this has to get right ─────────────────────────────
 *
 *  1. The server marks the answer. The client is told whether it was right
 *     only after it has told the server what it chose, and the key never
 *     leaves the server before that. A drill that trusted the client's own
 *     verdict would be a mastery score anybody could type.
 *
 *  2. An answer is final. One row per drill question, enforced by a unique
 *     index, so a resubmission — a retry, a second tab, a double tap — finds
 *     the existing row and returns it unchanged. Mastery therefore moves
 *     exactly once per question, whatever the network does.
 *
 *  3. The answer, the mastery update, the drill's status and the streak all
 *     move together or not at all. They are one transaction, and the
 *     candidate's drill writes are serialised against each other by a
 *     Postgres advisory lock — without which two questions on the same
 *     concept answered at the same moment would read the same mastery row and
 *     one update would be lost.
 */

export type SubmitKind = "ANSWER" | "SKIP";

export interface SubmitInput {
  userId: string;
  drillId: string;
  questionId: string;
  kind: SubmitKind;
  /** A letter, or a list of letters for multiple-select. Ignored for a skip. */
  answer?: unknown;
  timeTakenSeconds: number;
  now?: Date;
}

export interface MasteryMovement {
  conceptId: string;
  label: string;
  subject: Subject;
  before: number;
  after: number;
  delta: number;
  level: { level: number; name: string };
  difficultyChange: "UP" | "DOWN" | "SAME";
  nextRevisionAt: Date | null;
}

export interface CompletionSummary {
  currentStreak: number;
  longestStreak: number;
  totalDrillsCompleted: number;
  /** Badges unlocked by this completion, as codes. */
  newAchievements: string[];
}

export interface SubmitOutcome {
  /** True when the answer was already on record and nothing was changed. */
  duplicate: boolean;
  result: DrillResult;
  correct: boolean;
  /** The key, now that the candidate has committed. */
  reveal: { correctOption: string | null; correctOptions: string[] | null };
  solution: string | null;
  /**
   * The admin-authored note for this concept, if one has been written.
   *
   * Null far more often than not, and deliberately: a tip invented from the
   * concept's name would be the fabricated personalisation this feature is
   * specifically not meant to produce.
   */
  tip: string | null;
  /** What the engine did next, as a fact rather than encouragement. */
  outcomeNote: string | null;
  /** Where the concept now stands, for the room's mastery card. */
  conceptState: { state: string; label: string };
  mastery: MasteryMovement;
  answeredCount: number;
  totalQuestions: number;
  drillStatus: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED" | "EXPIRED";
  /** Present only on the answer that finished the drill. */
  completion: CompletionSummary | null;
  timeTakenSeconds: number;
}

export type SubmitError =
  | { code: "NOT_FOUND" }
  | { code: "NOT_IN_DRILL" }
  | { code: "EXPIRED" }
  | { code: "ALREADY_COMPLETE" };

export function isSubmitError(x: SubmitOutcome | SubmitError): x is SubmitError {
  return (x as SubmitError).code !== undefined;
}

/** Seconds a single question may claim, so a tab left open overnight cannot
 * poison the concept's pace baseline. */
const MAX_TIME_SECONDS = 30 * 60;

export async function submitDrillAnswer(input: SubmitInput): Promise<SubmitOutcome | SubmitError> {
  const now = input.now ?? new Date();
  const today = istDay(now);
  const time = Math.min(Math.max(Math.round(input.timeTakenSeconds || 0), 0), MAX_TIME_SECONDS);

  return prisma.$transaction(async (tx) => {
    // One candidate's drill writes, serialised. Scoped to the user rather
    // than the row, because a completion touches mastery, the drill and the
    // stats row together and all three have to be consistent.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`drill:${input.userId}`})::bigint)`;

    const dq = await tx.dailyDrillQuestion.findFirst({
      where: { drillId: input.drillId, questionId: input.questionId },
      select: {
        id: true,
        conceptId: true,
        difficultyAtAssignment: true,
        snapshot: true,
        attempt: { select: { id: true, result: true, answer: true, masteryDelta: true, timeTakenSeconds: true } },
        drill: {
          select: {
            id: true,
            userId: true,
            exam: true,
            drillDate: true,
            status: true,
            totalQuestions: true,
            startedAt: true,
            // The language the drill is being read in, so the concept tip
            // comes back in that language or not at all.
            language: true,
          },
        },
      },
    });

    // Ownership is checked here and not by the caller: a drill id is a uuid,
    // but "somebody else's drill" must read as "no such drill" rather than
    // confirming it exists.
    if (!dq || dq.drill.userId !== input.userId) return { code: "NOT_FOUND" as const };

    const snapshot = asSnapshot(dq.snapshot);
    if (!snapshot) return { code: "NOT_FOUND" as const };

    const cfg = await drillConfig(dq.drill.exam);

    // ── Already answered ─────────────────────────────────────────────────
    //
    // Returned as the answer of record, with the key, so a client that lost
    // the response to its first attempt can carry on. `duplicate` is true and
    // nothing is written.
    if (dq.attempt) {
      const mastery = await readMastery(tx, input.userId, dq.drill.exam, dq.conceptId);
      const answeredCount = await tx.drillQuestionAttempt.count({
        where: { drillQuestion: { drillId: dq.drill.id } },
      });
      const state = conceptStateOf(mastery, cfg, now);
      return {
        duplicate: true,
        result: dq.attempt.result,
        correct: dq.attempt.result === "CORRECT",
        reveal: revealFromSnapshot(snapshot),
        solution: snapshot.solution,
        tip: await tipFor(tx, dq.drill.exam, dq.conceptId, dq.drill.language),
        outcomeNote: outcomeNote(
          dq.attempt.result,
          labelOf(dq.conceptId, snapshot),
          dq.attempt.masteryDelta,
          mastery,
          cfg,
          now,
        ),
        conceptState: { state, label: masterySummary(state) },
        mastery: movementOf(dq.conceptId, snapshot, mastery, mastery, 0, "SAME"),
        answeredCount,
        totalQuestions: dq.drill.totalQuestions,
        drillStatus: dq.drill.status,
        completion: null,
        timeTakenSeconds: dq.attempt.timeTakenSeconds,
      } satisfies SubmitOutcome;
    }

    // ── Still open? ──────────────────────────────────────────────────────
    //
    // A drill from a past day is closed. Answers already given are kept and
    // still reviewable; new ones are refused, because crediting them would
    // let a candidate keep yesterday's drill open and farm it.
    if (dq.drill.status === "COMPLETED") return { code: "ALREADY_COMPLETE" as const };
    if (dq.drill.status === "EXPIRED" || dq.drill.drillDate < today) {
      if (dq.drill.status !== "EXPIRED") {
        await tx.dailyDrill.update({ where: { id: dq.drill.id }, data: { status: "EXPIRED" } });
      }
      return { code: "EXPIRED" as const };
    }

    // ── Mark it ──────────────────────────────────────────────────────────
    const given = input.kind === "SKIP" ? null : input.answer;
    const verdict = evaluate(markableOfSnapshot(snapshot), given);
    const result: DrillResult = input.kind === "SKIP" || !verdict.answered
      ? "SKIPPED"
      : verdict.correct
        ? "CORRECT"
        : "INCORRECT";

    // ── Move the concept ─────────────────────────────────────────────────
    const before = await readMastery(tx, input.userId, dq.drill.exam, dq.conceptId);
    const outcome = applyAttempt(
      before,
      {
        result,
        // The difficulty as the question was assigned, not as the question
        // reads now: an admin reclassifying a question must not retroactively
        // change what answering it was worth.
        difficulty: dq.difficultyAtAssignment as Difficulty,
        timeTakenSeconds: time,
        now,
      },
      cfg,
    );

    await writeMastery(tx, {
      userId: input.userId,
      exam: dq.drill.exam,
      conceptId: dq.conceptId,
      snapshot,
      state: outcome.next,
    });

    // The unique index on drill_question_id is what makes this safe to retry:
    // a concurrent duplicate loses here and the whole transaction, mastery
    // update included, rolls back.
    await tx.drillQuestionAttempt.create({
      data: {
        drillQuestionId: dq.id,
        answer: given === null || given === undefined ? Prisma.JsonNull : (given as Prisma.InputJsonValue),
        result,
        timeTakenSeconds: time,
        masteryDelta: outcome.delta,
      },
    });

    // ── The drill's own state ────────────────────────────────────────────
    const answeredCount = await tx.drillQuestionAttempt.count({
      where: { drillQuestion: { drillId: dq.drill.id } },
    });
    const finished = dq.drill.totalQuestions > 0 && answeredCount >= dq.drill.totalQuestions;

    await tx.dailyDrill.update({
      where: { id: dq.drill.id },
      data: {
        status: finished ? "COMPLETED" : "IN_PROGRESS",
        startedAt: dq.drill.startedAt ?? now,
        ...(finished ? { completedAt: now } : {}),
      },
    });

    const completion = finished
      ? await completeDrill(tx, {
          userId: input.userId,
          exam: dq.drill.exam,
          drillId: dq.drill.id,
          day: dq.drill.drillDate,
          now,
        })
      : null;

    const nextState = conceptStateOf(outcome.next, cfg, now);
    return {
      duplicate: false,
      result,
      correct: result === "CORRECT",
      reveal: revealFromSnapshot(snapshot),
      solution: snapshot.solution,
      tip: await tipFor(tx, dq.drill.exam, dq.conceptId, dq.drill.language),
      outcomeNote: outcomeNote(
        result,
        labelOf(dq.conceptId, snapshot),
        outcome.delta,
        outcome.next,
        cfg,
        now,
      ),
      conceptState: { state: nextState, label: masterySummary(nextState) },
      mastery: movementOf(dq.conceptId, snapshot, before, outcome.next, outcome.delta, outcome.difficultyChange),
      answeredCount,
      totalQuestions: dq.drill.totalQuestions,
      drillStatus: finished ? "COMPLETED" : "IN_PROGRESS",
      completion,
      timeTakenSeconds: time,
    } satisfies SubmitOutcome;
  });
}

type Tx = Prisma.TransactionClient;

async function readMastery(tx: Tx, userId: string, exam: Exam, conceptId: string): Promise<MasteryState> {
  const row = await tx.userConceptMastery.findUnique({
    where: { userId_exam_conceptId: { userId, exam, conceptId } },
  });
  if (!row) return { ...INITIAL_MASTERY };
  return {
    masteryScore: row.masteryScore,
    currentDifficulty: row.currentDifficulty,
    totalAttempts: row.totalAttempts,
    correctAttempts: row.correctAttempts,
    incorrectAttempts: row.incorrectAttempts,
    skippedAttempts: row.skippedAttempts,
    consecutiveCorrect: row.consecutiveCorrect,
    consecutiveIncorrect: row.consecutiveIncorrect,
    avgTimeSeconds: row.avgTimeSeconds,
    lastAttemptedAt: row.lastAttemptedAt,
    lastCorrectAt: row.lastCorrectAt,
    nextRevisionAt: row.nextRevisionAt,
    revisionStage: row.revisionStage,
  };
}

async function writeMastery(
  tx: Tx,
  args: { userId: string; exam: Exam; conceptId: string; snapshot: DrillQuestionSnapshot; state: MasteryState },
): Promise<void> {
  const { userId, exam, conceptId, snapshot, state } = args;
  // The label and subject are denormalised from the question so the mastery
  // list reads without joining the bank. Refreshed on every write, so a
  // retitled topic catches up rather than showing its old name for ever.
  const label = snapshot.topic?.trim() || conceptLabel(conceptId, snapshot.subject);
  const data = {
    subject: snapshot.subject,
    topic: snapshot.topic,
    label,
    masteryScore: state.masteryScore,
    currentDifficulty: state.currentDifficulty,
    totalAttempts: state.totalAttempts,
    correctAttempts: state.correctAttempts,
    incorrectAttempts: state.incorrectAttempts,
    skippedAttempts: state.skippedAttempts,
    consecutiveCorrect: state.consecutiveCorrect,
    consecutiveIncorrect: state.consecutiveIncorrect,
    avgTimeSeconds: state.avgTimeSeconds,
    lastAttemptedAt: state.lastAttemptedAt,
    lastCorrectAt: state.lastCorrectAt,
    nextRevisionAt: state.nextRevisionAt,
    revisionStage: state.revisionStage,
  };
  await tx.userConceptMastery.upsert({
    where: { userId_exam_conceptId: { userId, exam, conceptId } },
    create: { userId, exam, conceptId, ...data },
    update: data,
  });
}

/**
 * Closing out a finished drill.
 *
 * Reads the drill's own attempts rather than taking counters from the caller,
 * so the figures in the stats row and the figures on the result page cannot
 * disagree. Guarded by `lastCompletedDate`: completing a day already recorded
 * leaves the streak and the totals alone, which is what makes the whole
 * submit path safe to retry.
 */
async function completeDrill(
  tx: Tx,
  args: { userId: string; exam: Exam; drillId: string; day: string; now: Date },
): Promise<CompletionSummary> {
  const { userId, exam, drillId, day, now } = args;

  const attempts = await tx.drillQuestionAttempt.findMany({
    where: { drillQuestion: { drillId } },
    select: { result: true },
  });
  const correct = attempts.filter((a) => a.result === "CORRECT").length;
  const skipped = attempts.filter((a) => a.result === "SKIPPED").length;
  const accuracy = attempts.length ? Math.round((correct / attempts.length) * 100) : 0;

  const existing = await tx.userDrillStats.findUnique({ where: { userId_exam: { userId, exam } } });
  const held = (existing?.achievements ?? {}) as UnlockedAchievements;

  // Already recorded for this day. The drill is complete either way; the
  // counters simply do not move a second time.
  const alreadyCounted = existing?.lastCompletedDate === day;

  const streak = advanceStreak(
    {
      currentStreak: existing?.currentStreak ?? 0,
      longestStreak: existing?.longestStreak ?? 0,
      lastCompletedDate: existing?.lastCompletedDate ?? null,
    },
    day,
  );

  const totals = {
    totalDrillsCompleted: (existing?.totalDrillsCompleted ?? 0) + (alreadyCounted ? 0 : 1),
    totalQuestionsAttempted: (existing?.totalQuestionsAttempted ?? 0) + (alreadyCounted ? 0 : attempts.length),
    totalCorrect: (existing?.totalCorrect ?? 0) + (alreadyCounted ? 0 : correct),
    totalSkipped: (existing?.totalSkipped ?? 0) + (alreadyCounted ? 0 : skipped),
    bestAccuracy: Math.max(existing?.bestAccuracy ?? 0, accuracy),
  };

  const mastered = await tx.userConceptMastery.findMany({
    where: { userId, exam, masteryScore: { gte: MASTERED_AT } },
    select: { subject: true },
  });
  const masteredBySubject: Partial<Record<Subject, number>> = {};
  for (const m of mastered) masteredBySubject[m.subject] = (masteredBySubject[m.subject] ?? 0) + 1;

  const fresh = newAchievements(
    held,
    {
      totalDrillsCompleted: totals.totalDrillsCompleted,
      totalQuestionsAttempted: totals.totalQuestionsAttempted,
      currentStreak: streak.currentStreak,
      longestStreak: streak.longestStreak,
      conceptsMastered: mastered.length,
      lastDrillAccuracy: accuracy,
      perfectDrill: attempts.length > 0 && correct === attempts.length,
      masteredBySubject,
    },
    now,
  );

  const achievements = { ...held, ...fresh };

  await tx.userDrillStats.upsert({
    where: { userId_exam: { userId, exam } },
    create: {
      userId,
      exam,
      currentStreak: streak.currentStreak,
      longestStreak: streak.longestStreak,
      lastCompletedDate: streak.lastCompletedDate,
      ...totals,
      achievements: achievements as Prisma.InputJsonValue,
    },
    update: {
      currentStreak: streak.currentStreak,
      longestStreak: streak.longestStreak,
      lastCompletedDate: streak.lastCompletedDate,
      ...totals,
      achievements: achievements as Prisma.InputJsonValue,
    },
  });

  return {
    currentStreak: streak.currentStreak,
    longestStreak: streak.longestStreak,
    totalDrillsCompleted: totals.totalDrillsCompleted,
    newAchievements: Object.keys(fresh),
  };
}

/** The authored tip for a concept, in the language the drill is being read in. */
async function tipFor(tx: Tx, exam: Exam, conceptId: string, language: Language): Promise<string | null> {
  const row = await tx.drillConceptTip.findUnique({
    where: { exam_conceptId_language: { exam, conceptId, language } },
    select: { tip: true },
  });
  return row?.tip ?? null;
}

function labelOf(conceptId: string, snapshot: DrillQuestionSnapshot): string {
  return snapshot.topic?.trim() || conceptLabel(conceptId, snapshot.subject);
}

function revealFromSnapshot(s: DrillQuestionSnapshot): { correctOption: string | null; correctOptions: string[] | null } {
  if (s.questionType === "MSQ") {
    const cfg = s.answerConfig as { correct?: string[] } | null;
    return { correctOption: null, correctOptions: cfg?.correct ?? [] };
  }
  return { correctOption: s.correctOption, correctOptions: null };
}

function movementOf(
  conceptId: string,
  snapshot: DrillQuestionSnapshot,
  before: MasteryState,
  after: MasteryState,
  delta: number,
  difficultyChange: "UP" | "DOWN" | "SAME",
): MasteryMovement {
  return {
    conceptId,
    label: snapshot.topic?.trim() || conceptLabel(conceptId, snapshot.subject),
    subject: snapshot.subject,
    before: before.masteryScore,
    after: after.masteryScore,
    delta,
    level: masteryLevel(after.masteryScore),
    difficultyChange,
    nextRevisionAt: after.nextRevisionAt,
  };
}

/**
 * Marks a stale drill expired.
 *
 * Called on reads rather than by a sweep, the same way contests are settled:
 * there is no scheduler in this deployment, and a status that only a cron
 * could set would simply never be set. Idempotent, and a no-op for a drill
 * that is current or already finished.
 */
export async function expireIfStale(
  drill: { id: string; drillDate: string; status: string },
  today: string = istDay(),
): Promise<"NOT_STARTED" | "IN_PROGRESS" | "COMPLETED" | "EXPIRED"> {
  const status = drill.status as "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED" | "EXPIRED";
  if (status === "COMPLETED" || status === "EXPIRED") return status;
  if (drill.drillDate >= today) return status;
  await prisma.dailyDrill.update({ where: { id: drill.id }, data: { status: "EXPIRED" } });
  return "EXPIRED";
}
