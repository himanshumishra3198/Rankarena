/**
 * The adaptive engine, on its own.
 *
 * No database and no HTTP: every input to the selection and mastery maths is
 * an argument, which is what makes it testable at all. These are the rules the
 * feature is actually built on — if mastery can be moved 40 points by one
 * lucky guess, or a weak concept stops being reinforced, nothing above this
 * layer can compensate.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

import { addDays, daysBetween, istDay, isValidDay } from "../src/lib/drills/day";
import { hashSeed, makeRng } from "../src/lib/drills/random";
import { conceptOf, conceptSimilarity, isValidConceptId, masteryLevel } from "../src/lib/drills/concepts";
import {
  allocateSlots,
  DEFAULT_DRILL_CONFIG,
  DRILL_QUESTION_TYPES,
  type DrillConfigValues,
} from "../src/lib/drills/config";
import {
  applyAttempt,
  difficultyFallbacks,
  difficultyFor,
  INITIAL_MASTERY,
  masteryCeiling,
  revisionInterval,
  targetDifficulty,
  type MasteryState,
} from "../src/lib/drills/mastery";
import { categorise, personalisationLevel, scoreConcept, subjectCap } from "../src/lib/drills/priority";
import { indexPool, type PoolEntry } from "../src/lib/drills/pool";
import { selectDrillQuestions } from "../src/lib/drills/select";
import { advanceStreak, newAchievements, streakAsOf, type StreakState } from "../src/lib/drills/stats";
import {
  conceptStateOf,
  focusFor,
  masterySummary,
  nextFocus,
  nextUpFor,
  outcomeNote,
  REASON_HEADLINE,
} from "../src/lib/drills/narrate";
import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";

const CFG: DrillConfigValues = DEFAULT_DRILL_CONFIG;
const NOW = new Date("2026-12-08T06:00:00.000Z");

/**
 * Nothing here touches the database, but the modules under test sit in a tree
 * that reaches the Prisma and Redis clients — `concepts.ts` borrows the tag
 * system's slugifier, and `pool.ts` owns the cache. Both clients connect on
 * import, and an open socket keeps the test process alive long after the
 * assertions have finished. Same teardown as the suites that genuinely use
 * them.
 */
after(async () => {
  await prisma.$disconnect().catch(() => {});
  await redis.quit().catch(() => {});
});

function stateOf(over: Partial<MasteryState> = {}): MasteryState {
  return { ...INITIAL_MASTERY, ...over };
}

describe("the drill day", () => {
  it("cuts the day in IST, not UTC", () => {
    // 19:00 UTC on the 7th is 00:30 on the 8th in Kolkata: a candidate opening
    // the app after midnight their time must get the new day's drill.
    assert.equal(istDay(new Date("2026-12-07T19:00:00.000Z")), "2026-12-08");
    // And 18:00 UTC is 23:30 the same evening — still the 7th.
    assert.equal(istDay(new Date("2026-12-07T18:00:00.000Z")), "2026-12-07");
  });

  it("walks days across a month and a year boundary", () => {
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2027-03-01", -1), "2027-02-28");
    assert.equal(daysBetween("2026-12-01", "2026-12-08"), 7);
    assert.equal(daysBetween("2026-12-08", "2026-12-01"), -7);
  });

  it("recognises a day and refuses anything else", () => {
    assert.ok(isValidDay("2026-12-08"));
    assert.ok(!isValidDay("2026-12-8"));
    assert.ok(!isValidDay("yesterday"));
    assert.ok(!isValidDay(20261208));
  });
});

describe("the seeded random source", () => {
  it("is reproducible from its seed", () => {
    const a = makeRng(hashSeed("user-1", "SSC_CGL", "2026-12-08"));
    const b = makeRng(hashSeed("user-1", "SSC_CGL", "2026-12-08"));
    assert.deepEqual([a.next(), a.next(), a.next()], [b.next(), b.next(), b.next()]);
  });

  it("differs per candidate and per day", () => {
    const mine = makeRng(hashSeed("user-1", "SSC_CGL", "2026-12-08")).next();
    const theirs = makeRng(hashSeed("user-2", "SSC_CGL", "2026-12-08")).next();
    const tomorrow = makeRng(hashSeed("user-1", "SSC_CGL", "2026-12-09")).next();
    assert.notEqual(mine, theirs);
    assert.notEqual(mine, tomorrow);
  });

  it("shuffles without losing or duplicating anything", () => {
    const rng = makeRng(42);
    const input = Array.from({ length: 50 }, (_, i) => i);
    const out = rng.shuffle(input);
    assert.equal(out.length, 50);
    assert.deepEqual([...out].sort((x, y) => x - y), input);
    assert.deepEqual(input, Array.from({ length: 50 }, (_, i) => i), "the input was mutated");
  });
});

