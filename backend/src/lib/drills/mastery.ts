import type { Difficulty } from "../../generated/prisma/enums";
import type { DrillConfigValues, MasteryParams } from "./config";

/**
 * What one answer does to what a candidate knows.
 *
 * Pure functions over plain values, no database and no clock of their own —
 * every input is passed in. That is what makes the engine testable: a
 * thirty-day simulation is thirty calls to `applyAttempt` with a moving
 * `now`, and the result is deterministic.
 *
 * Three rules shape everything here, and they come from how people actually
 * learn rather than from what is easy to compute:
 *
 *  1. No single attempt means much. One answer is capped in how far it can
 *     move the score, and the score is capped by a ceiling that rises with
 *     the attempt count, so "Mastered" is unreachable without a real record.
 *  2. Being right slowly is not the same as being right. A correct answer
 *     well over the candidate's own pace on that concept holds the level
 *     rather than advancing it.
 *  3. A skip is not a wrong answer. It costs less, is counted separately,
 *     and does not break a correct streak into an incorrect one.
 *
 * And one non-rule: a missed day does nothing at all. Mastery decays on
 * evidence, never on the calendar, so a candidate who takes a week off comes
 * back to the same numbers and an overdue revision queue.
 */

export type AttemptResult = "CORRECT" | "INCORRECT" | "SKIPPED";

/** The stored state of one concept for one candidate, as the maths needs it. */
export interface MasteryState {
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
}

export const INITIAL_MASTERY: MasteryState = {
  masteryScore: 0,
  currentDifficulty: "EASY",
  totalAttempts: 0,
  correctAttempts: 0,
  incorrectAttempts: 0,
  skippedAttempts: 0,
  consecutiveCorrect: 0,
  consecutiveIncorrect: 0,
  avgTimeSeconds: 0,
  lastAttemptedAt: null,
  lastCorrectAt: null,
  nextRevisionAt: null,
  revisionStage: 0,
};

export interface AttemptInput {
  result: AttemptResult;
  /** The difficulty of the question as it was asked, not as it is now. */
  difficulty: Difficulty;
  timeTakenSeconds: number;
  now: Date;
}

