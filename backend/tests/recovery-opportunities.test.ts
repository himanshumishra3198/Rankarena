/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_OPPORTUNITY_RULES,
  findOpportunities,
  medianSeconds,
  opportunityBudget,
  recoverableMarks,
  transferDifficulty,
  type MarkedQuestion,
} from "../src/lib/recovery/opportunities";

/**
 * Which mistakes a recovery session goes back to.
 *
 * The ordering is the product decision here: a session is short, so what it
 * opens with is what most candidates will actually do. These tests pin that
 * it opens with the marks they lost, not with whichever topic looks weakest.
 */

const concept = (id: string, label = id) => ({
  id,
  label,
  subject: "QUANT" as const,
  topic: label,
  subtopic: null,
});

function q(over: Partial<MarkedQuestion> & { questionId: string }): MarkedQuestion {
  return {
    concept: concept("quant/percentage", "Percentage"),
    subject: "QUANT",
    difficulty: "MEDIUM",
    marks: 2,
    negativeMarks: 0.5,
    answered: true,
    correct: true,
    secondsSpent: 60,
    ...over,
  };
}

test("a correct, unhurried paper leaves nothing to recover", () => {
  const paper = [q({ questionId: "a" }), q({ questionId: "b" }), q({ questionId: "c" })];
  assert.deepEqual(findOpportunities(paper, new Map()), []);
});

test("a wrong answer costs the mark and the penalty together", () => {
  // This is the whole reason wrong answers outrank skips: under negative
  // marking the swing is wider than the question is worth.
  assert.equal(recoverableMarks(q({ questionId: "a", answered: true, correct: false })), 2.5);
  assert.equal(recoverableMarks(q({ questionId: "a", answered: false, correct: false })), 2);
  assert.equal(recoverableMarks(q({ questionId: "a" })), 0);
});

test("wrong answers are offered before skips", () => {
  const paper = [
    q({ questionId: "skipped", answered: false, correct: false, concept: concept("quant/ratio", "Ratio") }),
    q({ questionId: "wrong", answered: true, correct: false }),
  ];
  const got = findOpportunities(paper, new Map());
  assert.deepEqual(got.map((o) => o.questionId), ["wrong", "skipped"]);
  assert.equal(got[0].reason, "INCORRECT");
  assert.equal(got[1].reason, "SKIPPED");
});

test("a concept missed twice is treated as a misconception, not two slips", () => {
  const paper = [
    q({ questionId: "a", answered: true, correct: false }),
    q({ questionId: "b", answered: false, correct: false }),
    q({ questionId: "c", answered: true, correct: false, concept: concept("quant/ratio", "Ratio") }),
  ];
  const got = findOpportunities(paper, new Map());
  const percentage = got.filter((o) => o.concept.id === "quant/percentage");
  assert.equal(percentage.length, 2);
  for (const o of percentage) assert.equal(o.reason, "REPEATED");
  assert.equal(got.find((o) => o.concept.id === "quant/ratio")!.reason, "INCORRECT");
});

test("a repeated misconception is met with an easier question, not a harder one", () => {
  // Handing somebody who has just failed twice a harder variant teaches
  // nothing; the roadmap asks for foundational first.
  const repeated = { reason: "REPEATED" as const, difficulty: "HARD" as const };
  assert.equal(transferDifficulty({ ...repeated } as never), "MEDIUM");
  assert.equal(transferDifficulty({ reason: "REPEATED", difficulty: "EASY" } as never), "EASY");
});

test("a skip keeps the variant at the same level", () => {
  // Running out of time says nothing about difficulty, so nothing is inferred.
  assert.equal(transferDifficulty({ reason: "SKIPPED", difficulty: "HARD" } as never), "HARD");
  assert.equal(transferDifficulty({ reason: "INCORRECT", difficulty: "MEDIUM" } as never), "MEDIUM");
});

test("a slow but correct answer is recovered, and ranks below every real loss", () => {
  const paper = [
    q({ questionId: "fast", secondsSpent: 40 }),
    q({ questionId: "normal", secondsSpent: 60 }),
    q({ questionId: "alsonormal", secondsSpent: 50 }),
    q({ questionId: "slow", secondsSpent: 200, concept: concept("quant/ratio", "Ratio") }),
    q({ questionId: "wrong", answered: true, correct: false, concept: concept("quant/algebra", "Algebra") }),
  ];
  const got = findOpportunities(paper, new Map());
  assert.deepEqual(got.map((o) => o.questionId), ["wrong", "slow"]);
  assert.equal(got[1].reason, "SLOW_CORRECT");
  assert.equal(got[1].recoverableMarks, 0, "nothing was actually lost on the paper");
});

