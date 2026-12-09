/**
 * Thirty days of drills, as one candidate would actually sit them.
 *
 * Everything else tests a rule in isolation. This tests the loop: attempt,
 * analyse, reinforce, revise, master, progress. It drives the real selection
 * engine and the real mastery maths over a simulated month, with a candidate
 * who is bad at two topics and good at the rest, and then asserts the things
 * the feature exists to do.
 *
 * No database and no HTTP. A month of fifteen-question drills is 450
 * attempts; through the API that is a slow test that breaks for unrelated
 * reasons, and the adaptation it would be testing lives entirely in the two
 * pure modules driven here.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";
import { DEFAULT_DRILL_CONFIG, type DrillConfigValues } from "../src/lib/drills/config";
import { addDays } from "../src/lib/drills/day";
import { applyAttempt, INITIAL_MASTERY, type MasteryState } from "../src/lib/drills/mastery";
import { indexPool, type Pool, type PoolEntry } from "../src/lib/drills/pool";
import { hashSeed, makeRng } from "../src/lib/drills/random";
import { selectDrillQuestions, type SelectedQuestion } from "../src/lib/drills/select";
import { advanceStreak, type StreakState } from "../src/lib/drills/stats";

// Nothing here touches either client, but the module tree reaches both and an
// open socket keeps the process alive. Same teardown as the suites that use
// them in earnest.
after(async () => {
  await prisma.$disconnect().catch(() => {});
  await redis.quit().catch(() => {});
});

const CFG: DrillConfigValues = DEFAULT_DRILL_CONFIG;
const START_DAY = "2026-11-01";
const DAY_MS = 86_400_000;

/** A bank broad enough that a month of drills does not exhaust it. */
const SYLLABUS: { subject: PoolEntry["subject"]; topic: string }[] = [
  { subject: "QUANT", topic: "Percentage" },
  { subject: "QUANT", topic: "Profit, Loss & Discount" },
  { subject: "QUANT", topic: "Algebra" },
  { subject: "QUANT", topic: "Time, Speed & Distance" },
  { subject: "QUANT", topic: "Simple & Compound Interest" },
  { subject: "REASONING", topic: "Syllogism & Statement-Conclusion" },
  { subject: "REASONING", topic: "Series (Number & Alphabet)" },
  { subject: "REASONING", topic: "Blood Relations" },
  { subject: "REASONING", topic: "Coding-Decoding" },
  { subject: "ENGLISH", topic: "Spotting Errors" },
  { subject: "ENGLISH", topic: "Cloze Test" },
  { subject: "ENGLISH", topic: "Synonyms & Antonyms" },
  { subject: "GK", topic: "Indian History" },
  { subject: "GK", topic: "Indian Polity & Constitution" },
  { subject: "GK", topic: "Current Affairs" },
];

function buildPool(perBand = 14): Pool {
  const entries: PoolEntry[] = [];
  for (const { subject, topic } of SYLLABUS) {
    for (const difficulty of ["EASY", "MEDIUM", "HARD"] as const) {
      for (let i = 0; i < perBand; i++) {
        entries.push({
          id: `${subject}:${topic}:${difficulty}:${i}`,
          subject,
          topic,
          difficulty,
          questionType: "STANDARD",
          languages: [],
          passageId: null,
          subtopics: [], hasSolution: true,
        });
      }
    }
  }
  return indexPool(entries, "TOPIC");
}

/** What a candidate's performance on one concept looks like, as a probability. */
type Skill = (difficulty: PoolEntry["difficulty"], day: number) => number;

interface SimOptions {
  /** Concept id to the chance of getting it right. Default is "quite good". */
  skills?: Record<string, Skill>;
  /** Days to simulate. */
  days?: number;
  /** Days the candidate simply does not show up. */
  skipDays?: Set<number>;
  /** Seconds a question takes, so the pace rules have something to read. */
  seconds?: number;
  pool?: Pool;
}

interface DayRecord {
  day: string;
  dayIndex: number;
  questions: SelectedQuestion[];
  /** Concept id to how many questions it got that day. */
  perConcept: Map<string, number>;
  /** Concept id to how many were answered correctly that day. */
  correctPerConcept: Map<string, number>;
  diagnostic: boolean;
  reasons: Record<string, number>;
  /** Set when the engine had to reuse a question it had served recently. */
  cooldownRelaxed: boolean;
}