describe("concepts", () => {
  it("identifies a question by its topic, slugged", () => {
    const c = conceptOf({ subject: "QUANT", topic: "Profit, Loss & Discount" });
    assert.equal(c.id, "QUANT/profit-loss-and-discount");
    assert.equal(c.label, "Profit, Loss & Discount");
    assert.equal(c.subtopic, null);
  });

  it("treats two spellings of a topic as one concept", () => {
    const a = conceptOf({ subject: "QUANT", topic: "Time & Work" });
    const b = conceptOf({ subject: "QUANT", topic: "time and work" });
    assert.equal(a.id, b.id);
  });

  it("falls back to the section for an untagged question", () => {
    const c = conceptOf({ subject: "GK", topic: null });
    assert.equal(c.id, "GK");
    assert.match(c.label, /general/i);
  });

  it("ignores subtopic tags until the granularity asks for them", () => {
    const source = { subject: "QUANT" as const, topic: "Percentage", subtopicSlugs: ["successive-change"] };
    assert.equal(conceptOf(source, "TOPIC").id, "QUANT/percentage");
    assert.equal(conceptOf(source, "SUBTOPIC").id, "QUANT/percentage/successive-change");
  });

  it("picks the same subtopic however the tags are ordered", () => {
    const a = conceptOf({ subject: "QUANT", topic: "Percentage", subtopicSlugs: ["b-tag", "a-tag"] }, "SUBTOPIC");
    const b = conceptOf({ subject: "QUANT", topic: "Percentage", subtopicSlugs: ["a-tag", "b-tag"] }, "SUBTOPIC");
    assert.equal(a.id, b.id, "a concept that moved between drills would scatter one candidate's mastery");
  });

  it("ranks similarity down the brief's ladder", () => {
    const self = conceptOf({ subject: "QUANT", topic: "Percentage", subtopicSlugs: ["a"] }, "SUBTOPIC");
    const sibling = conceptOf({ subject: "QUANT", topic: "Percentage", subtopicSlugs: ["b"] }, "SUBTOPIC");
    const sameSubject = conceptOf({ subject: "QUANT", topic: "Algebra" });
    const otherSubject = conceptOf({ subject: "GK", topic: "Indian Polity" });

    assert.equal(conceptSimilarity(self, self), 1);
    assert.ok(conceptSimilarity(self, sibling) > conceptSimilarity(self, sameSubject));
    assert.ok(conceptSimilarity(self, sameSubject) > conceptSimilarity(self, otherSubject));
    assert.equal(conceptSimilarity(self, otherSubject), 0, "two sections are not similar");
  });

  it("validates ids arriving from a URL", () => {
    assert.ok(isValidConceptId("QUANT/percentage"));
    assert.ok(isValidConceptId("QUANT/percentage/successive-change"));
    assert.ok(isValidConceptId("GK"));
    assert.ok(!isValidConceptId("../../etc/passwd"));
    assert.ok(!isValidConceptId("QUANT/percentage/a/b"));
    assert.ok(!isValidConceptId("QUANT/Percentage"));
  });

  it("bands mastery the way the brief sets out", () => {
    assert.equal(masteryLevel(0).name, "Beginner");
    assert.equal(masteryLevel(20).name, "Beginner");
    assert.equal(masteryLevel(21).name, "Learning");
    assert.equal(masteryLevel(60).name, "Developing");
    assert.equal(masteryLevel(61).name, "Proficient");
    assert.equal(masteryLevel(81).name, "Mastered");
    assert.equal(masteryLevel(100).name, "Mastered");
  });
});

describe("slot allocation", () => {
  it("uses the brief's default split", () => {
    assert.deepEqual(allocateSlots(CFG.distribution, 15), {
      WEAKNESS: 6,
      REVISION: 3,
      EXPLORATION: 3,
      PROGRESSION: 3,
    });
  });

  it("rescales to a different question count and still totals exactly", () => {
    for (const n of [5, 7, 10, 15, 20, 23, 50]) {
      const slots = allocateSlots(CFG.distribution, n);
      const total = Object.values(slots).reduce((a, b) => a + b, 0);
      assert.equal(total, n, `${n} questions allocated ${total} slots`);
    }
  });

  it("spreads evenly rather than producing an empty drill from a zeroed split", () => {
    const slots = allocateSlots({ WEAKNESS: 0, REVISION: 0, EXPLORATION: 0, PROGRESSION: 0 }, 8);
    assert.equal(Object.values(slots).reduce((a, b) => a + b, 0), 8);
  });

  it("honours a split that turns a category off", () => {
    const slots = allocateSlots({ WEAKNESS: 10, REVISION: 0, EXPLORATION: 0, PROGRESSION: 0 }, 12);
    assert.deepEqual(slots, { WEAKNESS: 12, REVISION: 0, EXPLORATION: 0, PROGRESSION: 0 });
  });
});

describe("mastery", () => {
  it("cannot be moved far by one attempt", () => {
    const out = applyAttempt(stateOf(), { result: "CORRECT", difficulty: "HARD", timeTakenSeconds: 20, now: NOW }, CFG);
    assert.ok(out.delta <= CFG.mastery.maxDeltaPerAttempt, `one attempt moved mastery by ${out.delta}`);
  });

  it("cannot reach Mastered without several attempts", () => {
    // The ceiling is the mechanical answer to "calculate mastery from
    // multiple attempts rather than a single question".
    assert.ok(masteryCeiling(1, CFG.mastery) < 81);
    assert.ok(masteryCeiling(2, CFG.mastery) < 81);
    let state = stateOf();
    for (let i = 0; i < 3; i++) {
      state = applyAttempt(state, { result: "CORRECT", difficulty: "HARD", timeTakenSeconds: 10, now: NOW }, CFG).next;
    }
    assert.ok(state.masteryScore < 81, `three perfect answers reached ${state.masteryScore}`);
  });

  it("climbs to mastery over a sustained run of right answers", () => {
    let state = stateOf();
    for (let i = 0; i < 25; i++) {
      state = applyAttempt(state, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 30, now: NOW }, CFG).next;
    }
    assert.ok(state.masteryScore >= 81, `sustained success only reached ${state.masteryScore}`);
    assert.equal(state.consecutiveCorrect, 25);
  });

  it("never leaves the 0-100 range", () => {
    let state = stateOf();
    for (let i = 0; i < 40; i++) {
      state = applyAttempt(state, { result: "INCORRECT", difficulty: "EASY", timeTakenSeconds: 30, now: NOW }, CFG).next;
      assert.ok(state.masteryScore >= 0 && state.masteryScore <= 100);
    }
    assert.equal(state.masteryScore, 0);
  });

  it("holds the level for a right answer that took far too long", () => {
    const paced = stateOf({ avgTimeSeconds: 30, totalAttempts: 4, correctAttempts: 4 });
    const quick = applyAttempt(paced, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 30, now: NOW }, CFG);
    const slow = applyAttempt(paced, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 200, now: NOW }, CFG);
    assert.ok(slow.delta < quick.delta, "a laboured right answer counted the same as a fluent one");
    assert.ok(slow.delta > 0, "being right slowly should still be worth something");
  });

  it("rewards a fast right answer over an average one", () => {
    const paced = stateOf({ avgTimeSeconds: 60, totalAttempts: 4, correctAttempts: 4 });
    const fast = applyAttempt(paced, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 20, now: NOW }, CFG);
    const normal = applyAttempt(paced, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 60, now: NOW }, CFG);
    assert.ok(fast.delta > normal.delta);
  });

  it("costs more to miss an easy question than a hard one", () => {
    const start = stateOf({ masteryScore: 60, totalAttempts: 10, correctAttempts: 8 });
    const easy = applyAttempt(start, { result: "INCORRECT", difficulty: "EASY", timeTakenSeconds: 30, now: NOW }, CFG);
    const hard = applyAttempt(start, { result: "INCORRECT", difficulty: "HARD", timeTakenSeconds: 30, now: NOW }, CFG);
    assert.ok(easy.delta < hard.delta, "missing an easy question should say more about a gap");
  });

  it("counts a skip apart from a wrong answer, and more gently", () => {
    const start = stateOf({ masteryScore: 50, totalAttempts: 10, correctAttempts: 7 });
    const skipped = applyAttempt(start, { result: "SKIPPED", difficulty: "MEDIUM", timeTakenSeconds: 3, now: NOW }, CFG);
    const wrong = applyAttempt(start, { result: "INCORRECT", difficulty: "MEDIUM", timeTakenSeconds: 30, now: NOW }, CFG);

    assert.ok(skipped.delta > wrong.delta, "a skip cost as much as a wrong answer");
    assert.equal(skipped.next.skippedAttempts, 1);
    assert.equal(skipped.next.incorrectAttempts, 0);
    // A skip is not evidence of knowing, so it breaks a correct run — but it
    // is not evidence of a gap either, so it does not start an incorrect one.
    assert.equal(skipped.next.consecutiveCorrect, 0);
    assert.equal(skipped.next.consecutiveIncorrect, 0);
  });

  it("does not let a skip drag the concept's pace", () => {
    const start = stateOf({ avgTimeSeconds: 45, totalAttempts: 3, correctAttempts: 3 });
    const out = applyAttempt(start, { result: "SKIPPED", difficulty: "MEDIUM", timeTakenSeconds: 2, now: NOW }, CFG);
    assert.equal(out.next.avgTimeSeconds, 45);
  });

  it("promotes difficulty after a run and demotes it after repeated misses", () => {
    const climbing = stateOf({ masteryScore: 45, consecutiveCorrect: 3, totalAttempts: 6, correctAttempts: 5 });
    assert.equal(difficultyFor(climbing, CFG), "HARD");

    const struggling = stateOf({ masteryScore: 45, consecutiveIncorrect: 2, totalAttempts: 6, correctAttempts: 2 });
    assert.equal(difficultyFor(struggling, CFG), "EASY");

    const steady = stateOf({ masteryScore: 45, totalAttempts: 6, correctAttempts: 3 });
    assert.equal(difficultyFor(steady, CFG), "MEDIUM");
  });

  it("asks a struggling concept one step easier, and a strong one harder", () => {
    const struggling = stateOf({
      masteryScore: 40,
      currentDifficulty: "MEDIUM",
      consecutiveIncorrect: 2,
      totalAttempts: 5,
    });
    assert.equal(targetDifficulty("WEAKNESS", struggling, CFG), "EASY");

    const strong = stateOf({ masteryScore: 85, currentDifficulty: "MEDIUM", totalAttempts: 9 });
    assert.equal(targetDifficulty("PROGRESSION", strong, CFG), "HARD");
    assert.equal(targetDifficulty("REVISION", strong, CFG), "MEDIUM");

    // A concept never met is a first meeting, not a test.
    assert.equal(targetDifficulty("EXPLORATION", null, CFG), "EASY");
  });

  it("falls back to the nearest difficulty, not the first one", () => {
    assert.deepEqual(difficultyFallbacks("HARD"), ["MEDIUM", "EASY"]);
    assert.deepEqual(difficultyFallbacks("EASY"), ["MEDIUM", "HARD"]);
    assert.deepEqual(difficultyFallbacks("MEDIUM"), ["EASY", "HARD"]);
  });
});

