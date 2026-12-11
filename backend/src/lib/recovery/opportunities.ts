import type { Difficulty, Subject } from "../../generated/prisma/enums";
import type { ConceptRef } from "../drills/concepts";

/**
 * Which mistakes are worth going back to, and in what order.
 *
 * Pure. Everything it needs — the marked answers, the concepts, what the
 * candidate already knows — arrives as an argument, so the ranking can be
 * tested without a paper, a database or a clock.
 *
 * ── What counts as a recoverable mistake ───────────────────────────────
 *
 * Four kinds, taken from the roadmap, and they are not equally valuable:
 *
 *   INCORRECT      answered and got it wrong
 *   SKIPPED        left blank, and it was within reach
 *   SLOW_CORRECT   right, but slowly enough that it would cost marks
 *                  elsewhere in a timed paper
 *   REPEATED       the same concept missed more than once in one paper,
 *                  which is a misconception rather than a slip
 *
 * ── Why the ordering is by marks and not by count ──────────────────────
 *
 * The thing a candidate actually lost is marks, and the four kinds differ
 * sharply in how many. A wrong answer under negative marking costs the mark
 * *and* the penalty — the full swing is what a correct answer would have been
 * worth plus what the wrong one took away. A skip costs only the mark. A slow
 * correct answer costs nothing directly; it costs whatever the minutes could
 * have bought elsewhere, which is real but not measurable from one paper.
 *
 * So the ranking is by recoverable marks first, and the softer signals only
 * break ties. That keeps the session honest: it opens with the questions
 * where the candidate genuinely left the most behind, not with whichever
 * topic happens to look weakest.
 */

export type RecoveryReason = "INCORRECT" | "SKIPPED" | "SLOW_CORRECT" | "REPEATED";

export interface MarkedQuestion {
  questionId: string;
  concept: ConceptRef;
  subject: Subject;
  difficulty: Difficulty;
  /** Marks a correct answer was worth on this paper. */
  marks: number;
  /** Penalty actually applied for a wrong answer; 0 where there is none. */
  negativeMarks: number;
  answered: boolean;
  correct: boolean;
  secondsSpent: number;
}

export interface Opportunity {
  questionId: string;
  concept: ConceptRef;
  subject: Subject;
  difficulty: Difficulty;
  reason: RecoveryReason;
  /** Marks this single question swung against them. */
  recoverableMarks: number;
  secondsSpent: number;
  /** Ranking score; higher first. Exposed so a report can explain the order. */
  score: number;
}

export interface OpportunityRules {
  /** A correct answer taking more than this multiple of the paper's own
   *  median time is treated as slow. */
  slowFactor: number;
  /** Below this many seconds, a "slow" reading is noise rather than pace. */
  slowFloor: number;
  /** How many opportunities one concept may contribute. */
  perConceptCap: number;
  /** Mastery at or below which a concept counts as weak, out of 100. */
  weakMastery: number;
}

export const DEFAULT_OPPORTUNITY_RULES: OpportunityRules = {
  // Half again as long as the median. Generous on purpose: timing is a noisy
  // signal, and the roadmap says to treat it as one.
  slowFactor: 1.5,
  slowFloor: 45,
  // Three from one concept is already a diagnosis; a fourth teaches nothing
  // new and crowds out the rest of the paper.
  perConceptCap: 3,
  weakMastery: 50,
};

/** Weight by kind, applied to marks so the sort stays in marks-like units. */
const REASON_WEIGHT: Record<RecoveryReason, number> = {
  REPEATED: 1.3,
  INCORRECT: 1.2,
  SKIPPED: 1.0,
  // Nothing was lost on the paper, so this can only ever rank below the
  // others — it rides on the small constant below rather than on marks.
  SLOW_CORRECT: 0.4,
};

/**
 * The marks one question swung against the candidate.
 *
 * A wrong answer is the widest swing there is: they forfeited the mark and
 * paid the penalty on top, so the gap between what happened and what could
 * have happened is marks + negative. A skip forfeits the mark alone.
 */
export function recoverableMarks(q: MarkedQuestion): number {
  if (!q.answered) return q.marks;
  if (!q.correct) return q.marks + q.negativeMarks;
  return 0;
}

/**
 * The median of the times actually recorded.
 *
 * Median rather than mean because one abandoned question with eleven minutes
 * on it would drag a mean far enough to make every other answer look fast.
 * Zero-second entries are dropped: they mean the timer never ran, not that
 * the question was instant.
 */