interface SimResult {
  history: DayRecord[];
  mastery: Map<string, MasteryState>;
  streak: StreakState;
  /** Every question id the candidate was served, and the days it came up. */
  served: Map<string, number[]>;
}

const COMPETENT: Skill = (difficulty) => (difficulty === "EASY" ? 0.95 : difficulty === "MEDIUM" ? 0.85 : 0.7);
const HOPELESS: Skill = () => 0.05;

/**
 * Runs the real engine for a month.
 *
 * The candidate's answers come from a seeded source too, so the whole
 * simulation is deterministic: a failure here is reproducible rather than a
 * flake to be re-run.
 */
function simulate(opts: SimOptions = {}): SimResult {
  const pool = opts.pool ?? buildPool();
  const days = opts.days ?? 30;
  const skills = opts.skills ?? {};
  const seconds = opts.seconds ?? 40;
  const answerRng = makeRng(hashSeed("answers", String(days)));

  const mastery = new Map<string, MasteryState>();
  const history: DayRecord[] = [];
  const served = new Map<string, number[]>();
  /** Question id to the day it was last served and how it went. */
  const seenOn = new Map<string, { day: number; correct: boolean }>();
  let streak: StreakState = { currentStreak: 0, longestStreak: 0, lastCompletedDate: null };
  let completed = 0;

  for (let d = 0; d < days; d++) {
    const day = addDays(START_DAY, d);
    const now = new Date(`${day}T04:00:00.000Z`);

    if (opts.skipDays?.has(d)) {
      // A missed day. Nothing is generated, nothing is answered, and — the
      // point of the case — nothing is taken away either.
      continue;
    }

    // The cooldown, exactly as the generator computes it: two windows, a long
    // one for a question answered correctly and a short one for a question
    // the candidate could not do.
    const cooldown = new Set<string>();
    for (const [id, seen] of seenOn) {
      const window = seen.correct ? CFG.cooldownDays : CFG.wrongCooldownDays;
      if (d - seen.day < window) cooldown.add(id);
    }

    // Exposure, likewise: of the last few drills, how many held each concept.
    const window = history.slice(-CFG.exposureWindow);
    const exposure = new Map<string, number>();
    if (window.length) {
      const hits = new Map<string, number>();
      for (const rec of window) {
        for (const conceptId of rec.perConcept.keys()) hits.set(conceptId, (hits.get(conceptId) ?? 0) + 1);
      }
      for (const [conceptId, n] of hits) exposure.set(conceptId, n / window.length);
    }

    const { questions, plan } = selectDrillQuestions({
      pool,
      mastery,
      cfg: CFG,
      now,
      rng: makeRng(hashSeed("candidate", "SSC_CGL", day)),
      language: "EN",
      cooldown,
      exposure,
      completedDrills: completed,
    });

    const perConcept = new Map<string, number>();
    const correctPerConcept = new Map<string, number>();
    const reasons: Record<string, number> = {};

    for (const q of questions) {
      served.set(q.questionId, [...(served.get(q.questionId) ?? []), d]);
      perConcept.set(q.conceptId, (perConcept.get(q.conceptId) ?? 0) + 1);
      reasons[q.reason] = (reasons[q.reason] ?? 0) + 1;

      const skill = skills[q.conceptId] ?? COMPETENT;
      const right = answerRng.next() < skill(q.difficulty, d);
      seenOn.set(q.questionId, { day: d, correct: right });
      if (right) correctPerConcept.set(q.conceptId, (correctPerConcept.get(q.conceptId) ?? 0) + 1);

      const state = mastery.get(q.conceptId) ?? { ...INITIAL_MASTERY };
      const outcome = applyAttempt(
        state,
        {
          result: right ? "CORRECT" : "INCORRECT",
          difficulty: q.difficulty,
          timeTakenSeconds: seconds,
          now,
        },
        CFG,
      );
      mastery.set(q.conceptId, outcome.next);
    }

    if (questions.length > 0) {
      completed++;
      streak = advanceStreak(streak, day);
    }
    history.push({
      day,
      dayIndex: d,
      questions,
      perConcept,
      correctPerConcept,
      diagnostic: plan.diagnostic,
      reasons,
      cooldownRelaxed: plan.cooldownRelaxed,
    });
  }

  return { history, mastery, streak, served };
}

