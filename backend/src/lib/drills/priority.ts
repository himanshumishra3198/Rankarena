import type { Subject } from "../../generated/prisma/enums";
import type { DrillCategory, DrillConfigValues } from "./config";
import type { MasteryState } from "./mastery";

/**
 * One concept's record across papers the candidate has already sat.
 *
 * Declared here rather than beside the query that produces it, because this
 * module promises to read neither the database nor the clock — and importing
 * the query module for a type and a constant broke that promise in the worst
 * way available: every test file that ranks concepts began opening a Prisma
 * client and a Redis connection, and the suite went from seven minutes to
 * sixteen without a single test failing.
 */
export interface PriorEvidence {
  correct: number;
  /** Answered only. A skip says nothing about whether the concept is known. */
  total: number;
}

/**
 * Fewer than this many answers on a concept is not evidence of anything.
 *
 * Three is low, deliberately: a candidate who got all three wrong is worth
 * pointing a drill at, and the term that consumes this is a prior that drill
 * evidence overrides, not a verdict.
 */
export const MIN_PRIOR_ATTEMPTS = 3;

/**
 * Which concepts today's drill should train, and in what order.
 *
 * The brief's formula, made concrete:
 *
 *   priority =   weakness
 *              + revision urgency
 *              + recent failure
 *              + learning progress
 *              + exploration
 *              - recent exposure
 *
 * Every term is normalised to 0..1 before its weight is applied, which is the
 * only reason the weights are comparable to each other and tunable by
 * someone who is not holding the code in their head. A term that could reach
 * 40 while its neighbours top out at 1 would make its weight meaningless.
 *
 * Nothing here reads the database or the clock. A candidate's mastery rows,
 * the recent drills and `now` are all arguments, so the whole of the ranking
 * is reproducible from a fixture — which is what the thirty-day simulation
 * test relies on.
 */

const DAY_MS = 86_400_000;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A concept the pool can actually serve, with whatever is known about it. */
export interface ConceptCandidate {
  conceptId: string;
  subject: Subject;
  topic: string | null;
  label: string;
  /** Null for a concept this candidate has never met. */
  mastery: MasteryState | null;
  /**
   * What the candidate's mocks and contests already said about this concept,
   * if anything. Null where they are silent. Never written back to mastery —
   * see `priorEvidence.ts` for why this is a prior and not a score.
   */
  prior?: PriorEvidence | null;
  /** How many eligible questions exist for it, after cooldown. */
  available: number;
}

export interface ScoredConcept extends ConceptCandidate {
  priority: number;
  /** The bucket this concept belongs in, which decides which slots it fills. */
  category: DrillCategory;
  /** The terms, kept so a drill can explain itself and a test can assert one. */
  terms: {
    weakness: number;
    revision: number;
    recentFailure: number;
    learningProgress: number;
    exploration: number;
    recentExposure: number;
    /** The mock/contest prior, 0 where there is not enough of it to count. */
    priorWeakness: number;
  };
}

/**
 * How weak the papers say a concept is, 0..1, or 0 when they are too quiet
 * to say. Separate and exported so a drill can explain itself and a test can
 * assert on it without reconstructing the arithmetic.
 */
export function priorWeaknessOf(prior: PriorEvidence | null | undefined): number {
  if (!prior || prior.total < MIN_PRIOR_ATTEMPTS) return 0;
  return clamp01(1 - prior.correct / prior.total);
}

/**
 * Which bucket a concept belongs in.
 *
 * The order of these checks is the policy. Revision comes before weakness
 * because a concept that is both well known and overdue is a revision, not a
 * gap — and comes after the failure check, because a concept the candidate
 * just got wrong twice is a gap whatever its history says.
 */
export function categorise(
  c: ConceptCandidate,
  cfg: DrillConfigValues,
  now: Date,
): DrillCategory {
  const m = c.mastery;
  if (!m || m.totalAttempts === 0) {
    // Never drilled, but the papers already found it hard. Calling that
    // EXPLORATION sends it to a slot that only asks whether the candidate
    // knows the concept — a question their mocks have already answered.
    return priorWeaknessOf(c.prior) >= 0.5 ? "WEAKNESS" : "EXPLORATION";
  }
  if (m.consecutiveIncorrect >= 1) return "WEAKNESS";
  if (m.nextRevisionAt && m.nextRevisionAt.getTime() <= now.getTime() && m.masteryScore >= cfg.strongThreshold) {
    return "REVISION";
  }
  if (m.masteryScore < cfg.weakThreshold) return "WEAKNESS";
  if (m.masteryScore >= cfg.strongThreshold) return "PROGRESSION";
  // Known, not weak, not yet strong, not due: keep consolidating it.
  return "REVISION";
}

/**
 * The priority of one concept.
 *
 * `exposure` is how many of the last few drills this concept appeared in, as
 * a fraction. It is the term that stops the engine from serving somebody
 * their worst topic every morning until they give up — the brief's "include a
 * reasonable amount of exploration so users do not become permanently stuck".
 */