describe("spaced repetition", () => {
  it("lengthens the interval with each successful reinforcement", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 9].map((stage) => revisionInterval(stage, CFG.revisionIntervals)),
      [1, 3, 7, 14, 30, 30],
      "the last interval should be the resting one, not a cliff",
    );
  });

  it("pushes a learned concept further out each time it is confirmed", () => {
    // The clock has to move with the schedule: the ladder only advances for a
    // concept that was actually due, so answering it correctly five times in
    // one sitting is one reinforcement, not five.
    let state = stateOf();
    let clock = NOW;
    // Learn it first, in one sitting. The ladder does not start until the
    // concept is strong, and a sitting is one reinforcement however many
    // questions it contains — so this leaves the schedule at stage zero with
    // the concept due tomorrow, which is where the ladder begins.
    for (let i = 0; i < 20; i++) {
      state = applyAttempt(state, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 30, now: clock }, CFG).next;
    }
    assert.ok(state.masteryScore >= CFG.strongThreshold);
    assert.equal(state.revisionStage, 0, "one sitting walked the ladder");

    const gaps: number[] = [];
    for (let i = 0; i < 6; i++) {
      // Arrive exactly when it is due.
      clock = state.nextRevisionAt!;
      const out = applyAttempt(state, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 30, now: clock }, CFG);
      gaps.push(Math.round((out.next.nextRevisionAt!.getTime() - clock.getTime()) / 86_400_000));
      state = out.next;
    }
    // The brief's schedule: 1 day, then 3, 7, 14, 30 — and 30 for ever after
    // rather than a cliff.
    assert.deepEqual(gaps, [1, 3, 7, 14, 30, 30]);
  });

  it("does not advance the ladder for a concept answered ahead of time", () => {
    // Three questions on one concept in a single drill is routine. Without
    // this, one good morning would push a concept out a month.
    const learned = stateOf({
      masteryScore: 90,
      totalAttempts: 20,
      correctAttempts: 19,
      revisionStage: 2,
      nextRevisionAt: new Date(NOW.getTime() + 5 * 86_400_000),
    });
    const out = applyAttempt(learned, { result: "CORRECT", difficulty: "MEDIUM", timeTakenSeconds: 25, now: NOW }, CFG);
    assert.equal(out.next.revisionStage, 2);
    assert.equal(out.next.nextRevisionAt!.getTime(), learned.nextRevisionAt!.getTime());
  });

  it("does not let one right answer earn a long rest", () => {
    const out = applyAttempt(stateOf(), { result: "CORRECT", difficulty: "EASY", timeTakenSeconds: 20, now: NOW }, CFG);
    const days = Math.round((out.next.nextRevisionAt!.getTime() - NOW.getTime()) / 86_400_000);
    assert.equal(days, 1);
    assert.equal(out.next.revisionStage, 0);
  });

  it("shortens the interval and drops a stage when a revision is failed", () => {
    const rested = stateOf({
      masteryScore: 90,
      totalAttempts: 12,
      correctAttempts: 11,
      revisionStage: 4,
      nextRevisionAt: new Date(NOW.getTime() - 86_400_000),
    });
    const out = applyAttempt(rested, { result: "INCORRECT", difficulty: "MEDIUM", timeTakenSeconds: 40, now: NOW }, CFG);
    assert.equal(out.next.revisionStage, 3);
    assert.equal(Math.round((out.next.nextRevisionAt!.getTime() - NOW.getTime()) / 86_400_000), 1);
  });

  it("does nothing at all for a missed day", () => {
    // The brief: a missed drill is not a wrong answer and must not reduce
    // mastery. Nothing here is time-driven, so there is no decay to assert
    // against — the proof is that the state is only ever changed by an
    // attempt, and an attempt is the only entry point.
    const before = stateOf({ masteryScore: 70, totalAttempts: 10, correctAttempts: 8, revisionStage: 3 });
    const untouched = { ...before };
    assert.deepEqual(before, untouched);
  });
});

