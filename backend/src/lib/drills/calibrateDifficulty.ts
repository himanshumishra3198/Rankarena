import prisma from "../prisma";
import redis from "../redis";
import { judge } from "../answers";
import {
  calibrate,
  DEFAULT_CALIBRATION,
  estimate,
  mayOverwrite,
  type CalibrationRules,
  type DifficultySource,
} from "../difficulty";
import type { Difficulty } from "../../generated/prisma/enums";
import type { Subject } from "../topics";
import { bustDrillPool } from "./pool";

/**
 * Keeping difficulty honest as evidence arrives.
 *
 * Every question starts with a difficulty somebody typed or an importer
 * defaulted, and the drill engine makes real decisions on it. This is the
 * sweep that replaces those with the measured thing — the share of
 * candidates who got it right — as soon as enough people have sat it.
 *
 * ── Where the evidence comes from ──────────────────────────────────────
 *
 * Three places, all of which already exist:
 *
 *   drill_question_attempts  the cleanest, because the verdict is stored
 *   mock_attempts.answers    a questionId -> answer map, re-marked here
 *   participations.answers   the same, for contests
 *
 * The two JSON maps are re-marked rather than trusted, through the same
 * `judge()` the papers were scored with, so a multiple-select answer counts
 * the same way here as it did on the day.
 *
 * ── What it will not do ────────────────────────────────────────────────
 *
 * It never overwrites a difficulty a person set by hand. They may know
 * something the numbers do not — that a question is mis-keyed, or that it is
 * genuinely easy and the failures point at the wording. Those disagreements
 * are recorded and reported instead, which is the useful thing to do with
 * them.
 *
 * And it changes nothing without `minAnswered` attempts behind it. A
 * question two people have seen has no measurable difficulty, and inventing
 * one would be worse than the default it replaces.
 */

export interface CalibrationOutcome {
  /** Questions whose stats row was written or refreshed. */
  measured: number;
  /** Questions whose stored difficulty actually moved. */
  changed: number;
  /**
   * Measured, and the band already stored turned out to be right.
   *
   * Counted apart from `changed` because they are a different claim: nothing
   * moved, but the value stopped being a guess. The source is stamped either
   * way, so the admin report can say how much of the bank is actually backed
   * by evidence rather than how much of it happened to move.
   */
  confirmed: number;
  /** Measured, but held back because a person had set the value. */
  adminOverrides: number;
  /** Measured, but sitting too close to a band boundary to move. */
  withheld: number;
  /** Per-question detail, for a dry run's report. */
  changes: {
    questionId: string;
    from: Difficulty;
    to: Difficulty;
    rate: number;
    answered: number;
  }[];
  disagreements: {
    questionId: string;
    admin: Difficulty;
    suggested: Difficulty;
    rate: number;
    answered: number;
  }[];
}

interface Tally {
  correct: number;
  wrong: number;
  skipped: number;
  seconds: number;
  timed: number;
}

function blank(): Tally {
  return { correct: 0, wrong: 0, skipped: 0, seconds: 0, timed: 0 };
}

/**
 * Every attempt on the platform, tallied per question.
 *
 * Reads the three sources in full rather than incrementally. The whole point
 * of a recomputation is that it does not drift, and an incremental counter
 * that double-counted a retried submission would be invisible until the
 * difficulty it produced was already wrong. At this size a full pass is
 * cheap; if it stops being cheap, the fix is a watermark on the attempt
 * tables, not an increment.
 */
