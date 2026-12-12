import { MASTERED_AT } from "../drills/stats";

/**
 * What a candidate knows about one concept, and how much that claim is worth.
 *
 * Pure. The clock, the mastery row and the question pool all arrive as
 * arguments, so every rule below can be tested without a database.
 *
 * ── Why a score is not enough ──────────────────────────────────────────
 *
 * The drill engine already caps mastery by evidence: with one attempt the
 * ceiling is 40, with four it is 85, and only at five does the whole range
 * open up. So a single lucky answer genuinely cannot mark a concept
 * mastered, and the roadmap's warning about that is already honoured by the
 * engine rather than by this file.
 *
 * What the cap does not do is say anything *out loud*. A candidate at 85 on
 * four attempts and one at 85 on forty see the same number, and the first
 * number is worth far less — it rests on four questions out of a concept
 * that may hold twenty. This module adds the two things that make the
 * difference visible:
 *
 *   confidence   how much evidence the score rests on
 *   coverage     how much of the concept they have actually met, which is a
 *                different question from how well they did on it
 *
 * ── Why revision is not a sixth state ──────────────────────────────────
 *
 * The roadmap lists "revision due" alongside learning, developing,
 * proficient and mastered. It is modelled here as a separate flag instead,
 * because it is orthogonal: a concept can be due for revision at any level
 * of knowledge, and collapsing the two would mean a mastered concept that
 * comes up for review stops reporting that it is mastered. The page shows
 * both, which is the display the roadmap asks for without the loss.
 */

export type ConceptState =
  | "NOT_ASSESSED"
  | "LEARNING"
  | "DEVELOPING"
  | "PROFICIENT"
  | "MASTERED";

/** How much the mastery score is worth. NONE means there is no score yet. */
export type Confidence = "NONE" | "LOW" | "MEDIUM" | "HIGH";

export interface Evidence {
  /** Answers recorded against this concept, across drills and recovery. */
  attempts: number;
  lastAttemptedAt: Date | null;
  /** Distinct released questions in this concept the candidate has met. */
  questionsSeen: number;
  /** Released questions the concept holds altogether. */
  questionsAvailable: number;
}

export interface ConfidenceRules {
  /** Below this many attempts the score is mostly the engine's own ceiling. */
  lowBelow: number;
  /** At or above this many attempts the score is worth stating plainly. */
  highAtOrAbove: number;
  /** After this long without an attempt, confidence drops a band. */
  staleAfterDays: number;
}

export const DEFAULT_CONFIDENCE_RULES: ConfidenceRules = {
  // Five is where the engine's ceiling stops binding, so below it the score
  // is at least partly an artefact of how little has been asked.
  lowBelow: 5,
  // Twelve is not a statistical threshold and is not presented as one. It is
  // the point at which a concept has been met often enough, across enough
  // separate days, that the number stops moving much on any single answer.
  highAtOrAbove: 12,
  // Six weeks. Long enough not to punish a fortnight's break, short enough
  // that a score from last term is not reported as though it were current.
  staleAfterDays: 42,
};

const BANDS: Confidence[] = ["NONE", "LOW", "MEDIUM", "HIGH"];

/** Drops a confidence one band, never below LOW once there is any evidence. */
function downgrade(c: Confidence): Confidence {
  if (c === "NONE" || c === "LOW") return c;
  return BANDS[BANDS.indexOf(c) - 1];
}

export function confidenceIn(
  e: Evidence,
  now: Date,
  rules: ConfidenceRules = DEFAULT_CONFIDENCE_RULES,
): Confidence {
  if (e.attempts <= 0) return "NONE";

  const base: Confidence =
    e.attempts < rules.lowBelow ? "LOW" : e.attempts >= rules.highAtOrAbove ? "HIGH" : "MEDIUM";

  if (!e.lastAttemptedAt) return base;
  const days = (now.getTime() - e.lastAttemptedAt.getTime()) / 86_400_000;
  return days > rules.staleAfterDays ? downgrade(base) : base;
}

/**
 * How much of the concept the candidate has met, 0–100, or null when the
 * concept holds no released questions at all.
 *
 * Reported separately from mastery on purpose. "78 on Percentage" and "you
 * have seen 6 of its 19 questions" are different facts, and a tree that
 * showed only the first would let a candidate believe a concept was behind
 * them when two thirds of it is still ahead.
 */
export function coverage(e: Evidence): number | null {
  if (e.questionsAvailable <= 0) return null;
  return Math.min(100, Math.round((e.questionsSeen / e.questionsAvailable) * 100));
}

export interface Standing {
  state: ConceptState;
  confidence: Confidence;
  coverage: number | null;
  /**
   * A score at mastery level that too little evidence stands behind.
   *
   * The roadmap asks for a distinct indicator for exactly this, and it is
   * worth one: the candidate is not wrong to feel good about the number,
   * but they should not plan their revision around it.
   */
  lowConfidenceMastery: boolean;
  revisionDue: boolean;
}

export interface StandingInput {
  masteryScore: number;
  evidence: Evidence;
  nextRevisionAt: Date | null;
  now: Date;
}

/**
 * Where a concept stands.
 *
 * The one rule worth spelling out: a score in the mastered band reports as
 * MASTERED only when the evidence behind it is more than thin. Otherwise it
 * reports as PROFICIENT and raises `lowConfidenceMastery`, because calling
 * four right answers across a twenty-question concept "mastered" would be
 * the tree telling a candidate something it does not know.
 */
export function standingOf(
  input: StandingInput,
  rules: ConfidenceRules = DEFAULT_CONFIDENCE_RULES,
): Standing {
  const { masteryScore, evidence, nextRevisionAt, now } = input;
  const confidence = confidenceIn(evidence, now, rules);
  const revisionDue = !!nextRevisionAt && nextRevisionAt.getTime() <= now.getTime();

  if (evidence.attempts <= 0) {
    return {
      state: "NOT_ASSESSED",
      confidence,
      coverage: coverage(evidence),
      lowConfidenceMastery: false,
      // A concept never attempted cannot be due for revision, whatever a
      // stale row says.
      revisionDue: false,
    };
  }

  const scoredMastered = masteryScore >= MASTERED_AT;
  const thin = confidence === "LOW";

  const state: ConceptState = scoredMastered
    ? thin
      ? "PROFICIENT"
      : "MASTERED"
    : masteryScore >= 61
      ? "PROFICIENT"
      : masteryScore >= 41
        ? "DEVELOPING"
        : "LEARNING";

  return {
    state,
    confidence,
    coverage: coverage(evidence),
    lowConfidenceMastery: scoredMastered && thin,
    revisionDue,
  };
}

/** What the tree suggests doing next with this concept, in one phrase. */
export function nextStepFor(s: Standing, questionsAvailable: number): string | null {
  if (questionsAvailable === 0) return null;
  if (s.state === "NOT_ASSESSED") return "Start here — you have not been asked about this yet.";
  if (s.revisionDue) return "Due for revision.";
  if (s.lowConfidenceMastery) return "Looking strong, but on very few questions. Try a few more.";
  if (s.state === "LEARNING") return "Needs work. Practise at an easier level first.";
  if (s.state === "DEVELOPING") return "Coming along. Keep going.";
  if (s.coverage !== null && s.coverage < 50) {
    return `Solid so far, but you have seen only ${s.coverage}% of the questions here.`;
  }
  return null;
}