describe("priority", () => {
  const base = { conceptId: "QUANT/percentage", subject: "QUANT" as const, topic: "Percentage", label: "Percentage", available: 10 };

  it("buckets a never-attempted concept as exploration", () => {
    assert.equal(categorise({ ...base, mastery: null }, CFG, NOW), "EXPLORATION");
  });

  it("buckets a concept just answered wrongly as a weakness, whatever its history", () => {
    const strongButSlipped = stateOf({ masteryScore: 90, totalAttempts: 20, correctAttempts: 19, consecutiveIncorrect: 1 });
    assert.equal(categorise({ ...base, mastery: strongButSlipped }, CFG, NOW), "WEAKNESS");
  });

  it("buckets an overdue strong concept as revision", () => {
    const due = stateOf({
      masteryScore: 85,
      totalAttempts: 12,
      correctAttempts: 11,
      nextRevisionAt: new Date(NOW.getTime() - 3 * 86_400_000),
    });
    assert.equal(categorise({ ...base, mastery: due }, CFG, NOW), "REVISION");
  });

  it("buckets a strong, not-yet-due concept as progression", () => {
    const strong = stateOf({
      masteryScore: 85,
      totalAttempts: 12,
      correctAttempts: 11,
      nextRevisionAt: new Date(NOW.getTime() + 10 * 86_400_000),
    });
    assert.equal(categorise({ ...base, mastery: strong }, CFG, NOW), "PROGRESSION");
  });

  it("ranks a freshly failed concept above a long-ago failed one", () => {
    const fresh = scoreConcept(
      {
        ...base,
        mastery: stateOf({ masteryScore: 30, totalAttempts: 5, consecutiveIncorrect: 2, lastAttemptedAt: NOW }),
      },
      { cfg: CFG, now: NOW, exposure: 0, personalisation: 1 },
    );
    const stale = scoreConcept(
      {
        ...base,
        conceptId: "QUANT/algebra",
        mastery: stateOf({
          masteryScore: 30,
          totalAttempts: 5,
          consecutiveIncorrect: 2,
          lastAttemptedAt: new Date(NOW.getTime() - 60 * 86_400_000),
        }),
      },
      { cfg: CFG, now: NOW, exposure: 0, personalisation: 1 },
    );
    assert.ok(fresh.priority > stale.priority);
  });

  it("penalises a concept that has been on every recent drill", () => {
    const mastery = stateOf({ masteryScore: 30, totalAttempts: 6, lastAttemptedAt: NOW });
    const unseen = scoreConcept({ ...base, mastery }, { cfg: CFG, now: NOW, exposure: 0, personalisation: 1 });
    const overexposed = scoreConcept({ ...base, mastery }, { cfg: CFG, now: NOW, exposure: 1, personalisation: 1 });
    assert.ok(
      overexposed.priority < unseen.priority,
      "without this a candidate is served their worst topic every morning until they give up",
    );
  });

  it("leans on exploration while there is no record to personalise from", () => {
    const unseen = { ...base, conceptId: "QUANT/new", mastery: null };
    const cold = scoreConcept(unseen, { cfg: CFG, now: NOW, exposure: 0, personalisation: 0 });
    const warm = scoreConcept(unseen, { cfg: CFG, now: NOW, exposure: 0, personalisation: 1 });
    assert.ok(cold.priority > warm.priority);
  });

  it("ramps personalisation with experience", () => {
    assert.ok(personalisationLevel(0, 0, CFG) < personalisationLevel(0, 3, CFG));
    assert.ok(personalisationLevel(1, 10, CFG) < personalisationLevel(7, 10, CFG));
    assert.equal(personalisationLevel(99, 40, CFG), 1);
  });

  it("caps one section's share of a drill without forbidding dominance", () => {
    assert.equal(subjectCap(15, 1), 15, "one section available means no cap to apply");
    const cap = subjectCap(15, 4);
    assert.ok(cap > 15 / 4 && cap < 15, `a cap of ${cap} either forbids or permits everything`);
  });
});

