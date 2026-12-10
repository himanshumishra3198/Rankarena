import type { Difficulty } from "../generated/prisma/enums";
import { plainText } from "./topicRules";
import type { Subject } from "./topics";

/**
 * How hard a question is, and where that answer came from.
 *
 * ── The problem ────────────────────────────────────────────────────────
 *
 * `questions.difficulty` drives the drill engine's whole ladder: ask a weak
 * concept one step easier, a strong one one step harder. The bank arrived
 * with essentially every question marked MEDIUM, so the ladder ran and
 * changed nothing.
 *
 * ── Two answers, and they are not equal ────────────────────────────────
 *
 * The only real measure of difficulty is how candidates actually perform —
 * the facility index, proportion correct among those who attempted. That is
 * what `calibrate` computes, and it is the answer the engine should use
 * wherever it exists.
 *
 * Until a question has been sat enough times there is no such measure, and
 * `estimate` supplies a *provisional* one from the question's wording. It is
 * a prior, not a measurement: a topic prior, because SSC difficulty tracks
 * topic closely, plus a few structural signals. Everything it produces is
 * stamped HEURISTIC and is replaced by evidence the moment there is any.
 *
 * Saying that plainly matters more than the estimate itself. A guess
 * recorded as a guess is a useful default; a guess recorded as a fact is how
 * the engine ends up making confident decisions on invented data.
 */

export type DifficultySource = "IMPORTED" | "HEURISTIC" | "CALIBRATED" | "ADMIN";

const BANDS: Difficulty[] = ["EASY", "MEDIUM", "HARD"];

/** Moves a band by n steps, clamped. */
function shift(d: Difficulty, n: number): Difficulty {
  const i = BANDS.indexOf(d) + n;
  return BANDS[Math.min(BANDS.length - 1, Math.max(0, i))];
}

// ── The provisional estimate ─────────────────────────────────────────────

/**
 * Topics that sit away from the middle for most candidates.
 *
 * This is the strongest signal available before anyone has sat the question,
 * and it is also the most arguable thing in this file — these are the
 * conventional difficulty of SSC topics, not a measurement. Listed explicitly
 * rather than inferred so a disagreement is a one-line edit, and so the
 * admin report can show exactly which prior was applied.
 */
const EASIER_TOPICS = new Set([
  // Recall or single-step recognition.
  "Spelling Correction",
  "Synonyms & Antonyms",
  "Idioms & Phrases",
  "One Word Substitution",
  "Fill in the Blanks",
  "Sports",
  "Static GK (Books, Awards, Days)",
  "Current Affairs",
  "Art & Culture",
]);

const HARDER_TOPICS = new Set([
  // Multi-step working, or a construction to hold in the head.
  "Trigonometry & Height and Distance",
  "Geometry & Mensuration",
  "Algebra",
  "Data Interpretation",
  "Seating Arrangement & Puzzles",
  "Syllogism & Statement-Conclusion",
  "Simple & Compound Interest",
]);

export interface EstimateInput {
  subject: Subject;
  topic: string | null;
  text: string;
  hasPassage?: boolean;
  questionType?: string | null;
}

export interface Estimate {
  difficulty: Difficulty;
  /** The named signals that moved it, so the report can explain itself. */
  signals: string[];
}

/**
 * A provisional difficulty, from the topic and the shape of the stem.
 *
 * Starts at MEDIUM and moves at most one band, because the inputs do not
 * justify more. A long multi-step geometry question lands on HARD; a
 * three-word synonym lands on EASY; most things stay where they were.
 */
export function estimate(q: EstimateInput): Estimate {
  const text = plainText(q.text);
  const signals: string[] = [];
  let score = 0;

  if (q.topic && HARDER_TOPICS.has(q.topic)) {
    score += 1;
    signals.push("topic:harder");
  } else if (q.topic && EASIER_TOPICS.has(q.topic)) {
    score -= 1;
    signals.push("topic:easier");
  }

  // Length stands in for the number of steps. The thresholds are generous:
  // a stem under 80 characters is almost always a single recall or lookup,
  // and one over 320 is carrying a setup.
  if (text.length > 320) {
    score += 1;
    signals.push("long-stem");
  } else if (text.length > 0 && text.length < 80) {
    score -= 1;
    signals.push("short-stem");
  }

  // Several quantities to combine, rather than one to look up.
  const numbers = text.match(/\d+(\.\d+)?/g)?.length ?? 0;
  if (numbers >= 6) {
    score += 1;
    signals.push("many-quantities");
  }

  // A question that asks about several propositions at once — "conclusions
  // I, II and III", "statements 1 and 2" — is doing more work than one that
  // asks about a single thing.
  if (/\b(I{1,3}|1,\s*2)\s*(,|and)\s*(II{0,2}|and III|3)\b/.test(text) || /conclusions?\s+I\b/i.test(text)) {
    score += 1;
    signals.push("multi-part");
  }

  // A comprehension or data-set question carries the cost of reading the
  // passage before it can even be started.
  if (q.hasPassage) {
    score += 1;
    signals.push("passage");
  }

  /**
   * Two signals have to agree before the band moves.
   *
   * One is not enough, and the topic prior is the reason. "SSC geometry tends
   * to be harder" is a fact about the topic, not a claim about this question,
   * and on its own it labels a whole concept rather than discriminating
   * within it. Applied unchecked to the real bank it put 62 of 66 geometry
   * questions in HARD and every synonym in EASY — and a concept that holds
   * only one band breaks the thing this exists to feed: a weakness slot falls
   * back only to *easier* questions, so a candidate struggling with geometry
   * would be offered nothing at all rather than something gentler.
   *
   * Requiring corroboration — the prior plus something about this particular
   * stem, or two structural signals agreeing — keeps the estimate to the
   * questions it can actually tell apart, and leaves the rest at MEDIUM,
   * which is the honest answer when the evidence is one weak indicator.
   *
   * Still clamped to one band either side, since these signals are correlated
   * with each other and three of them agreeing is not three times the
   * evidence.
   */
  const moved = Math.abs(score) >= 2 ? shift("MEDIUM", Math.sign(score)) : "MEDIUM";
  return { difficulty: moved, signals };
}