export async function gatherEvidence(): Promise<Map<string, Tally>> {
  const tallies = new Map<string, Tally>();
  const get = (id: string) => {
    let t = tallies.get(id);
    if (!t) {
      t = blank();
      tallies.set(id, t);
    }
    return t;
  };

  // ── Drills: the verdict is already stored. ───────────────────────────
  const drillRows = await prisma.dailyDrillQuestion.findMany({
    where: { questionId: { not: null }, attempt: { isNot: null } },
    select: {
      questionId: true,
      attempt: { select: { result: true, timeTakenSeconds: true } },
    },
  });
  for (const r of drillRows) {
    if (!r.questionId || !r.attempt) continue;
    const t = get(r.questionId);
    if (r.attempt.result === "CORRECT") t.correct++;
    else if (r.attempt.result === "INCORRECT") t.wrong++;
    else t.skipped++;
    if (r.attempt.timeTakenSeconds > 0) {
      t.seconds += r.attempt.timeTakenSeconds;
      t.timed++;
    }
  }

  // ── Mocks and contests: a questionId -> answer map, re-marked. ───────
  //
  // The paper's own marking rules are reapplied through `judge`, so a
  // multiple-select or type-in answer counts here exactly as it did when the
  // paper was scored.
  const [mockAttempts, participations] = await Promise.all([
    prisma.mockAttempt.findMany({
      where: { submittedAt: { not: null }, isTest: false },
      select: { mockTestId: true, answers: true, timeSpent: true },
    }),
    prisma.participation.findMany({
      where: { submittedAt: { not: null }, isTest: false },
      select: { contestId: true, answers: true, timeSpent: true },
    }),
  ]);

  const markable = new Map<
    string,
    { questionType: string; exam: string; correctOption: string | null; answerConfig: unknown }
  >();
  const needed = new Set<string>();
  for (const a of [...mockAttempts, ...participations]) {
    for (const id of Object.keys((a.answers ?? {}) as Record<string, unknown>)) needed.add(id);
  }
  if (needed.size) {
    const rows = await prisma.question.findMany({
      where: { id: { in: [...needed] } },
      select: { id: true, questionType: true, exam: true, correctOption: true, answerConfig: true },
    });
    for (const r of rows) markable.set(r.id, r);
  }

  function record(answers: unknown, timeSpent: unknown) {
    const given = (answers ?? {}) as Record<string, unknown>;
    const times = (timeSpent ?? {}) as Record<string, number>;
    for (const [questionId, answer] of Object.entries(given)) {
      const meta = markable.get(questionId);
      if (!meta) continue;
      const t = get(questionId);
      const verdict = judge(meta as never, answer);
      if (!verdict.answered) t.skipped++;
      else if (verdict.correct) t.correct++;
      else t.wrong++;
      const seconds = times[questionId];
      if (typeof seconds === "number" && seconds > 0) {
        t.seconds += seconds;
        t.timed++;
      }
    }
  }

  for (const a of mockAttempts) record(a.answers, a.timeSpent);
  for (const p of participations) record(p.answers, p.timeSpent);

  return tallies;
}

export interface CalibrateOptions {
  rules?: CalibrationRules;
  /** When false, nothing is written — the outcome is what *would* happen. */
  apply?: boolean;
  /**
   * Narrows the pass to these questions. Omit for the whole bank, which is
   * what the schedule does; pass a list to recalibrate one paper's questions
   * after a correction, without waiting six hours for the sweep.
   */
  only?: string[];
}

/**
 * One calibration pass.
 *
 * Idempotent: running it twice in a row changes nothing the second time,
 * because the inputs are the attempts and the output is a function of them.
 */