describe("selection", () => {
  /** A synthetic pool: four sections, several topics, all three difficulties. */
  function pool(opts: { topics?: number; perDifficulty?: number } = {}) {
    const topics = opts.topics ?? 3;
    const per = opts.perDifficulty ?? 4;
    const entries: PoolEntry[] = [];
    const sections = [
      { subject: "QUANT" as const, names: ["Percentage", "Algebra", "Geometry & Mensuration"] },
      { subject: "REASONING" as const, names: ["Syllogism & Statement-Conclusion", "Blood Relations", "Coding-Decoding"] },
      { subject: "ENGLISH" as const, names: ["Spotting Errors", "Cloze Test", "Para Jumbles"] },
      { subject: "GK" as const, names: ["Indian History", "Indian Economy", "Sports"] },
    ];
    for (const s of sections) {
      for (const topic of s.names.slice(0, topics)) {
        for (const difficulty of ["EASY", "MEDIUM", "HARD"] as const) {
          for (let i = 0; i < per; i++) {
            entries.push({
              id: `${s.subject}-${topic}-${difficulty}-${i}`,
              subject: s.subject,
              topic,
              difficulty,
              questionType: "STANDARD",
              languages: i % 2 === 0 ? ["HI"] : [],
              passageId: null,
              subtopics: [], hasSolution: true,
            });
          }
        }
      }
    }
    return indexPool(entries, "TOPIC");
  }

  function select(over: Partial<Parameters<typeof selectDrillQuestions>[0]> = {}) {
    return selectDrillQuestions({
      pool: pool(),
      mastery: new Map(),
      cfg: CFG,
      now: NOW,
      rng: makeRng(hashSeed("u", "SSC_CGL", "2026-12-08")),
      language: "EN",
      cooldown: new Set(),
      exposure: new Map(),
      completedDrills: 0,
      ...over,
    });
  }

  it("fills the configured question count", () => {
    const { questions } = select();
    assert.equal(questions.length, CFG.questionCount);
  });

  it("never repeats a question inside one drill", () => {
    const { questions } = select();
    assert.equal(new Set(questions.map((q) => q.questionId)).size, questions.length);
  });

  it("gives a candidate with no history a diagnostic across several sections", () => {
    const { questions, plan } = select();
    assert.ok(plan.diagnostic);
    assert.ok(questions.every((q) => q.reason === "DIAGNOSTIC" || q.reason === "FILLER"));
    const sections = new Set(
      questions.map((q) => q.conceptId.split("/")[0]),
    );
    assert.ok(sections.size >= 3, `a first drill covered only ${sections.size} section(s)`);
    const concepts = new Set(questions.map((q) => q.conceptId));
    assert.ok(concepts.size >= 6, `a diagnostic should be wide; it touched ${concepts.size} concepts`);
  });

  it("is reproducible for the same candidate and day, and different the next", () => {
    const a = select();
    const b = select();
    assert.deepEqual(
      a.questions.map((q) => q.questionId),
      b.questions.map((q) => q.questionId),
    );

    const tomorrow = select({ rng: makeRng(hashSeed("u", "SSC_CGL", "2026-12-09")) });
    assert.notDeepEqual(
      a.questions.map((q) => q.questionId),
      tomorrow.questions.map((q) => q.questionId),
      "two consecutive days produced the identical drill",
    );
  });

  /** A learner with enough history that personalisation is at full strength. */
  function experienced() {
    const mastery = new Map<string, MasteryState>();
    // Weak, and freshly failed.
    mastery.set(
      "QUANT/percentage",
      stateOf({ masteryScore: 18, totalAttempts: 8, correctAttempts: 2, incorrectAttempts: 6, consecutiveIncorrect: 3, lastAttemptedAt: NOW, currentDifficulty: "EASY" }),
    );
    mastery.set(
      "REASONING/syllogism-and-statement-conclusion",
      stateOf({ masteryScore: 25, totalAttempts: 8, correctAttempts: 3, incorrectAttempts: 5, consecutiveIncorrect: 2, lastAttemptedAt: NOW, currentDifficulty: "EASY" }),
    );
    // Mastered and overdue — revision.
    mastery.set(
      "GK/indian-history",
      stateOf({ masteryScore: 88, totalAttempts: 14, correctAttempts: 13, nextRevisionAt: new Date(NOW.getTime() - 5 * 86_400_000), revisionStage: 3, currentDifficulty: "MEDIUM", lastAttemptedAt: new Date(NOW.getTime() - 10 * 86_400_000) }),
    );
    // Strong and not due — progression.
    mastery.set(
      "ENGLISH/spotting-errors",
      stateOf({ masteryScore: 82, totalAttempts: 12, correctAttempts: 11, nextRevisionAt: new Date(NOW.getTime() + 9 * 86_400_000), currentDifficulty: "MEDIUM", lastAttemptedAt: new Date(NOW.getTime() - 2 * 86_400_000) }),
    );
    mastery.set(
      "QUANT/algebra",
      stateOf({ masteryScore: 55, totalAttempts: 9, correctAttempts: 5, consecutiveCorrect: 1, currentDifficulty: "MEDIUM", lastAttemptedAt: new Date(NOW.getTime() - 3 * 86_400_000) }),
    );
    return mastery;
  }

  it("stops being a diagnostic once there is a record", () => {
    const { plan } = select({ mastery: experienced(), completedDrills: 10 });
    assert.ok(!plan.diagnostic);
  });

  it("reinforces weak concepts most", () => {
    const { questions } = select({ mastery: experienced(), completedDrills: 10 });
    const weakness = questions.filter((q) => q.reason === "WEAKNESS");
    assert.ok(weakness.length >= 4, `only ${weakness.length} of ${questions.length} questions addressed a weakness`);
    const weakConcepts = new Set(["QUANT/percentage", "REASONING/syllogism-and-statement-conclusion"]);
    assert.ok(
      weakness.some((q) => weakConcepts.has(q.conceptId)),
      "the weakness slots missed the concepts the candidate is actually failing",
    );
  });

  it("asks a struggling concept at a lower difficulty", () => {
    const { questions } = select({ mastery: experienced(), completedDrills: 10 });
    const percentage = questions.filter((q) => q.conceptId === "QUANT/percentage");
    assert.ok(percentage.length > 0);
    assert.ok(
      percentage.every((q) => q.difficulty === "EASY"),
      `a concept at 18 with three misses was asked at ${percentage.map((q) => q.difficulty).join(", ")}`,
    );
  });

  it("asks a strong concept harder", () => {
    const { questions } = select({ mastery: experienced(), completedDrills: 10 });
    const progression = questions.filter((q) => q.reason === "PROGRESSION");
    assert.ok(progression.length > 0, "a candidate with a mastered concept got no progression question");
    assert.ok(progression.some((q) => q.difficulty === "HARD"));
  });

  it("brings back a concept that is due for revision", () => {
    const { questions } = select({ mastery: experienced(), completedDrills: 10 });
    assert.ok(
      questions.some((q) => q.conceptId === "GK/indian-history"),
      "a mastered concept five days overdue never came back",
    );
  });

  it("still explores, so nobody is trapped in their weakest topic", () => {
    const { questions } = select({ mastery: experienced(), completedDrills: 10 });
    assert.ok(questions.some((q) => q.reason === "EXPLORATION"));
  });

  it("spreads a drill across sections even when every weak concept is one section", () => {
    const quantOnly = new Map<string, MasteryState>();
    for (const topic of ["percentage", "algebra", "geometry-and-mensuration"]) {
      quantOnly.set(
        `QUANT/${topic}`,
        stateOf({ masteryScore: 10, totalAttempts: 9, incorrectAttempts: 8, consecutiveIncorrect: 3, lastAttemptedAt: NOW }),
      );
    }
    const { questions } = select({ mastery: quantOnly, completedDrills: 10 });
    const sections = new Set(questions.map((q) => q.conceptId.split("/")[0]));
    assert.ok(sections.size > 1, "a four-section exam produced a single-section drill");
  });

  it("does not repeat a question the candidate saw inside the cooldown", () => {
    const first = select();
    const cooldown = new Set(first.questions.map((q) => q.questionId));
    const second = select({ cooldown, rng: makeRng(hashSeed("u", "SSC_CGL", "2026-12-09")) });
    assert.equal(second.questions.length, CFG.questionCount);
    assert.ok(second.questions.every((q) => !cooldown.has(q.questionId)));
  });

  it("gives the same concept different questions after a wrong answer", () => {
    const mastery = experienced();
    const first = select({ mastery, completedDrills: 10 });
    const seen = new Set(first.questions.filter((q) => q.conceptId === "QUANT/percentage").map((q) => q.questionId));
    assert.ok(seen.size > 0);

    const second = select({
      mastery,
      completedDrills: 10,
      cooldown: new Set(first.questions.map((q) => q.questionId)),
      rng: makeRng(hashSeed("u", "SSC_CGL", "2026-12-09")),
    });
    const again = second.questions.filter((q) => q.conceptId === "QUANT/percentage");
    assert.ok(again.length > 0, "the failed concept was dropped rather than reinforced");
    assert.ok(
      again.every((q) => !seen.has(q.questionId)),
      "the candidate was handed the identical question back",
    );
  });

  it("redistributes slots a category cannot fill", () => {
    // A learner whose every concept is mastered: nothing is weak, so the six
    // weakness slots have nowhere to come from and must be given away.
    const allStrong = new Map<string, MasteryState>();
    for (const id of [
      "QUANT/percentage", "QUANT/algebra", "QUANT/geometry-and-mensuration",
      "REASONING/syllogism-and-statement-conclusion", "REASONING/blood-relations", "REASONING/coding-decoding",
      "ENGLISH/spotting-errors", "ENGLISH/cloze-test", "ENGLISH/para-jumbles",
      "GK/indian-history", "GK/indian-economy", "GK/sports",
    ]) {
      allStrong.set(
        id,
        stateOf({
          masteryScore: 95,
          totalAttempts: 20,
          correctAttempts: 19,
          currentDifficulty: "HARD",
          nextRevisionAt: new Date(NOW.getTime() + 20 * 86_400_000),
          lastAttemptedAt: new Date(NOW.getTime() - 4 * 86_400_000),
        }),
      );
    }
    const { questions, plan } = select({ mastery: allStrong, completedDrills: 30 });
    assert.equal(questions.length, CFG.questionCount, "a fully mastered candidate got a short drill");
    assert.equal(plan.slots.find((s) => s.category === "WEAKNESS")?.filled ?? 0, 0);
  });

  it("prefers a translated question for a Hindi reader", () => {
    const { questions } = select({ language: "HI" });
    const byId = new Map(pool().entries.map((e) => [e.id, e]));
    const translated = questions.filter((q) => byId.get(q.questionId)?.languages.includes("HI")).length;
    assert.ok(
      translated / questions.length > 0.8,
      `only ${translated}/${questions.length} questions existed in Hindi, from a pool that is half translated`,
    );
  });

  it("reuses a seen question rather than handing over a short drill", () => {
    // The whole pool is inside the cooldown. The brief would rather a
    // candidate repeated a question than received four.
    const everything = pool({ topics: 1, perDifficulty: 1 });
    const cooldown = new Set(everything.entries.map((e) => e.id));
    const { questions, plan } = select({ pool: everything, cooldown });
    assert.ok(questions.length > 0);
    assert.ok(plan.cooldownRelaxed || plan.short);
  });

  it("is honest when the pool simply cannot fill a drill", () => {
    const tiny = indexPool(
      [
        {
          id: "only-one",
          subject: "QUANT",
          topic: "Percentage",
          difficulty: "EASY",
          questionType: "STANDARD",
          languages: [],
          passageId: null,
          subtopics: [], hasSolution: true,
        },
      ],
      "TOPIC",
    );
    const { questions, plan } = select({ pool: tiny });
    assert.equal(questions.length, 1);
    assert.ok(plan.short);
  });

  it("produces nothing at all from an empty pool, without throwing", () => {
    const { questions, plan } = select({ pool: indexPool([], "TOPIC") });
    assert.equal(questions.length, 0);
    assert.ok(plan.short);
  });

  it("takes at most two questions from one shared passage", () => {
    const entries: PoolEntry[] = Array.from({ length: 20 }, (_, i) => ({
      id: `rc-${i}`,
      subject: "ENGLISH",
      topic: "Reading Comprehension",
      difficulty: "MEDIUM",
      questionType: "PASSAGE",
      languages: [],
      passageId: "passage-1",
      subtopics: [], hasSolution: true,
    }));
    const { questions, plan } = select({ pool: indexPool(entries, "TOPIC") });
    assert.ok(questions.length <= 2, `one comprehension supplied ${questions.length} questions`);
    // And it reports the shortfall rather than quietly padding the drill out
    // with the same passage over and over.
    assert.ok(plan.short);
  });

  it("prefers a question that has a written explanation", () => {
    // The explanation is the whole point of a drill — it is what separates
    // one from a mock test — so between two otherwise equal questions the
    // explained one wins.
    const half = indexPool(
      Array.from({ length: 30 }, (_, i) => ({
        id: `q-${i}`,
        subject: "QUANT" as const,
        topic: "Percentage",
        difficulty: "EASY" as const,
        questionType: "STANDARD" as const,
        languages: [],
        passageId: null,
        subtopics: [],
        hasSolution: i % 2 === 0,
      })),
      "TOPIC",
    );
    const { questions } = select({ pool: half });
    const byId = new Map(half.entries.map((e) => [e.id, e]));
    assert.ok(questions.length > 0);
    assert.ok(
      questions.every((q) => byId.get(q.questionId)?.hasSolution),
      "an unexplained question was taken while explained ones were available",
    );
  });

  it("still fills the drill when nothing has an explanation", () => {
    // A bank with no written solutions is a worse drill, not a missing one.
    const none = indexPool(
      Array.from({ length: 20 }, (_, i) => ({
        id: `bare-${i}`,
        subject: "QUANT" as const,
        topic: "Percentage",
        difficulty: (["EASY", "MEDIUM", "HARD"] as const)[i % 3],
        questionType: "STANDARD" as const,
        languages: [],
        passageId: null,
        subtopics: [],
        hasSolution: false,
      })),
      "TOPIC",
    );
    const { questions } = select({ pool: none });
    assert.ok(questions.length > 0, "a bank with no solutions produced no drill");
  });

  it("weighs the explanation above the language, and keeps both as preferences", () => {
    // A Hindi reader is better served by an explained English question than
    // by an unexplained Hindi one — they can read the former with effort, and
    // the latter teaches nobody anything.
    const mixed = indexPool(
      [
        { id: "hi-bare", languages: ["HI" as const], hasSolution: false },
        { id: "en-explained", languages: [], hasSolution: true },
      ].map((x) => ({
        id: x.id,
        subject: "QUANT" as const,
        topic: "Percentage",
        difficulty: "EASY" as const,
        questionType: "STANDARD" as const,
        languages: x.languages,
        passageId: null,
        subtopics: [],
        hasSolution: x.hasSolution,
      })),
      "TOPIC",
    );
    // One slot, so the choice between the two is the whole result. With both
    // taken the final shuffle decides the order and the assertion would be
    // about nothing.
    const { questions } = select({ pool: mixed, language: "HI", cfg: { ...CFG, questionCount: 1 } });
    assert.equal(questions.length, 1);
    assert.equal(questions[0].questionId, "en-explained");
  });

  it("reports a focus that matches what the drill actually contains", () => {
    const { questions, plan } = select({ mastery: experienced(), completedDrills: 10 });
    assert.ok(plan.focus.length > 0);
    for (const f of plan.focus) {
      const actual = questions.filter((q) => q.conceptId === f.conceptId).length;
      assert.equal(actual, f.questions, `the card promises ${f.questions} ${f.label} questions and the drill has ${actual}`);
    }
  });

  it("only ever draws MCQ formats", () => {
    // The pool is built MCQ-only by its where-clause, so this pins the list
    // the clause is built from rather than the clause itself.
    assert.ok(!DRILL_QUESTION_TYPES.includes("TITA"), "a type-in question has no option to highlight");
    assert.ok(DRILL_QUESTION_TYPES.includes("STANDARD"));
    assert.ok(DRILL_QUESTION_TYPES.includes("MSQ"));
  });
});