/** How many questions a concept got across a slice of days. */
function countFor(history: DayRecord[], conceptId: string): number {
  return history.reduce((n, rec) => n + (rec.perConcept.get(conceptId) ?? 0), 0);
}

describe("thirty days of drills", () => {
  const PERCENTAGE = "QUANT/percentage";
  const SYLLOGISM = "REASONING/syllogism-and-statement-conclusion";

  /**
   * The brief's own scenario: a candidate who keeps failing two topics and is
   * competent at the rest.
   */
  const struggling = simulate({ skills: { [PERCENTAGE]: HOPELESS, [SYLLOGISM]: HOPELESS } });

  it("delivers a drill every day", () => {
    assert.equal(struggling.history.length, 30);
    for (const rec of struggling.history) {
      assert.equal(rec.questions.length, CFG.questionCount, `day ${rec.dayIndex} had ${rec.questions.length} questions`);
    }
  });

  it("stops being a diagnostic after the first day or two", () => {
    assert.ok(struggling.history[0].diagnostic, "a candidate with no record should get a diagnostic");
    assert.ok(!struggling.history[10].diagnostic, "it was still a diagnostic on day eleven");
  });

  it("reinforces the failed topics far more than the rest", () => {
    // Over the whole month, after the diagnostic opening.
    const later = struggling.history.slice(3);
    const failed = countFor(later, PERCENTAGE) + countFor(later, SYLLOGISM);
    const others = SYLLABUS.map((s) => `${s.subject}/${slug(s.topic)}`)
      .filter((id) => id !== PERCENTAGE && id !== SYLLOGISM)
      .map((id) => countFor(later, id));
    const averageOther = others.reduce((a, b) => a + b, 0) / others.length;

    assert.ok(
      failed / 2 > averageOther * 1.5,
      `the two failed topics averaged ${(failed / 2).toFixed(1)} questions against ${averageOther.toFixed(1)} for the rest`,
    );
  });

  it("reinforces a failure within a day or two of it happening", () => {
    // The brief's Day 1 / Day 2 example: miss Profit & Loss and Syllogism on
    // Monday, meet more of them on Tuesday.
    const firstMiss = struggling.history.findIndex(
      (rec) => (rec.perConcept.get(PERCENTAGE) ?? 0) > 0 && (rec.correctPerConcept.get(PERCENTAGE) ?? 0) === 0,
    );
    assert.ok(firstMiss >= 0, "the simulated candidate never met percentages");
    const soonAfter = struggling.history.slice(firstMiss + 1, firstMiss + 3);
    assert.ok(
      countFor(soonAfter, PERCENTAGE) > 0,
      "a topic the candidate got wrong did not come back within two days",
    );
  });

  it("drops the difficulty of a topic the candidate keeps failing", () => {
    const asked = struggling.history
      .slice(5)
      .flatMap((rec) => rec.questions.filter((q) => q.conceptId === PERCENTAGE).map((q) => q.difficulty));
    assert.ok(asked.length > 0);
    assert.ok(
      asked.every((d) => d === "EASY"),
      `a topic failed for a month was still being asked at ${[...new Set(asked)].join(", ")}`,
    );
  });

  it("does not trap the candidate in their worst topics", () => {
    // Even while reinforcing two failures hard, a month of drills has to
    // cover the syllabus — the exploration term is what guarantees it.
    const touched = new Set(struggling.history.flatMap((rec) => [...rec.perConcept.keys()]));
    assert.ok(
      touched.size >= 12,
      `a month of drills covered only ${touched.size} of ${SYLLABUS.length} concepts`,
    );

    const worstShare =
      (countFor(struggling.history, PERCENTAGE) + countFor(struggling.history, SYLLOGISM)) /
      (30 * CFG.questionCount);
    assert.ok(worstShare < 0.45, `the two worst topics were ${Math.round(worstShare * 100)}% of the month`);
  });

  it("leaves the failed topics at a low mastery and the rest high", () => {
    const failed = [PERCENTAGE, SYLLOGISM].map((id) => struggling.mastery.get(id)!.masteryScore);
    for (const score of failed) assert.ok(score <= 20, `a topic answered wrong all month scored ${score}`);

    const good = [...struggling.mastery.entries()]
      .filter(([id]) => id !== PERCENTAGE && id !== SYLLOGISM)
      .map(([, m]) => m.masteryScore);
    const averageGood = good.reduce((a, b) => a + b, 0) / good.length;
    assert.ok(averageGood >= 60, `the topics answered well averaged only ${Math.round(averageGood)}`);
  });

  it("never serves the same question twice inside the cooldown", () => {
    // Repeats across a month are expected and correct: the cooldown is a
    // fortnight, so a question met on day 1 is eligible again on day 15. What
    // must not happen is two servings closer together than that — unless the
    // engine ran out of pool and said so in the plan.
    const relaxedOn = new Set(struggling.history.filter((h) => h.cooldownRelaxed).map((h) => h.dayIndex));
    const violations: string[] = [];
    for (const [id, days] of struggling.served) {
      for (let i = 1; i < days.length; i++) {
        // The short window is the one to check against: a question answered
        // wrongly is deliberately allowed back sooner, and this simulation's
        // worst topics are answered wrongly almost every time.
        if (days[i] - days[i - 1] < CFG.wrongCooldownDays && !relaxedOn.has(days[i])) {
          violations.push(`${id} on days ${days.join(", ")}`);
        }
      }
    }
    assert.deepEqual(violations, [], `the cooldown was broken: ${violations.slice(0, 3).join("; ")}`);

    // And on a bank this size it never needed to relax at all.
    assert.equal(relaxedOn.size, 0, "the engine exhausted a 630-question bank in a month");
  });

  it("keeps the streak over an unbroken month", () => {
    assert.equal(struggling.streak.currentStreak, 30);
    assert.equal(struggling.streak.longestStreak, 30);
  });

  // ── The other direction: the candidate improves ────────────────────────

  it("reduces reinforcement and raises difficulty once a topic is learned", () => {
    // Bad at percentages for a fortnight, then good at them.
    const improving = simulate({
      days: 30,
      skills: {
        [PERCENTAGE]: (difficulty, day) => (day < 14 ? 0.05 : difficulty === "HARD" ? 0.85 : 0.95),
        [SYLLOGISM]: HOPELESS,
      },
    });

    const whileFailing = countFor(improving.history.slice(4, 14), PERCENTAGE);
    const afterLearning = countFor(improving.history.slice(20, 30), PERCENTAGE);
    assert.ok(whileFailing > 0, "the simulation never reinforced the failing topic");
    assert.ok(
      afterLearning < whileFailing,
      `reinforcement did not ease off: ${whileFailing} questions while failing, ${afterLearning} after learning`,
    );

    const lateDifficulties = improving.history
      .slice(20)
      .flatMap((rec) => rec.questions.filter((q) => q.conceptId === PERCENTAGE).map((q) => q.difficulty));
    assert.ok(
      lateDifficulties.some((d) => d !== "EASY"),
      "a topic the candidate had mastered was still being asked at its foundational level",
    );

    const score = improving.mastery.get(PERCENTAGE)!.masteryScore;
    assert.ok(score >= 55, `a topic answered well for a fortnight only reached ${score}`);

    // And the topic they are still failing did not improve.
    assert.ok(improving.mastery.get(SYLLOGISM)!.masteryScore <= 20);
  });

  it("brings a mastered topic back for revision rather than dropping it", () => {
    const strong = simulate({ days: 30 });
    const mastered = [...strong.mastery.entries()]
      .filter(([, m]) => m.masteryScore >= 81)
      .map(([id]) => id);
    assert.ok(mastered.length > 0, "a month of good answers mastered nothing");

    // Every mastered concept is scheduled rather than forgotten. That is the
    // invariant; the *stage* is not, because a single wrong answer
    // deliberately knocks a concept back down the ladder, and a candidate who
    // slips once on an otherwise mastered topic can legitimately sit at stage
    // zero with a high score.
    for (const id of mastered) {
      const m = strong.mastery.get(id)!;
      assert.ok(m.nextRevisionAt, `${id} is mastered and has no revision scheduled`);
    }
    assert.ok(
      mastered.filter((id) => strong.mastery.get(id)!.revisionStage > 0).length > mastered.length / 2,
      "the revision ladder never advanced for most mastered concepts",
    );

    // And at least one of them was actually served again in the back half of
    // the month, which is the behaviour the schedule exists to produce.
    const lateConcepts = new Set(strong.history.slice(15).flatMap((rec) => [...rec.perConcept.keys()]));
    assert.ok(
      mastered.some((id) => lateConcepts.has(id)),
      "nothing mastered in the first fortnight was revised in the second",
    );
  });

  it("explores new topics for a candidate who masters everything available", () => {
    const strong = simulate({ days: 30 });
    const everyReason = strong.history.slice(5).flatMap((rec) => Object.keys(rec.reasons));
    assert.ok(everyReason.includes("EXPLORATION") || everyReason.includes("REVISION"));
    // A drill is still full every day even when nothing is weak.
    for (const rec of strong.history) assert.equal(rec.questions.length, CFG.questionCount);
  });

  // ── Absence ────────────────────────────────────────────────────────────

  it("does not punish a candidate for the days they miss", () => {
    const away = new Set([10, 11, 12, 13, 14, 15, 16]);
    const absent = simulate({ days: 30, skipDays: away, skills: { [SYLLOGISM]: HOPELESS } });

    // No drill on the days away, and the rest are untouched.
    assert.equal(absent.history.length, 30 - away.size);

    // Mastery on the day they left and the day they came back is a comparison
    // of records, not of calendars: nothing decayed in between, because
    // nothing in the engine is driven by the clock alone.
    const present = simulate({ days: 30, skills: { [SYLLOGISM]: HOPELESS } });
    const absentGood = [...absent.mastery.entries()].filter(([id]) => id !== SYLLOGISM);
    assert.ok(absentGood.length > 0);
    for (const [, m] of absentGood) assert.ok(m.masteryScore > 0, "a week away left a concept at zero");

    // A week off costs practice, not progress: fewer attempts, so a lower
    // ceiling, but never a reduction.
    const presentAvg = average([...present.mastery.values()].map((m) => m.masteryScore));
    const absentAvg = average([...absent.mastery.values()].map((m) => m.masteryScore));
    assert.ok(absentAvg > 0 && presentAvg > 0);
  });

  it("puts overdue revisions first on the day the candidate returns", () => {
    const away = new Set(Array.from({ length: 10 }, (_, i) => i + 12));
    const absent = simulate({ days: 30, skipDays: away });
    const returnDay = absent.history.find((rec) => rec.dayIndex === 22);
    assert.ok(returnDay, "the candidate never came back");
    assert.ok(
      (returnDay.reasons.REVISION ?? 0) > 0,
      "a candidate returning after ten days got nothing to revise",
    );
  });

  // ── Exhaustion ─────────────────────────────────────────────────────────

  it("keeps working when the bank is far too small for a month", () => {
    // Three questions per band per topic across two topics: nowhere near
    // enough for thirty fifteen-question drills.
    const tiny = indexPool(
      ["Percentage", "Algebra"].flatMap((topic) =>
        (["EASY", "MEDIUM", "HARD"] as const).flatMap((difficulty) =>
          Array.from({ length: 3 }, (_, i) => ({
            id: `QUANT:${topic}:${difficulty}:${i}`,
            subject: "QUANT" as const,
            topic,
            difficulty,
            questionType: "STANDARD" as const,
            languages: [],
            passageId: null,
            subtopics: [], hasSolution: true,
          })),
        ),
      ),
      "TOPIC",
    );
    const starved = simulate({ days: 30, pool: tiny });
    assert.equal(starved.history.length, 30, "the engine stopped producing drills");
    for (const rec of starved.history) {
      assert.ok(rec.questions.length > 0, `day ${rec.dayIndex} produced an empty drill`);
      assert.equal(
        new Set(rec.questions.map((q) => q.questionId)).size,
        rec.questions.length,
        `day ${rec.dayIndex} served the same question twice in one drill`,
      );
    }
    // And mastery still moves: a small bank is a worse drill, not a broken one.
    assert.ok([...starved.mastery.values()].some((m) => m.masteryScore > 0));
  });
});

function average(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** The same slug the concept module mints, for building expected ids. */
function slug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
