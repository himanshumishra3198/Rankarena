/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  confidenceIn,
  coverage,
  DEFAULT_CONFIDENCE_RULES,
  nextStepFor,
  standingOf,
  type Evidence,
} from "../src/lib/skilltree/state";

/**
 * What the tree is allowed to claim a candidate knows.
 *
 * The rule under test throughout is the roadmap's: one answered question
 * must not mark a concept mastered. The drill engine already prevents the
 * extreme case through its ceiling, so what these tests pin is the softer
 * one — a genuinely high score standing on four attempts out of a
 * twenty-question concept, which the tree must not report as mastery.
 */

const NOW = new Date("2026-12-12T09:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function ev(over: Partial<Evidence> = {}): Evidence {
  return {
    attempts: 10,
    lastAttemptedAt: daysAgo(2),
    questionsSeen: 10,
    questionsAvailable: 20,
    ...over,
  };
}

// ── Confidence ───────────────────────────────────────────────────────────

test("a concept never attempted has no confidence to report", () => {
  assert.equal(confidenceIn(ev({ attempts: 0, lastAttemptedAt: null }), NOW), "NONE");
});

test("confidence rises with the number of attempts behind the score", () => {
  assert.equal(confidenceIn(ev({ attempts: 1 }), NOW), "LOW");
  assert.equal(confidenceIn(ev({ attempts: 4 }), NOW), "LOW");
  assert.equal(confidenceIn(ev({ attempts: 5 }), NOW), "MEDIUM");
  assert.equal(confidenceIn(ev({ attempts: 11 }), NOW), "MEDIUM");
  assert.equal(confidenceIn(ev({ attempts: 12 }), NOW), "HIGH");
  assert.equal(confidenceIn(ev({ attempts: 60 }), NOW), "HIGH");
});

test("evidence goes stale, and says so by dropping a band", () => {
  // A score from last term should not be reported as though it were current.
  assert.equal(confidenceIn(ev({ attempts: 30, lastAttemptedAt: daysAgo(10) }), NOW), "HIGH");
  assert.equal(confidenceIn(ev({ attempts: 30, lastAttemptedAt: daysAgo(90) }), NOW), "MEDIUM");
  assert.equal(confidenceIn(ev({ attempts: 7, lastAttemptedAt: daysAgo(90) }), NOW), "LOW");
});

test("a fortnight away costs nothing", () => {
  // The threshold is six weeks on purpose: a break is not forgetting.
  assert.equal(confidenceIn(ev({ attempts: 30, lastAttemptedAt: daysAgo(14) }), NOW), "HIGH");
  assert.equal(
    confidenceIn(ev({ attempts: 30, lastAttemptedAt: daysAgo(DEFAULT_CONFIDENCE_RULES.staleAfterDays) }), NOW),
    "HIGH",
  );
});

test("staleness cannot push confidence below the floor", () => {
  // LOW is already the bottom of the scale once any evidence exists; a
  // stale LOW must not become NONE, which would mean "never attempted".
  assert.equal(confidenceIn(ev({ attempts: 2, lastAttemptedAt: daysAgo(400) }), NOW), "LOW");
});

// ── Coverage ─────────────────────────────────────────────────────────────

test("coverage is what they have met, not how well they did", () => {
  assert.equal(coverage(ev({ questionsSeen: 6, questionsAvailable: 19 })), 32);
  assert.equal(coverage(ev({ questionsSeen: 19, questionsAvailable: 19 })), 100);
  assert.equal(coverage(ev({ questionsSeen: 0, questionsAvailable: 19 })), 0);
});

test("a concept with no released questions reports no coverage rather than zero", () => {
  // Zero would read as "you have seen none of it", which blames the
  // candidate for a gap in the question bank.
  assert.equal(coverage(ev({ questionsSeen: 0, questionsAvailable: 0 })), null);
});

test("coverage cannot exceed 100 even if the pool shrinks under it", () => {
  // A question withdrawn from the bank after the candidate answered it
  // would otherwise produce 120%.
  assert.equal(coverage(ev({ questionsSeen: 12, questionsAvailable: 10 })), 100);
});

// ── Standing ─────────────────────────────────────────────────────────────

const standing = (score: number, over: Partial<Evidence> = {}, revisionAt: Date | null = null) =>
  standingOf({ masteryScore: score, evidence: ev(over), nextRevisionAt: revisionAt, now: NOW });