// ── The measured answer ──────────────────────────────────────────────────

export interface Evidence {
  /** Attempts where the candidate actually answered: correct + wrong. */
  answered: number;
  correct: number;
  /** Counted but not used for the band — see the note in `calibrate`. */
  skipped: number;
}

export interface CalibrationRules {
  /** Answered attempts before the data is allowed to decide anything. */
  minAnswered: number;
  /** At or above this share correct, the question is EASY. */
  easyAbove: number;
  /** Below this share correct, it is HARD. */
  hardBelow: number;
  /**
   * How far past a boundary the rate must sit before an existing band is
   * changed. Without it a question hovering on a threshold flips every time
   * the job runs, and a drill that asked it as EASY yesterday asks it as
   * MEDIUM today for no reason a candidate could perceive.
   */
  hysteresis: number;
}

export const DEFAULT_CALIBRATION: CalibrationRules = {
  minAnswered: 8,
  easyAbove: 0.7,
  hardBelow: 0.4,
  hysteresis: 0.05,
};

export interface Calibration {
  /** Null when there is not enough evidence to say anything. */
  difficulty: Difficulty | null;
  /** Share correct among answered attempts, or null. */
  rate: number | null;
  answered: number;
  reason: string;
}

/**
 * What the attempts say, if they say enough.
 *
 * The band comes from the facility index — correct over *answered* — and
 * skips are deliberately not counted as wrong. A skipped question is often a
 * candidate out of time rather than a candidate who could not do it, and
 * folding the two together would make every late-paper question look hard.
 * The skip count is kept alongside so an admin can see a question nobody
 * attempts, which is its own signal and usually means the wording.
 */
export function calibrate(
  evidence: Evidence,
  current: Difficulty,
  rules: CalibrationRules = DEFAULT_CALIBRATION,
): Calibration {
  const { answered, correct } = evidence;
  if (answered < rules.minAnswered) {
    return {
      difficulty: null,
      rate: answered > 0 ? correct / answered : null,
      answered,
      reason: `only ${answered} answered attempt${answered === 1 ? "" : "s"}; ${rules.minAnswered} needed`,
    };
  }

  const rate = correct / answered;
  const band = bandOf(rate, rules);

  if (band === current) {
    return { difficulty: band, rate, answered, reason: "unchanged" };
  }

  // Moving bands needs the rate to be clear of the boundary, so a question
  // sitting on a threshold does not oscillate between runs.
  const boundary = band === "EASY" ? rules.easyAbove : band === "HARD" ? rules.hardBelow : null;
  if (boundary !== null) {
    const clear = band === "EASY" ? rate >= boundary + rules.hysteresis : rate <= boundary - rules.hysteresis;
    if (!clear) {
      return {
        difficulty: null,
        rate,
        answered,
        reason: `${Math.round(rate * 100)}% correct sits within ${Math.round(rules.hysteresis * 100)}% of the boundary`,
      };
    }
  } else {
    // Moving *to* MEDIUM: require clearing whichever edge it came from.
    const clear = current === "EASY" ? rate <= rules.easyAbove - rules.hysteresis : rate >= rules.hardBelow + rules.hysteresis;
    if (!clear) {
      return {
        difficulty: null,
        rate,
        answered,
        reason: `${Math.round(rate * 100)}% correct sits within ${Math.round(rules.hysteresis * 100)}% of the boundary`,
      };
    }
  }

  return {
    difficulty: band,
    rate,
    answered,
    reason: `${Math.round(rate * 100)}% correct over ${answered} attempts`,
  };
}

export function bandOf(rate: number, rules: CalibrationRules = DEFAULT_CALIBRATION): Difficulty {
  if (rate >= rules.easyAbove) return "EASY";
  if (rate < rules.hardBelow) return "HARD";
  return "MEDIUM";
}

/**
 * Whether a measured band may replace what is stored.
 *
 * A person's explicit choice is never overwritten. They may know something
 * the numbers do not — that a question is mis-keyed, or that it is easy and
 * candidates are failing it for a reason worth fixing rather than encoding.
 * The disagreement is surfaced in the admin report instead, which is the
 * useful thing to do with it.
 */
export function mayOverwrite(source: DifficultySource): boolean {
  return source !== "ADMIN";
}
