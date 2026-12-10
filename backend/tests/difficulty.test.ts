/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  bandOf,
  calibrate,
  DEFAULT_CALIBRATION,
  estimate,
  mayOverwrite,
} from "../src/lib/difficulty";

/**
 * Two things get tested here, and the second matters more than the first.
 *
 * `estimate` is a prior. Its job is to be roughly right and never confident,
 * so the tests assert the direction it moves and — more importantly — that it
 * cannot move further than one band however many signals pile up.
 *
 * `calibrate` makes real changes to what candidates are asked. The tests that
 * matter there are the ones that pin it *not* acting: not on thin evidence,
 * not on a rate sitting on a boundary, and never over a person's judgement.
 */

// ── The provisional estimate ─────────────────────────────────────────────

test("a one-line recall question on an easier topic reads as easy", () => {
  const { difficulty } = estimate({
    subject: "ENGLISH",
    topic: "Synonyms & Antonyms",
    text: "Select the synonym of ABANDON.",
  });
  assert.equal(difficulty, "EASY");
});

test("a multi-step geometry question reads as hard", () => {
  const { difficulty, signals } = estimate({
    subject: "QUANT",
    topic: "Geometry & Mensuration",
    text: "In triangles ABC and DEF, AB = 6 cm, BC = 8 cm, AC = 10 cm, DE = 9 cm and EF = 12 cm. If the area of triangle ABC is 24 sq cm, find the area of triangle DEF, given that the two triangles are similar and the ratio of their perimeters is 2 : 3.",
  });
  assert.equal(difficulty, "HARD");
  assert.ok(signals.includes("topic:harder"));
});

test("an unremarkable question stays in the middle", () => {
  const { difficulty, signals } = estimate({
    subject: "REASONING",
    topic: "Coding-Decoding",
    text: "In a certain code language, PAINT is written as TNIAP. How will SHIFT be written in that language?",
  });
  assert.equal(difficulty, "MEDIUM");
  assert.deepEqual(signals, []);
});

test("signals cannot stack past one band", () => {
  // Harder topic, long stem, many quantities and a passage — four signals
  // pulling the same way. A two-band jump from these would be reading more
  // into them than is there.
  const { difficulty } = estimate({
    subject: "QUANT",
    topic: "Data Interpretation",
    hasPassage: true,
    text: "The table shows the production of 5 companies A, B, C, D and E over 6 years from 2015 to 2020 in lakh tonnes: 12, 18, 24, 30, 36, 42 and 15, 21, 27, 33, 39, 45. ".repeat(3),
  });
  assert.equal(difficulty, "HARD");
});

test("an easier topic written at length does not come out easy", () => {
  // The two signals cancel rather than one winning, which is the honest
  // answer when the inputs disagree.
  const { difficulty } = estimate({
    subject: "ENGLISH",
    topic: "Fill in the Blanks",
    text: "In the following passage some words have been deleted. Read the passage carefully and select the most appropriate option to fill in each blank. ".repeat(3),
  });
  assert.equal(difficulty, "MEDIUM");
});

test("one signal is not enough to move a band", () => {
  // A short stem on an untagged question. It is *probably* easy, and the
  // signal is recorded — but a single weak indicator is not grounds for the
  // engine to start asking it as remediation, so it stays at MEDIUM.
  const { difficulty, signals } = estimate({
    subject: "GK",
    topic: null,
    text: "Who is the author of the book 'Wings of Fire'?",
  });
  assert.equal(difficulty, "MEDIUM");
  assert.deepEqual(signals, ["short-stem"], "the signal is still reported");
});

test("a topic prior on its own labels nothing", () => {
  // This is the case that forced the rule. Unchecked, "SSC geometry is
  // harder" put 62 of the real bank's 66 geometry questions in HARD — and a
  // concept holding only hard questions is one a struggling candidate can be
  // offered nothing from, because a weakness slot falls back only to easier.
  const { difficulty } = estimate({
    subject: "QUANT",
    topic: "Geometry & Mensuration",
    text: "The radius of a circle is 14 cm. Find its circumference in cm.",
  });
  assert.equal(difficulty, "MEDIUM");
});

test("two signals agreeing is enough", () => {
  const { difficulty } = estimate({
    subject: "GK",
    topic: null,
    // Long, and carrying several quantities to combine. Two structural
    // signals agreeing, with no topic prior involved at all.
    text:
      "A train 250 m long travelling at 72 km/h crosses a platform 400 m long in a certain time, " +
      "while a second train 300 m long travelling at 54 km/h in the opposite direction crosses the " +
      "same platform in a different time. A third train 180 m long takes 15 seconds to cross a pole. " +
      "Find the ratio of the first two times, given that the platform is used by all three.",
  });
  assert.equal(difficulty, "HARD");
});