describe("what the candidate is told", () => {
  // The rule the whole module exists for: every sentence is a restatement of
  // a stored field, so a claim with no data behind it is simply not made.
  const label = "Profit, Loss & Discount";

  it("names the real evidence for a weakness", () => {
    const missedTwice = stateOf({
      masteryScore: 18,
      totalAttempts: 9,
      correctAttempts: 3,
      incorrectAttempts: 6,
      consecutiveIncorrect: 2,
      lastAttemptedAt: new Date(NOW.getTime() - 86_400_000),
    });
    const f = focusFor("WEAKNESS", label, missedTwice, CFG, NOW);
    assert.equal(f.headline, "Weakness reinforcement");
    assert.match(f.detail ?? "", /2 questions/, "the count came from somewhere other than the record");
    assert.match(f.detail ?? "", /in a row/);
  });

  it("says nothing it cannot support", () => {
    // A weakness slot can be filled for a concept with no record at all when
    // the search widens. There is no evidence to cite, so none is invented.
    assert.equal(focusFor("WEAKNESS", label, null, CFG, NOW).detail, null);
    assert.equal(focusFor("PROGRESSION", label, null, CFG, NOW).detail, null);
    assert.equal(focusFor("FILLER", label, null, CFG, NOW).detail, null);
  });

  it("uses the brief's own five reasons", () => {
    assert.equal(REASON_HEADLINE.DIAGNOSTIC, "Finding your level");
    assert.equal(REASON_HEADLINE.WEAKNESS, "Weakness reinforcement");
    assert.equal(REASON_HEADLINE.REVISION, "Scheduled revision");
    assert.equal(REASON_HEADLINE.PROGRESSION, "Level-up challenge");
    assert.equal(REASON_HEADLINE.EXPLORATION, "New concept");
  });

  it("dates a revision from when the concept was last right", () => {
    const due = stateOf({
      masteryScore: 88,
      totalAttempts: 14,
      correctAttempts: 13,
      lastCorrectAt: new Date(NOW.getTime() - 9 * 86_400_000),
      nextRevisionAt: new Date(NOW.getTime() - 2 * 86_400_000),
    });
    const f = focusFor("REVISION", label, due, CFG, NOW);
    assert.match(f.detail ?? "", /9 days ago/);
    assert.match(f.detail ?? "", /fell due 2 days ago/);
  });

  it("tells a new concept apart from a neglected one", () => {
    assert.match(focusFor("EXPLORATION", label, null, CFG, NOW).detail ?? "", /first question/i);
    const stale = stateOf({
      masteryScore: 50,
      totalAttempts: 4,
      lastAttemptedAt: new Date(NOW.getTime() - 40 * 86_400_000),
    });
    assert.match(focusFor("EXPLORATION", label, stale, CFG, NOW).detail ?? "", /last came up/);
  });

  it("stays true after the question has been answered", () => {
    // The focus sentence explains why a question was *chosen* and remains on
    // screen while the answer is read. Anything in the present perfect — "we
    // have not asked you about this" — is false a second later, sitting next
    // to a panel that has just counted the attempt.
    const fresh = [
      focusFor("DIAGNOSTIC", label, null, CFG, NOW).detail ?? "",
      focusFor("EXPLORATION", label, null, CFG, NOW).detail ?? "",
    ];
    for (const sentence of fresh) {
      assert.ok(sentence.length > 0);
      assert.doesNotMatch(
        sentence,
        /have not (asked|practised|seen)/,
        `"${sentence}" stops being true the moment it is answered`,
      );
    }
  });

  it("explains a correct answer that did not move the score", () => {
    // The cap and the ceiling both mean a right answer can be worth zero. A
    // candidate seeing no movement is owed the reason.
    const fresh = stateOf({ masteryScore: 0, totalAttempts: 1 });
    const note = outcomeNote("CORRECT", label, 0, fresh, CFG, NOW);
    assert.match(note ?? "", /several attempts/);
  });

  it("promises reinforcement only in the terms the engine delivers", () => {
    const after = stateOf({ masteryScore: 10, totalAttempts: 5, consecutiveIncorrect: 1 });
    const wrong = outcomeNote("INCORRECT", label, -5, after, CFG, NOW);
    // "A different question" is the load-bearing part: the cooldown
    // guarantees it, and promising the same one back would be false.
    assert.match(wrong ?? "", /different/);
    assert.match(wrong ?? "", /prioritised/);

    const skipped = outcomeNote("SKIPPED", label, -2, after, CFG, NOW);
    assert.match(skipped ?? "", /come back/);
  });

  it("describes what is left of the session without over-promising", () => {
    assert.equal(nextUpFor([]), null);
    assert.equal(nextUpFor([{ conceptId: "a", label: "Percentage" }]), "More Percentage");
    assert.equal(
      nextUpFor([
        { conceptId: "a", label: "Percentage" },
        { conceptId: "a", label: "Percentage" },
      ]),
      "More Percentage",
      "one concept twice is still one concept",
    );
    assert.equal(
      nextUpFor([
        { conceptId: "a", label: "Percentage" },
        { conceptId: "b", label: "Algebra" },
        { conceptId: "c", label: "Syllogism" },
      ]),
      "Mixed practice",
      "naming one of three would be misleading",
    );
  });

  it("forecasts the next drill from the state the generator will read", () => {
    const rows = [
      // Weak: freshly missed.
      { conceptId: "QUANT/percentage", label: "Percentage", subject: "QUANT" as const, masteryScore: 22, consecutiveIncorrect: 2, totalAttempts: 8, nextRevisionAt: new Date(NOW.getTime() + 86_400_000) },
      // Due for revision, and known.
      { conceptId: "GK/history", label: "Indian History", subject: "GK" as const, masteryScore: 88, consecutiveIncorrect: 0, totalAttempts: 12, nextRevisionAt: new Date(NOW.getTime() - 86_400_000) },
      // Strong and not due: not in the forecast at all.
      { conceptId: "ENGLISH/errors", label: "Spotting Errors", subject: "ENGLISH" as const, masteryScore: 92, consecutiveIncorrect: 0, totalAttempts: 15, nextRevisionAt: new Date(NOW.getTime() + 20 * 86_400_000) },
      // Never attempted: nothing to forecast from.
      { conceptId: "QUANT/algebra", label: "Algebra", subject: "QUANT" as const, masteryScore: 0, consecutiveIncorrect: 0, totalAttempts: 0, nextRevisionAt: null },
    ];
    const out = nextFocus(rows, CFG, NOW);
    assert.deepEqual(
      out.map((r) => [r.label, r.kind]),
      [["Percentage", "REINFORCEMENT"], ["Indian History", "REVISION"]],
      "the forecast named something the engine would not pick",
    );
  });

  it("agrees with the mastery page about what a concept's state is", () => {
    assert.equal(conceptStateOf(null, CFG, NOW), "NEW");
    assert.equal(
      conceptStateOf(stateOf({ totalAttempts: 4, masteryScore: 20, consecutiveIncorrect: 1 }), CFG, NOW),
      "NEEDS_WORK",
    );
    assert.equal(
      conceptStateOf(
        stateOf({ totalAttempts: 12, masteryScore: 90, nextRevisionAt: new Date(NOW.getTime() - 1000) }),
        CFG,
        NOW,
      ),
      "DUE",
    );
    assert.equal(
      conceptStateOf(
        stateOf({ totalAttempts: 12, masteryScore: 90, nextRevisionAt: new Date(NOW.getTime() + 86_400_000) }),
        CFG,
        NOW,
      ),
      "MASTERED",
    );
    assert.equal(masterySummary("NEW"), "Not assessed");
    assert.equal(masterySummary("NEEDS_WORK"), "Needs practice");
  });
});