export function medianSeconds(questions: MarkedQuestion[]): number {
  const times = questions.map((q) => q.secondsSpent).filter((s) => s > 0).sort((a, b) => a - b);
  if (times.length === 0) return 0;
  const mid = Math.floor(times.length / 2);
  return times.length % 2 ? times[mid] : Math.round((times[mid - 1] + times[mid]) / 2);
}

/**
 * Ranks the paper's recoverable mistakes, best first.
 *
 * `mastery` maps a concept id to what the candidate already knows, 0–100; a
 * concept missing from it has never been assessed.
 */
export function findOpportunities(
  questions: MarkedQuestion[],
  mastery: Map<string, number>,
  rules: OpportunityRules = DEFAULT_OPPORTUNITY_RULES,
): Opportunity[] {
  const median = medianSeconds(questions);

  // A concept missed more than once in one paper is a misconception rather
  // than a slip, and the roadmap asks for it to be treated differently.
  const missesByConcept = new Map<string, number>();
  for (const q of questions) {
    if (q.answered && q.correct) continue;
    missesByConcept.set(q.concept.id, (missesByConcept.get(q.concept.id) ?? 0) + 1);
  }

  const out: Opportunity[] = [];

  for (const q of questions) {
    const missed = !q.answered || !q.correct;
    const slow =
      q.answered &&
      q.correct &&
      median > 0 &&
      q.secondsSpent > rules.slowFloor &&
      q.secondsSpent > median * rules.slowFactor;

    if (!missed && !slow) continue;

    const reason: RecoveryReason = !missed
      ? "SLOW_CORRECT"
      : (missesByConcept.get(q.concept.id) ?? 0) > 1
        ? "REPEATED"
        : q.answered
          ? "INCORRECT"
          : "SKIPPED";

    const marks = recoverableMarks(q);

    /**
     * Score in marks-like units so the ordering stays explicable.
     *
     * The weighted marks carry it. The two additions are small and only
     * decide ties: a flat nudge so a slow-but-correct answer outranks
     * nothing at all, and a weakness bonus so that between two questions
     * worth the same, the concept they understand least comes first.
     */
    const weak = mastery.has(q.concept.id) && (mastery.get(q.concept.id) ?? 100) <= rules.weakMastery;
    const score = marks * REASON_WEIGHT[reason] + (slow ? 0.5 : 0) + (weak ? 0.75 : 0);

    out.push({
      questionId: q.questionId,
      concept: q.concept,
      subject: q.subject,
      difficulty: q.difficulty,
      reason,
      recoverableMarks: marks,
      secondsSpent: q.secondsSpent,
      score: Math.round(score * 100) / 100,
    });
  }

  out.sort((a, b) => b.score - a.score || a.questionId.localeCompare(b.questionId));

  // One concept may only contribute so many. Applied after the sort, so a
  // concept's best opportunities are the ones that survive.
  const used = new Map<string, number>();
  return out.filter((o) => {
    const n = used.get(o.concept.id) ?? 0;
    if (n >= rules.perConceptCap) return false;
    used.set(o.concept.id, n + 1);
    return true;
  });
}

/**
 * The difficulty to ask a transfer variant at.
 *
 * Not the difficulty of the question they got wrong. The point of the variant
 * is to find out whether the concept transferred, and a candidate who has
 * just failed something hard learns nothing from being handed another one —
 * so a repeated misconception drops a band to meet them where they are. The
 * roadmap is explicit about this: foundational first, harder afterwards.
 *
 * A skip is the opposite case. They may simply have run out of time, which is
 * not evidence about difficulty at all, so the variant stays level.
 */
export function transferDifficulty(o: Opportunity): Difficulty {
  const ladder: Difficulty[] = ["EASY", "MEDIUM", "HARD"];
  const i = ladder.indexOf(o.difficulty);
  if (o.reason === "REPEATED") return ladder[Math.max(0, i - 1)];
  return o.difficulty;
}

/** How many items a session of `questionCount` can hold, as whole pairs. */
export function opportunityBudget(questionCount: number): number {
  // Every opportunity is a retry followed by a transfer, so the session
  // length has to be even and the budget is half of it.
  return Math.max(1, Math.floor(questionCount / 2));
}