// ── The measured answer ──────────────────────────────────────────────────

test("thin evidence decides nothing", () => {
  const c = calibrate({ answered: 3, correct: 3, skipped: 0 }, "MEDIUM");
  assert.equal(c.difficulty, null);
  assert.equal(c.rate, 1);
  assert.match(c.reason, /3 answered attempts/);
});

test("no evidence at all reports no rate rather than zero", () => {
  // A rate of 0 would read as "nobody got it right", which is a very
  // different claim from "nobody has tried it".
  const c = calibrate({ answered: 0, correct: 0, skipped: 4 }, "MEDIUM");
  assert.equal(c.rate, null);
  assert.equal(c.difficulty, null);
});

test("a question most people get right becomes easy", () => {
  const c = calibrate({ answered: 20, correct: 18, skipped: 0 }, "MEDIUM");
  assert.equal(c.difficulty, "EASY");
  assert.match(c.reason, /90% correct over 20 attempts/);
});

test("a question most people get wrong becomes hard", () => {
  const c = calibrate({ answered: 20, correct: 4, skipped: 0 }, "MEDIUM");
  assert.equal(c.difficulty, "HARD");
});

test("skips are not counted as failures", () => {
  // Ten people answered and nine were right; forty walked past it. Folding
  // the skips in would read as 18% correct and mark it HARD, which would be
  // wrong — a question nobody attempts is usually a question late in a paper.
  const c = calibrate({ answered: 10, correct: 9, skipped: 40 }, "MEDIUM");
  assert.equal(c.difficulty, "EASY");
});

test("a rate sitting on a boundary does not move the band", () => {
  // Exactly at the easy threshold. Moving here would flip back on the next
  // pass, and a candidate would see the same question labelled differently
  // two days running for no reason they could perceive.
  const c = calibrate({ answered: 20, correct: 14, skipped: 0 }, "MEDIUM");
  assert.equal(bandOf(0.7), "EASY");
  assert.equal(c.difficulty, null);
  assert.match(c.reason, /within 5% of the boundary/);
});

test("a rate clear of the boundary does move it", () => {
  const c = calibrate({ answered: 20, correct: 16, skipped: 0 }, "MEDIUM");
  assert.equal(c.difficulty, "EASY");
});

test("hysteresis also guards the way back to the middle", () => {
  // Stored EASY, now measuring 68% — below the easy line but inside the
  // margin, so it stays put.
  const held = calibrate({ answered: 25, correct: 17, skipped: 0 }, "EASY");
  assert.equal(held.difficulty, null);

  // Clearly below it now.
  const moved = calibrate({ answered: 25, correct: 14, skipped: 0 }, "EASY");
  assert.equal(moved.difficulty, "MEDIUM");
});

test("a band already correct is reported as unchanged, not as null", () => {
  // The distinction matters to the caller: "measured, and it agrees" is a
  // result worth storing, where "no measurement" is not.
  const c = calibrate({ answered: 30, correct: 27, skipped: 0 }, "EASY");
  assert.equal(c.difficulty, "EASY");
  assert.equal(c.reason, "unchanged");
});

test("the thresholds behave at their edges", () => {
  assert.equal(bandOf(1), "EASY");
  assert.equal(bandOf(DEFAULT_CALIBRATION.easyAbove), "EASY");
  assert.equal(bandOf(0.69), "MEDIUM");
  assert.equal(bandOf(DEFAULT_CALIBRATION.hardBelow), "MEDIUM");
  assert.equal(bandOf(0.39), "HARD");
  assert.equal(bandOf(0), "HARD");
});

test("stricter rules can be handed in without touching the defaults", () => {
  const strict = { minAnswered: 50, easyAbove: 0.85, hardBelow: 0.25, hysteresis: 0.02 };
  const c = calibrate({ answered: 20, correct: 19, skipped: 0 }, "MEDIUM", strict);
  assert.equal(c.difficulty, null, "20 attempts is not 50");
  assert.equal(DEFAULT_CALIBRATION.minAnswered, 8, "the defaults are untouched");
});

// ── Provenance ───────────────────────────────────────────────────────────

test("a person's choice is never overwritten", () => {
  assert.equal(mayOverwrite("ADMIN"), false);
  assert.equal(mayOverwrite("IMPORTED"), true);
  assert.equal(mayOverwrite("HEURISTIC"), true);
  // Including by a later measurement: fresher evidence should win over
  // staler evidence.
  assert.equal(mayOverwrite("CALIBRATED"), true);
});