export interface MasteryOutcome {
  next: MasteryState;
  /** What the score actually moved by, for the result page to report. */
  delta: number;
  /** Whether the difficulty ladder moved, and which way. */
  difficultyChange: "UP" | "DOWN" | "SAME";
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const DAY_MS = 86_400_000;

const LADDER: Difficulty[] = ["EASY", "MEDIUM", "HARD"];

function step(d: Difficulty, by: number): Difficulty {
  return LADDER[clamp(LADDER.indexOf(d) + by, 0, LADDER.length - 1)];
}

/**
 * The ceiling a score cannot pass, given how many attempts back it.
 *
 * With the defaults: one attempt caps at 40, two at 55, three at 70 — the
 * bottom of Proficient — and five at 100. This is the mechanical answer to
 * "calculate mastery from multiple attempts rather than a single question".
 */
export function masteryCeiling(attempts: number, p: MasteryParams): number {
  return clamp(p.ceilingBase + p.ceilingPerAttempt * attempts, 0, 100);
}

/**
 * The difficulty this concept should be asked at.
 *
 * Derived rather than stored-and-nudged, so it is a function of the record
 * and can never drift out of step with the score. Two bands cut from the
 * configured thresholds — below `mediumFrom` is EASY, from `hardFrom` up is
 * HARD, between them MEDIUM — and then streaks move the result one step,
 * which is what makes a run of right answers feel like progress and a run of
 * wrong ones back off.
 */
export function difficultyFor(state: MasteryState, cfg: DrillConfigValues): Difficulty {
  const p = cfg.mastery;
  const mediumFrom = Math.min(cfg.weakThreshold, 40);
  const hardFrom = cfg.strongThreshold + 15;
  const band: Difficulty =
    state.masteryScore >= hardFrom ? "HARD" : state.masteryScore >= mediumFrom ? "MEDIUM" : "EASY";

  if (state.consecutiveIncorrect >= p.demoteAfter) return step(band, -1);
  if (state.consecutiveCorrect >= p.promoteAfter) return step(band, +1);
  return band;
}

/**
 * The revision interval for a concept at a given stage.
 *
 * Stage 1 uses the first interval, stage 2 the second, and anything past the
 * end of the list repeats the last one — so the final entry is the long-term
 * resting interval rather than a cliff.
 */
export function revisionInterval(stage: number, intervals: number[]): number {
  if (intervals.length === 0) return 1;
  return intervals[clamp(stage - 1, 0, intervals.length - 1)];
}

/**
 * Apply one answer.
 *
 * Returns a whole new state rather than mutating, so a caller can compute the
 * outcome, show it, and persist it inside a transaction without the risk of
 * having already changed something.
 */
export function applyAttempt(
  state: MasteryState,
  input: AttemptInput,
  cfg: DrillConfigValues,
): MasteryOutcome {
  const p = cfg.mastery;
  const { result, difficulty, now } = input;
  const time = Math.max(0, Math.round(input.timeTakenSeconds));

  const next: MasteryState = { ...state };
  next.totalAttempts = state.totalAttempts + 1;
  next.lastAttemptedAt = now;

  let raw = 0;

  if (result === "CORRECT") {
    next.correctAttempts = state.correctAttempts + 1;
    next.consecutiveCorrect = state.consecutiveCorrect + 1;
    next.consecutiveIncorrect = 0;
    next.lastCorrectAt = now;

    raw = p.gain[difficulty];

    // The pace to judge this answer against: the concept's own mean once
    // there is one, the configured baseline until then.
    const pace = state.avgTimeSeconds > 0 ? state.avgTimeSeconds : p.baselineSeconds;
    if (time > 0 && time > pace * p.slowFactor) {
      // Right but laboured. Half credit holds the level instead of promoting
      // out of it, which is what "reinforce the current difficulty" means.
      raw = raw / 2;
    } else if (time > 0 && time < pace * p.fastFactor) {
      raw += 1;
    }

    // A run of right answers is worth more than the same answers scattered.
    if (next.consecutiveCorrect >= p.promoteAfter) raw *= 1.25;
  } else if (result === "INCORRECT") {
    next.incorrectAttempts = state.incorrectAttempts + 1;
    next.consecutiveIncorrect = state.consecutiveIncorrect + 1;
    next.consecutiveCorrect = 0;
    raw = -p.loss[difficulty];
    if (next.consecutiveIncorrect >= p.demoteAfter) raw *= 1.25;
  } else {
    next.skippedAttempts = state.skippedAttempts + 1;
    // A skip breaks a correct run — it is not evidence of knowing — but it
    // does not start an incorrect one, because that would demote difficulty
    // for somebody who was simply short of time.
    next.consecutiveCorrect = 0;
    raw = -p.skipPenalty;
  }

  const capped = clamp(raw, -p.maxDeltaPerAttempt, p.maxDeltaPerAttempt);
  const scored = clamp(Math.round(state.masteryScore + capped), 0, 100);
  // The ceiling rises with the attempt count, so in normal running it is
  // never below where the score already is. `max` with the current score is
  // for the one case where it can be — an admin lowering the parameter — and
  // means the score stops rising rather than being snapped downwards, which
  // would look like a punishment nobody earned.
  const ceiling = Math.max(masteryCeiling(next.totalAttempts, p), state.masteryScore);
  next.masteryScore = Math.min(scored, ceiling);

  // Running mean over answered attempts only: a skip has no meaningful time
  // and would otherwise drag the pace down and make everything look slow.
  if (result !== "SKIPPED" && time > 0) {
    const answered = next.correctAttempts + next.incorrectAttempts;
    next.avgTimeSeconds = Math.round((state.avgTimeSeconds * (answered - 1) + time) / Math.max(answered, 1));
  }

  // ── Spaced repetition ───────────────────────────────────────────────
  //
  // A right answer on a concept that was *due* pushes it further out; a wrong
  // one or a skip pulls it back to tomorrow and drops a stage, so it is both
  // due sooner and ranked higher as a weakness. The stage never goes below
  // zero, so a concept cannot be punished into a worse state than "never
  // learned".
  //
  // "Due" is load-bearing. A drill routinely asks two or three questions on
  // one concept, and advancing the ladder per *question* would triple the
  // interval in a single morning — three right answers on a Tuesday and the
  // concept would not be seen again for a month, having been revised once.
  // Answering early is not a reinforcement: the schedule is left exactly
  // where it was, which is what every spaced-repetition scheme does with a
  // card reviewed ahead of time.
  if (result === "CORRECT") {
    const due = !state.nextRevisionAt || state.nextRevisionAt.getTime() <= now.getTime();
    if (!due) {
      next.revisionStage = state.revisionStage;
      next.nextRevisionAt = state.nextRevisionAt;
    } else if (next.masteryScore >= cfg.strongThreshold) {
      next.revisionStage = Math.min(state.revisionStage + 1, Math.max(cfg.revisionIntervals.length, 1));
      next.nextRevisionAt = new Date(now.getTime() + revisionInterval(next.revisionStage, cfg.revisionIntervals) * DAY_MS);
    } else {
      // Known, but not yet well enough to rest. Keep it in the near queue
      // without advancing the ladder.
      next.nextRevisionAt = new Date(now.getTime() + revisionInterval(1, cfg.revisionIntervals) * DAY_MS);
    }
  } else {
    next.revisionStage = Math.max(0, state.revisionStage - 1);
    next.nextRevisionAt = new Date(now.getTime() + revisionInterval(1, cfg.revisionIntervals) * DAY_MS);
  }

  const before = state.currentDifficulty;
  next.currentDifficulty = difficultyFor(next, cfg);

  return {
    next,
    delta: next.masteryScore - state.masteryScore,
    difficultyChange:
      LADDER.indexOf(next.currentDifficulty) > LADDER.indexOf(before)
        ? "UP"
        : LADDER.indexOf(next.currentDifficulty) < LADDER.indexOf(before)
          ? "DOWN"
          : "SAME",
  };
}

/**
 * What difficulty to ask a concept at, for a given purpose.
 *
 * The ladder in `currentDifficulty` is where the candidate is. This is where
 * today's question should sit relative to it, and the three answers are
 * different on purpose:
 *
 *   WEAKNESS     one step easier — the brief's "gradually reduce the
 *                difficulty and introduce foundational questions" for someone
 *                who keeps missing a topic. Only when they are actually
 *                struggling; a weak-but-steady concept is asked at its level.
 *   REVISION     at level. The point is to confirm it is still there.
 *   PROGRESSION  one step harder. This is the reward for a strong concept.
 *   EXPLORATION  easy, then medium. A first meeting with a topic should not
 *                be its hardest question.
 */
export function targetDifficulty(
  purpose: "WEAKNESS" | "REVISION" | "PROGRESSION" | "EXPLORATION" | "DIAGNOSTIC",
  state: MasteryState | null,
  cfg: DrillConfigValues,
): Difficulty {
  if (!state || state.totalAttempts === 0) {
    return purpose === "DIAGNOSTIC" ? "MEDIUM" : "EASY";
  }
  const level = state.currentDifficulty;
  switch (purpose) {
    case "WEAKNESS":
      return state.consecutiveIncorrect >= cfg.mastery.demoteAfter ? step(level, -1) : level;
    case "PROGRESSION":
      return step(level, +1);
    case "EXPLORATION":
      return "EASY";
    case "DIAGNOSTIC":
    case "REVISION":
    default:
      return level;
  }
}

/** Difficulties to fall back through when the target has nothing left. */
export function difficultyFallbacks(target: Difficulty): Difficulty[] {
  const i = LADDER.indexOf(target);
  // Nearest first, so a HARD target prefers MEDIUM over EASY, and an EASY
  // target prefers MEDIUM over HARD. A question at the wrong level is better
  // than an empty slot, but only just.
  return LADDER.map((d, j) => ({ d, dist: Math.abs(j - i) }))
    .filter((x) => x.dist > 0)
    .sort((a, b) => a.dist - b.dist || LADDER.indexOf(a.d) - LADDER.indexOf(b.d))
    .map((x) => x.d);
}

/**
 * The difficulties to try, in order, for one slot.
 *
 * The target first, then what to accept instead — and for a weakness slot,
 * "instead" is only ever *easier*.
 *
 * That exception is the whole point of this function. A concept somebody is
 * failing has a thin pool at its own level once the cooldown has taken the
 * questions they saw last week, and the nearest-first fallback would then
 * hand them a harder question on the topic they cannot do. The brief is
 * explicit about the alternative: when a difficulty is exhausted, give the
 * slot to another category. So a weakness slot goes unfilled and is
 * redistributed rather than being filled with the one thing it must not
 * contain. A thin concept shows up as CRITICAL in the admin coverage report,
 * which is where that problem is actually fixed.
 */
export function difficultyLadder(
  purpose: "WEAKNESS" | "REVISION" | "PROGRESSION" | "EXPLORATION" | "DIAGNOSTIC",
  target: Difficulty,
): Difficulty[] {
  if (purpose === "WEAKNESS") {
    const i = LADDER.indexOf(target);
    return LADDER.slice(0, i + 1).reverse();
  }
  return [target, ...difficultyFallbacks(target)];
}