export async function calibrateDifficulty(opts: CalibrateOptions = {}): Promise<CalibrationOutcome> {
  const rules = opts.rules ?? DEFAULT_CALIBRATION;
  const apply = opts.apply ?? false;

  const tallies = await gatherEvidence();
  if (opts.only) {
    const keep = new Set(opts.only);
    for (const id of [...tallies.keys()]) if (!keep.has(id)) tallies.delete(id);
  }
  const outcome: CalibrationOutcome = {
    measured: 0,
    changed: 0,
    confirmed: 0,
    adminOverrides: 0,
    withheld: 0,
    changes: [],
    disagreements: [],
  };
  if (tallies.size === 0) return outcome;

  const questions = await prisma.question.findMany({
    where: { id: { in: [...tallies.keys()] } },
    select: { id: true, difficulty: true, difficultySource: true },
  });

  for (const q of questions) {
    const t = tallies.get(q.id)!;
    const answered = t.correct + t.wrong;
    const result = calibrate({ answered, correct: t.correct, skipped: t.skipped }, q.difficulty, rules);
    outcome.measured++;

    const rate = result.rate;
    const suggested = answered >= rules.minAnswered && rate !== null ? bandFor(rate, rules) : null;

    if (apply) {
      const stats = {
        answered,
        correct: t.correct,
        wrong: t.wrong,
        skipped: t.skipped,
        correctRate: rate === null ? null : Math.round(rate * 100),
        avgSeconds: t.timed > 0 ? Math.round(t.seconds / t.timed) : 0,
        suggested,
      };
      await prisma.questionStats.upsert({
        where: { questionId: q.id },
        create: { questionId: q.id, ...stats },
        update: stats,
      });
    }

    // Not enough evidence, or a rate sitting too near a boundary to act on.
    if (!result.difficulty) {
      if (suggested && suggested !== q.difficulty) outcome.withheld++;
      continue;
    }

    // Measured, and it agrees with what was already there. The band does not
    // move, but it is no longer a guess — so the provenance does.
    if (result.difficulty === q.difficulty) {
      if (mayOverwrite(q.difficultySource as DifficultySource) && q.difficultySource !== "CALIBRATED") {
        outcome.confirmed++;
        if (apply) {
          await prisma.question.update({
            where: { id: q.id },
            data: { difficultySource: "CALIBRATED" },
          });
        }
      }
      continue;
    }

    // A person's choice stands. The disagreement is reported instead.
    if (!mayOverwrite(q.difficultySource as DifficultySource)) {
      outcome.adminOverrides++;
      outcome.disagreements.push({
        questionId: q.id,
        admin: q.difficulty,
        suggested: result.difficulty,
        rate: Math.round((rate ?? 0) * 100),
        answered,
      });
      continue;
    }

    outcome.changed++;
    outcome.changes.push({
      questionId: q.id,
      from: q.difficulty,
      to: result.difficulty,
      rate: Math.round((rate ?? 0) * 100),
      answered,
    });

    if (apply) {
      await prisma.question.update({
        where: { id: q.id },
        data: { difficulty: result.difficulty, difficultySource: "CALIBRATED" },
      });
    }
  }

  if (apply && outcome.changed > 0) await bustDrillPool();
  return outcome;
}

function bandFor(rate: number, rules: CalibrationRules): Difficulty {
  if (rate >= rules.easyAbove) return "EASY";
  if (rate < rules.hardBelow) return "HARD";
  return "MEDIUM";
}

// ── The provisional seed ─────────────────────────────────────────────────

export interface SeedOutcome {
  considered: number;
  changed: number;
  bySignal: Record<string, number>;
  spread: Record<Difficulty, number>;
}

/**
 * Gives every unjudged question a provisional difficulty from its wording.
 *
 * "Unjudged" is narrower than it looks, and deliberately so. Two filters:
 *
 *   source IMPORTED     anything already estimated, measured, or set by an
 *                       admin is somebody's answer already
 *   difficulty MEDIUM   the importer's default, and the value the admin
 *                       form's dropdown starts on
 *
 * The second filter is the one worth explaining. Provenance only started
 * being recorded with this feature, so every question that predates it reads
 * as IMPORTED whether or not a person chose its difficulty. But MEDIUM is
 * what a question gets when nobody chose, so a row sitting on EASY or HARD
 * is evidence that somebody did — and a guess from the stem is a poor trade
 * for a human's reading of the question. Those keep their value and keep the
 * IMPORTED stamp, which leaves real attempt data free to supersede them
 * later.
 *
 * Everything this does write is stamped HEURISTIC, so the next calibration
 * pass is free to replace it and the admin panel can say plainly that it is
 * an estimate rather than a measurement.
 */
