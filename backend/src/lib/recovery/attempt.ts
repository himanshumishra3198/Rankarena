import prisma from "../prisma";
import { Prisma } from "../../generated/prisma/client";
import type { Difficulty, DrillResult, Exam, Subject } from "../../generated/prisma/enums";
import { evaluate } from "../answers";
import { drillConfig } from "../drills/config";
import { conceptLabel, masteryLevel } from "../drills/concepts";
import { applyAttempt, INITIAL_MASTERY, type MasteryState } from "../drills/mastery";
import { asSnapshot, markableOfSnapshot, type DrillQuestionSnapshot } from "../drills/snapshot";

/**
 * Answering one question in a recovery session.
 *
 * Nearly the same shape as a drill answer — server marks it, one row per
 * item, everything in one transaction behind an advisory lock — with one
 * difference that is the entire point of the feature.
 *
 * ── Why a retry cannot move mastery ────────────────────────────────────
 *
 * A recovery session hands the candidate back a question they have already
 * sat, together with its explanation. Whatever they then type is not
 * evidence that they understand the concept; at best it is evidence that
 * they read the page. Crediting it would mean a candidate could raise their
 * mastery simply by being shown the answer and repeating it, which would
 * make the number meaningless exactly where it matters most — on the
 * concepts they are weakest at.
 *
 * So only a TRANSFER item moves anything. The retry is recorded, shown back,
 * and counted for the session's own progress, and its `masteryDelta` is
 * zero. The roadmap states the rule plainly and it is enforced here rather
 * than by convention: `applyAttempt` is simply not called for a retry.
 */

export interface SubmitRecoveryInput {
  userId: string;
  sessionId: string;
  itemId: string;
  kind: "ANSWER" | "SKIP";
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
  level: string;
}

export interface SubmitRecoveryOutcome {
  duplicate: boolean;
  kind: "RETRY" | "TRANSFER";
  result: DrillResult;
  correct: boolean;
  reveal: { correctOption: string | null; answerConfig: unknown };
  solution: string | null;
  /**
   * Null for a retry, and the client is told why rather than left to wonder
   * whether the update failed.
   */
  mastery: MasteryMovement | null;
  masteryWithheldBecause: string | null;
  answered: number;
  total: number;
  finished: boolean;
}

type Tx = Prisma.TransactionClient;

export class RecoveryItemUnavailable extends Error {
  constructor(readonly code: "NOT_FOUND" | "GONE", message: string) {
    super(message);
  }
}