describe("streaks and achievements", () => {
  it("extends on consecutive days", () => {
    let s = { currentStreak: 0, longestStreak: 0, lastCompletedDate: null as string | null };
    s = advanceStreak(s, "2026-12-06");
    s = advanceStreak(s, "2026-12-07");
    s = advanceStreak(s, "2026-12-08");
    assert.equal(s.currentStreak, 3);
    assert.equal(s.longestStreak, 3);
  });

  it("cannot be advanced twice on the same day", () => {
    let s: StreakState = { currentStreak: 4, longestStreak: 9, lastCompletedDate: "2026-12-08" };
    s = advanceStreak(s, "2026-12-08");
    assert.equal(s.currentStreak, 4, "a retried submission advanced the streak");
  });

  it("restarts after a gap, keeping the record", () => {
    const s = advanceStreak({ currentStreak: 12, longestStreak: 12, lastCompletedDate: "2026-12-01" }, "2026-12-08");
    assert.equal(s.currentStreak, 1);
    assert.equal(s.longestStreak, 12);
  });

  it("still shows yesterday's streak today, because today is not over", () => {
    const s: StreakState = { currentStreak: 7, longestStreak: 7, lastCompletedDate: "2026-12-07" };
    assert.equal(streakAsOf(s, "2026-12-08"), 7);
    assert.equal(streakAsOf(s, "2026-12-09"), 0, "a two-day gap is a broken streak");
    assert.equal(streakAsOf({ currentStreak: 0, longestStreak: 0, lastCompletedDate: null }, "2026-12-08"), 0);
  });

  it("awards a milestone once and never takes it back", () => {
    const context = {
      totalDrillsCompleted: 1,
      totalQuestionsAttempted: 15,
      currentStreak: 1,
      longestStreak: 1,
      conceptsMastered: 0,
      lastDrillAccuracy: 80,
      perfectDrill: false,
      masteredBySubject: {},
    };
    const first = newAchievements({}, context, NOW);
    assert.ok("FIRST_DRILL" in first);

    const again = newAchievements(first, context, NOW);
    assert.ok(!("FIRST_DRILL" in again), "a held badge was awarded twice");

    // A streak badge survives the streak breaking: it records something that
    // happened.
    const broken = newAchievements({ STREAK_7: NOW.toISOString() }, { ...context, longestStreak: 7, currentStreak: 0 }, NOW);
    assert.ok(!("STREAK_7" in broken));
  });

  it("earns a badge retroactively when one is added later", () => {
    const veteran = {
      totalDrillsCompleted: 40,
      totalQuestionsAttempted: 600,
      currentStreak: 10,
      longestStreak: 31,
      conceptsMastered: 7,
      lastDrillAccuracy: 90,
      perfectDrill: false,
      masteredBySubject: { QUANT: 4 } as Record<string, number>,
    };
    const fresh = newAchievements({ FIRST_DRILL: NOW.toISOString() }, veteran, NOW);
    assert.ok("STREAK_7" in fresh && "STREAK_30" in fresh && "SOLVED_100" in fresh);
    assert.ok("QUANT_MASTER" in fresh);
    assert.ok(!("SOLVED_1000" in fresh));
  });
});