export function scoreConcept(
  c: ConceptCandidate,
  opts: { cfg: DrillConfigValues; now: Date; exposure: number; personalisation: number },
): ScoredConcept {
  const { cfg, now, exposure, personalisation } = opts;
  const w = cfg.weights;
  const m = c.mastery;

  // How far from mastered. Zero for a concept never attempted — its claim on
  // a slot comes from exploration, not from a weakness nobody has evidence of.
  const weakness = m && m.totalAttempts > 0 ? clamp01((100 - m.masteryScore) / 100) : 0;

  // Days overdue, saturating at a fortnight: something three months overdue
  // is not twenty times more urgent than something a fortnight overdue, it is
  // simply overdue.
  const overdueDays =
    m?.nextRevisionAt ? (now.getTime() - m.nextRevisionAt.getTime()) / DAY_MS : 0;
  const revision = clamp01(overdueDays / 14);

  // A current run of wrong answers, decayed by how long ago the last one was.
  // A concept missed twice this morning outranks one missed twice last month.
  const sinceLast = m?.lastAttemptedAt ? (now.getTime() - m.lastAttemptedAt.getTime()) / DAY_MS : Infinity;
  const recency = Number.isFinite(sinceLast) ? clamp01(1 - sinceLast / 14) : 0;
  const recentFailure = clamp01((m?.consecutiveIncorrect ?? 0) / 3) * recency;

  // Mid-climb and going well: worth another question to finish the job.
  const learningProgress =
    m && m.totalAttempts > 0 && m.masteryScore > 20 && m.masteryScore < cfg.strongThreshold
      ? clamp01((m.consecutiveCorrect + 1) / 4)
      : 0;

  // Never met, or not met in a long time. Both are "go and look at this".
  //
  // Except that the papers may already have looked. Exploration means "no
  // evidence exists", and a concept answered six times in a mock has
  // evidence — so prior evidence damps this term. Without that, a
  // diagnostic spent slots re-measuring Reading Comprehension at 5-of-6
  // while the candidate's 1-of-3 on ratio and proportion waited its turn,
  // which is the opposite of what a diagnostic is for.
  const explored = priorWeaknessOf(c.prior) > 0 || (c.prior?.total ?? 0) >= MIN_PRIOR_ATTEMPTS;
  const rawExploration = !m || m.totalAttempts === 0 ? 1 : clamp01((sinceLast - 14) / 30);
  const exploration = explored ? rawExploration * 0.4 : rawExploration;

  const recentExposure = clamp01(exposure);

  // What the papers said. This is the term that lets a candidate who has
  // sat four mocks and no drills get a drill shaped by those mocks.
  const priorWeakness = priorWeaknessOf(c.prior);

  // Personalisation ramps from 0 to 1 over the candidate's first few drills.
  // Until there is a record to personalise from, exploration carries the
  // weight and the record-derived terms are discounted — which is how a new
  // account gets a balanced diagnostic rather than a confident guess.
  //
  // The prior runs the other way to the rest. Every record-derived term is
  // scaled *up* by personalisation, because drill history earns trust as it
  // accumulates; the prior is scaled *down*, because it is the stand-in for
  // a history that does not exist yet. At full personalisation it keeps half
  // its weight rather than none — a mock sat last week is still evidence,
  // just no longer the best evidence available.
  const priority =
    personalisation * (w.weakness * weakness) +
    personalisation * (w.revision * revision) +
    personalisation * (w.recentFailure * recentFailure) +
    personalisation * (w.learningProgress * learningProgress) +
    (1 - 0.5 * personalisation) * (w.weakness * priorWeakness) +
    (1.5 - 0.5 * personalisation) * (w.exploration * exploration) -
    w.recentExposure * recentExposure;

  return {
    ...c,
    priority,
    category: categorise(c, cfg, now),
    terms: {
      weakness, revision, recentFailure, learningProgress,
      exploration, recentExposure, priorWeakness,
    },
  };
}

/**
 * How much of the engine's opinion to trust, 0 to 1.
 *
 * A candidate with no history gets a diagnostic; one with a week of drills
 * behind them gets the full thing; in between the two are blended rather than
 * switched, so the drill does not lurch the morning after the third session.
 */
export function personalisationLevel(
  completedDrills: number,
  attemptedConcepts: number,
  cfg: DrillConfigValues,
): number {
  if (attemptedConcepts < cfg.diagnosticConcepts) {
    // Not enough of the syllabus has been touched to say anything about it.
    // Scaled rather than zeroed so the second drill is already slightly
    // shaped by the first.
    return clamp01(attemptedConcepts / Math.max(cfg.diagnosticConcepts, 1)) * 0.5;
  }
  return clamp01(completedDrills / Math.max(cfg.rampDrills, 1));
}

/** True when there is not yet enough history for a personalised drill. */
export function isDiagnostic(
  completedDrills: number,
  attemptedConcepts: number,
  cfg: DrillConfigValues,
): boolean {
  return completedDrills < 1 || attemptedConcepts < cfg.diagnosticConcepts;
}

/**
 * Rank concepts within one category.
 *
 * Ties are broken by concept id rather than left to sort stability, because a
 * drill that depended on the order Postgres happened to return rows in would
 * not be reproducible, and reproducibility is the whole basis of the tests.
 */
export function rankByPriority(concepts: ScoredConcept[]): ScoredConcept[] {
  return [...concepts].sort(
    (a, b) => b.priority - a.priority || a.conceptId.localeCompare(b.conceptId),
  );
}

/**
 * Spread the chosen questions across sections.
 *
 * Without this, a candidate whose weakest four concepts are all Quant gets a
 * Quant-only drill — accurate, and not a day's practice for a four-section
 * exam. The cap is generous: a drill may be dominated by one section, it just
 * may not be entirely one section when others are available.
 */
export function subjectCap(questionCount: number, subjectsAvailable: number): number {
  if (subjectsAvailable <= 1) return questionCount;
  return Math.max(2, Math.ceil((questionCount / subjectsAvailable) * 1.8));
}