export async function submitRecoveryAnswer(
  input: SubmitRecoveryInput,
): Promise<SubmitRecoveryOutcome> {
  const now = input.now ?? new Date();
  const time = Math.max(0, Math.round(input.timeTakenSeconds));

  return prisma.$transaction(async (tx) => {
    // Serialises this candidate's recovery writes against each other, so two
    // items on the same concept answered at the same moment cannot both read
    // the same mastery row and lose one update.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`recovery:${input.userId}`})::bigint)`;

    const item = await tx.recoveryItem.findFirst({
      where: { id: input.itemId, sessionId: input.sessionId, session: { userId: input.userId } },
      select: {
        id: true, kind: true, conceptId: true, difficultyAtAssignment: true, snapshot: true,
        attempt: { select: { result: true, answer: true, masteryDelta: true } },
        session: { select: { id: true, exam: true, itemCount: true, startedAt: true } },
      },
    });
    if (!item) throw new RecoveryItemUnavailable("NOT_FOUND", "No such question in this session.");

    const snapshot = asSnapshot(item.snapshot);
    if (!snapshot) {
      throw new RecoveryItemUnavailable("GONE", "This question is no longer readable.");
    }

    const cfg = await drillConfig(item.session.exam);

    // ── Already answered ─────────────────────────────────────────────────
    //
    // Returned unchanged rather than re-marked, so a double tap or a retried
    // request cannot move mastery twice.
    if (item.attempt) {
      const answered = await tx.recoveryAttempt.count({ where: { item: { sessionId: item.session.id } } });
      return {
        duplicate: true,
        kind: item.kind,
        result: item.attempt.result,
        correct: item.attempt.result === "CORRECT",
        reveal: { correctOption: snapshot.correctOption ?? null, answerConfig: snapshot.answerConfig ?? null },
        solution: snapshot.solution,
        mastery: null,
        masteryWithheldBecause:
          item.kind === "RETRY" ? retryNote() : "This answer was already recorded.",
        answered,
        total: item.session.itemCount,
        finished: answered >= item.session.itemCount,
      } satisfies SubmitRecoveryOutcome;
    }

    // ── Mark it ──────────────────────────────────────────────────────────
    const given = input.kind === "SKIP" ? null : input.answer;
    const verdict = evaluate(markableOfSnapshot(snapshot), given);
    const result: DrillResult =
      input.kind === "SKIP" || !verdict.answered ? "SKIPPED" : verdict.correct ? "CORRECT" : "INCORRECT";

    // ── Mastery, for a transfer only ─────────────────────────────────────
    let movement: MasteryMovement | null = null;
    let delta = 0;

    if (item.kind === "TRANSFER") {
      const before = await readMastery(tx, input.userId, item.session.exam, item.conceptId);
      const outcome = applyAttempt(
        before,
        {
          result,
          // The band as assigned, not as the question reads now — an admin
          // reclassifying it must not change what answering it was worth.
          difficulty: item.difficultyAtAssignment as Difficulty,
          timeTakenSeconds: time,
          now,
        },
        cfg,
      );
      delta = outcome.delta;
      await writeMastery(tx, {
        userId: input.userId,
        exam: item.session.exam,
        conceptId: item.conceptId,
        snapshot,
        state: outcome.next,
      });
      movement = {
        conceptId: item.conceptId,
        label: snapshot.topic?.trim() || conceptLabel(item.conceptId, snapshot.subject),
        subject: snapshot.subject,
        before: before.masteryScore,
        after: outcome.next.masteryScore,
        delta: outcome.delta,
        level: masteryLevel(outcome.next.masteryScore).name,
      };
    }

    // The unique index on recovery_item_id is what makes this safe to retry:
    // a concurrent duplicate loses here and the whole transaction, the
    // mastery update included, rolls back.
    await tx.recoveryAttempt.create({
      data: {
        recoveryItemId: item.id,
        answer: given === null || given === undefined ? Prisma.JsonNull : (given as Prisma.InputJsonValue),
        result,
        timeTakenSeconds: time,
        masteryDelta: delta,
      },
    });

    const answered = await tx.recoveryAttempt.count({ where: { item: { sessionId: item.session.id } } });
    const finished = item.session.itemCount > 0 && answered >= item.session.itemCount;

    await tx.recoverySession.update({
      where: { id: item.session.id },
      data: {
        status: finished ? "COMPLETED" : "IN_PROGRESS",
        startedAt: item.session.startedAt ?? now,
        ...(finished ? { completedAt: now } : {}),
      },
    });

    return {
      duplicate: false,
      kind: item.kind,
      result,
      correct: result === "CORRECT",
      reveal: { correctOption: snapshot.correctOption ?? null, answerConfig: snapshot.answerConfig ?? null },
      solution: snapshot.solution,
      mastery: movement,
      masteryWithheldBecause: item.kind === "RETRY" ? retryNote() : null,
      answered,
      total: item.session.itemCount,
      finished,
    } satisfies SubmitRecoveryOutcome;
  });
}

/**
 * What the room tells a candidate after a retry.
 *
 * Said plainly rather than left as a silent absence: somebody who has just
 * answered correctly and seen no movement should know that is the rule, not
 * a bug, and should know what will move it.
 */
function retryNote(): string {
  return "This is the question you already sat, so it does not change your mastery. The next question will.";
}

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