test("a quick answer is never called slow, however far above the median", () => {
  // Twice the median of a fast paper is still only a few seconds, and
  // treating that as a pacing problem would be reading noise.
  const paper = [
    q({ questionId: "a", secondsSpent: 5 }),
    q({ questionId: "b", secondsSpent: 5 }),
    q({ questionId: "c", secondsSpent: 30 }),
  ];
  assert.deepEqual(findOpportunities(paper, new Map()), []);
});

test("the median ignores questions the timer never ran on", () => {
  // A zero means no timing was recorded, not an instant answer; counting
  // them would drag the median down and make everything else look slow.
  assert.equal(medianSeconds([q({ questionId: "a", secondsSpent: 0 }), q({ questionId: "b", secondsSpent: 60 })]), 60);
  assert.equal(medianSeconds([q({ questionId: "a", secondsSpent: 0 })]), 0);
  assert.equal(
    medianSeconds([
      q({ questionId: "a", secondsSpent: 10 }),
      q({ questionId: "b", secondsSpent: 20 }),
      q({ questionId: "c", secondsSpent: 90 }),
    ]),
    20,
  );
});

test("one bad topic cannot fill the whole session", () => {
  const paper = Array.from({ length: 8 }, (_, i) =>
    q({ questionId: `p${i}`, answered: true, correct: false }),
  );
  const got = findOpportunities(paper, new Map());
  assert.equal(got.length, DEFAULT_OPPORTUNITY_RULES.perConceptCap);
});

test("between two equal losses, the weaker concept comes first", () => {
  const paper = [
    q({ questionId: "known", answered: true, correct: false, concept: concept("quant/ratio", "Ratio") }),
    q({ questionId: "weak", answered: true, correct: false, concept: concept("quant/algebra", "Algebra") }),
  ];
  const mastery = new Map([["quant/algebra", 20], ["quant/ratio", 80]]);
  const got = findOpportunities(paper, mastery);
  assert.deepEqual(got.map((o) => o.questionId), ["weak", "known"]);
});

test("a concept never assessed is not treated as weak", () => {
  // An absent mastery row means no evidence, and no evidence is not the same
  // as evidence of weakness — otherwise every new concept would jump the queue.
  const paper = [
    q({ questionId: "unknown", answered: true, correct: false, concept: concept("quant/ratio", "Ratio") }),
    q({ questionId: "weak", answered: true, correct: false, concept: concept("quant/algebra", "Algebra") }),
  ];
  const got = findOpportunities(paper, new Map([["quant/algebra", 10]]));
  assert.deepEqual(got.map((o) => o.questionId), ["weak", "unknown"]);
});

test("a paper with no negative marking still ranks wrong above skipped", () => {
  const paper = [
    q({ questionId: "skipped", negativeMarks: 0, answered: false, correct: false, concept: concept("quant/ratio", "R") }),
    q({ questionId: "wrong", negativeMarks: 0, answered: true, correct: false }),
  ];
  // Both lose 2 marks, so the reason weighting is what separates them.
  const got = findOpportunities(paper, new Map());
  assert.deepEqual(got.map((o) => o.questionId), ["wrong", "skipped"]);
});

test("the budget is whole retry-and-transfer pairs", () => {
  assert.equal(opportunityBudget(8), 4);
  assert.equal(opportunityBudget(7), 3);
  assert.equal(opportunityBudget(1), 1, "never zero — a session of one pair is still a session");
});

test("the ranking is stable for identical questions", () => {
  // Two questions alike in every respect must not swap places between runs,
  // or a refreshed result page would show a different session.
  const paper = [
    q({ questionId: "bbb", answered: true, correct: false, concept: concept("quant/ratio", "R") }),
    q({ questionId: "aaa", answered: true, correct: false, concept: concept("quant/algebra", "A") }),
  ];
  const once = findOpportunities(paper, new Map()).map((o) => o.questionId);
  const twice = findOpportunities([...paper].reverse(), new Map()).map((o) => o.questionId);
  assert.deepEqual(once, twice);
});