test("a concept never asked about is not assessed", () => {
  const s = standing(0, { attempts: 0, lastAttemptedAt: null, questionsSeen: 0 });
  assert.equal(s.state, "NOT_ASSESSED");
  assert.equal(s.confidence, "NONE");
  assert.equal(s.lowConfidenceMastery, false);
});

test("the bands follow the score once the evidence is there", () => {
  assert.equal(standing(15).state, "LEARNING");
  assert.equal(standing(40).state, "LEARNING");
  assert.equal(standing(41).state, "DEVELOPING");
  assert.equal(standing(60).state, "DEVELOPING");
  assert.equal(standing(61).state, "PROFICIENT");
  assert.equal(standing(80).state, "PROFICIENT");
  assert.equal(standing(81).state, "MASTERED");
});

test("a high score on thin evidence is not called mastery", () => {
  // The question this whole module exists to answer. Four attempts can
  // reach 85 under the engine's ceiling, and reporting that as mastery of a
  // twenty-question concept would be the tree claiming what it cannot know.
  const thin = standing(85, { attempts: 4 });
  assert.equal(thin.state, "PROFICIENT");
  assert.equal(thin.confidence, "LOW");
  assert.equal(thin.lowConfidenceMastery, true, "and it must say so, not just downgrade quietly");

  const solid = standing(85, { attempts: 25 });
  assert.equal(solid.state, "MASTERED");
  assert.equal(solid.lowConfidenceMastery, false);
});

test("mastery that has gone stale stops being reported as mastery", () => {
  // Three months untouched drops HIGH to MEDIUM, which still clears the
  // bar; but a thinner record drops to LOW and loses the claim.
  assert.equal(standing(90, { attempts: 30, lastAttemptedAt: daysAgo(90) }).state, "MASTERED");
  const faded = standing(90, { attempts: 6, lastAttemptedAt: daysAgo(90) });
  assert.equal(faded.state, "PROFICIENT");
  assert.equal(faded.lowConfidenceMastery, true);
});

test("the low-confidence flag is only ever raised about mastery", () => {
  // A developing concept on thin evidence is just developing; flagging it
  // would turn a useful warning into noise on every new topic.
  assert.equal(standing(50, { attempts: 2 }).lowConfidenceMastery, false);
  assert.equal(standing(75, { attempts: 2 }).lowConfidenceMastery, false);
});

test("revision is reported alongside the level, not instead of it", () => {
  // Collapsing the two would mean a mastered concept stops saying it is
  // mastered the moment it comes up for review.
  const due = standing(90, { attempts: 30 }, daysAgo(1));
  assert.equal(due.state, "MASTERED");
  assert.equal(due.revisionDue, true);

  const notDue = standing(90, { attempts: 30 }, new Date(NOW.getTime() + 86_400_000));
  assert.equal(notDue.revisionDue, false);
});

test("a concept never attempted is never due, whatever the row says", () => {
  const s = standingOf({
    masteryScore: 0,
    evidence: ev({ attempts: 0, lastAttemptedAt: null }),
    nextRevisionAt: daysAgo(5),
    now: NOW,
  });
  assert.equal(s.revisionDue, false);
});

// ── What the tree suggests ───────────────────────────────────────────────

test("a concept with no questions behind it suggests nothing", () => {
  // There is nothing to practise, so inviting them to practise would be a
  // dead end they discover only after clicking.
  assert.equal(nextStepFor(standing(0, { attempts: 0, questionsAvailable: 0 }), 0), null);
});

test("the suggestion matches what the standing actually says", () => {
  assert.match(nextStepFor(standing(0, { attempts: 0, lastAttemptedAt: null }), 10)!, /not been asked/i);
  assert.match(nextStepFor(standing(85, { attempts: 4 }), 10)!, /very few questions/i);
  assert.match(nextStepFor(standing(20), 10)!, /needs work/i);
  assert.match(nextStepFor(standing(50), 10)!, /coming along/i);
  assert.match(nextStepFor(standing(90, { attempts: 30 }, daysAgo(1)), 10)!, /revision/i);
});

test("a well-known concept with most of it unseen says so", () => {
  const s = standing(90, { attempts: 30, questionsSeen: 4, questionsAvailable: 20 });
  assert.match(nextStepFor(s, 20)!, /seen only 20%/);
});

test("a well-known, well-covered concept is left alone", () => {
  assert.equal(nextStepFor(standing(90, { attempts: 30, questionsSeen: 19, questionsAvailable: 20 }), 20), null);
});