export async function seedHeuristicDifficulty(
  apply = false,
  /** Narrows the pass to these questions, as `calibrateDifficulty` does. */
  only?: string[],
): Promise<SeedOutcome> {
  const rows = await prisma.question.findMany({
    where: {
      difficultySource: "IMPORTED",
      difficulty: "MEDIUM",
      ...(only ? { id: { in: only } } : {}),
    },
    select: {
      id: true,
      subject: true,
      topic: true,
      text: true,
      questionType: true,
      passageId: true,
      difficulty: true,
    },
  });

  const out: SeedOutcome = {
    considered: rows.length,
    changed: 0,
    bySignal: {},
    spread: { EASY: 0, MEDIUM: 0, HARD: 0 },
  };

  // Grouped by target band so the writes are three statements rather than a
  // thousand round trips.
  const batches: Record<Difficulty, string[]> = { EASY: [], MEDIUM: [], HARD: [] };

  for (const r of rows) {
    const { difficulty, signals } = estimate({
      subject: r.subject as Subject,
      topic: r.topic,
      text: r.text,
      hasPassage: r.passageId !== null,
      questionType: r.questionType,
    });
    out.spread[difficulty]++;
    for (const s of signals) out.bySignal[s] = (out.bySignal[s] ?? 0) + 1;
    batches[difficulty].push(r.id);
    if (difficulty !== r.difficulty) out.changed++;
  }

  if (apply) {
    for (const band of ["EASY", "MEDIUM", "HARD"] as Difficulty[]) {
      if (batches[band].length === 0) continue;
      await prisma.question.updateMany({
        // Guarded on the source as well as the ids: if something judged a
        // question between the read above and this write, it keeps that.
        where: { id: { in: batches[band] }, difficultySource: "IMPORTED", difficulty: "MEDIUM" },
        data: { difficulty: band, difficultySource: "HEURISTIC" },
      });
    }
    await bustDrillPool();
  }

  return out;
}

// ── The sweep ────────────────────────────────────────────────────────────

const LOCK_KEY = "drill:calibrate:lock";
const LOCK_MS = 5 * 60_000;

/**
 * One pass, behind a short Redis lock.
 *
 * The lock stops two API containers doing the same work in the same window.
 * Correctness does not depend on it: the pass is a pure function of the
 * attempts, so running it twice produces the same answer.
 */
export async function runCalibration(): Promise<void> {
  let holdsLock = false;
  try {
    holdsLock = (await redis.set(LOCK_KEY, "1", "PX", LOCK_MS, "NX")) === "OK";
    if (!holdsLock) return;
    const outcome = await calibrateDifficulty({ apply: true });
    if (outcome.changed > 0 || outcome.confirmed > 0 || outcome.adminOverrides > 0) {
      console.info(
        `[difficulty] measured ${outcome.measured}, moved ${outcome.changed}, ` +
          `confirmed ${outcome.confirmed}, ` +
          `${outcome.adminOverrides} left alone because a person had set them`,
      );
    }
  } catch (err) {
    console.error("[difficulty] calibration pass failed:", err);
  } finally {
    if (holdsLock) await redis.del(LOCK_KEY).catch(() => {});
  }
}

/**
 * Every six hours, plus one pass shortly after boot.
 *
 * A sweep rather than a cron container, for the same reason the contest
 * notifier is one: there is no scheduler in this deployment, and the work is
 * idempotent, so a restart is not a gap and a second replica costs a wasted
 * query.
 */
export function startDifficultyCalibration(): void {
  const SIX_HOURS = 6 * 60 * 60_000;
  setTimeout(() => {
    void runCalibration();
  }, 60_000);
  setInterval(() => {
    void runCalibration();
  }, SIX_HOURS);
}
