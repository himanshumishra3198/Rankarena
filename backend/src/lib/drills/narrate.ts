import type { Difficulty, DrillResult, DrillSelectionReason, Subject } from "../../generated/prisma/enums";
import { masteryLevel } from "./concepts";
import type { DrillConfigValues } from "./config";
import type { MasteryState } from "./mastery";

/**
 * Telling a candidate why they are being asked this.
 *
 * ── Why this is a module and not strings in a component ────────────────
 *
 * The brief is explicit: "do not display fabricated personalization
 * messages". A client that writes "you've been struggling with this!" next to
 * a concept it knows nothing about is exactly that, and it is the easy thing
 * to build — the copy reads well whether or not it is true.
 *
 * So the copy is produced here, next to the record it describes, from the
 * same `MasteryState` the selection engine reads. Every sentence below is a
 * restatement of a stored field: an attempt count, a date, a score, a
 * scheduled revision. If the data cannot support a claim, the claim is not
 * made — `detail` goes null and the client shows the headline alone.
 *
 * Pure, so the claims can be tested against fixtures rather than eyeballed.
 */

/** What the candidate is told about one question, before they answer it. */
export interface QuestionFocus {
  /** Short, uppercase on screen: "Weakness reinforcement". */
  headline: string;
  /**
   * One sentence of evidence, or null when there is none worth stating.
   * Never a generalisation — always a fact about this candidate's record.
   */
  detail: string | null;
}

/** The brief's own list, which is also what the engine actually produces. */
export const REASON_HEADLINE: Record<DrillSelectionReason, string> = {
  DIAGNOSTIC: "Finding your level",
  WEAKNESS: "Weakness reinforcement",
  REVISION: "Scheduled revision",
  PROGRESSION: "Level-up challenge",
  EXPLORATION: "New concept",
  // Not one of the brief's five: a slot its own category could not fill. Said
  // plainly rather than dressed up as one of the others.
  FILLER: "Extra practice",
};

function days(from: Date, now: Date): number {
  return Math.floor((now.getTime() - from.getTime()) / 86_400_000);
}

/** "today", "yesterday", "3 days ago" — for a sentence, not a column. */
function ago(from: Date, now: Date): string {
  const d = days(from, now);
  if (d <= 0) return "earlier today";
  if (d === 1) return "yesterday";
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  return `${Math.round(d / 30)} months ago`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Why this question, in the candidate's terms.
 *
 * `label` is the concept's name. `mastery` is null for a concept they have
 * never met, which is itself the most informative case.
 *
 * `prior` is what their mocks and contests showed. A concept can be picked
 * as a weakness on that alone, and when it is, the record this function
 * usually quotes is empty — so it has to quote the papers instead, or the
 * candidate is told "weakness reinforcement" with no reason attached.
 */
export function focusFor(
  reason: DrillSelectionReason,
  label: string,
  mastery: MasteryState | null,
  cfg: DrillConfigValues,
  now: Date,
  prior?: { correct: number; total: number } | null,
): QuestionFocus {
  const headline = REASON_HEADLINE[reason];
  const m = mastery && mastery.totalAttempts > 0 ? mastery : null;

  /** The papers, in a sentence, when they have anything to say. */
  const fromPapers = (): string | null => {
    if (!prior || prior.total <= 0) return null;
    const pct = Math.round((prior.correct / prior.total) * 100);
    return `You have answered ${plural(prior.total, "question")} on ${label} in mock tests and contests, and got ${pct}% right. This drill starts there.`;
  };

  switch (reason) {
    case "DIAGNOSTIC":
      // Worded to stay true after it has been answered. The sentence explains
      // why the question was *chosen*, and it stays on screen while the
      // answer is read — "we have not asked you about this before" becomes
      // false the moment they answer, next to a panel counting the attempt.
      return {
        headline,
        detail: m
          ? `Still building a picture of your ${label} — ${plural(m.totalAttempts, "answer")} so far.`
          : fromPapers() ?? `A first look at ${label}, to find the level to start you at.`,
      };

    case "WEAKNESS": {
      // Chosen from the papers rather than from drill history: say so,
      // rather than falling through to a headline with no reason under it.
      if (!m) return { headline, detail: fromPapers() };
      // The strongest evidence first, and only what the record supports.
      if (m.consecutiveIncorrect > 0 && m.lastAttemptedAt) {
        return {
          headline,
          detail:
            m.consecutiveIncorrect === 1
              ? `You missed a ${label} question ${ago(m.lastAttemptedAt, now)}. Here is a different one on the same idea.`
              : `You have missed ${plural(m.consecutiveIncorrect, "question")} on ${label} in a row. This one is a step back towards the basics.`,
        };
      }
      if (m.incorrectAttempts > 0) {
        return {
          headline,
          detail: `${plural(m.incorrectAttempts, "answer")} wrong out of ${m.totalAttempts} on ${label}. Practising it again.`,
        };
      }
      if (m.skippedAttempts > 0) {
        return {
          headline,
          detail: `You have skipped ${plural(m.skippedAttempts, "question")} on ${label}. Coming back to it.`,
        };
      }
      return {
        headline,
        detail: `Your ${label} mastery is ${m.masteryScore}/100, below the ${cfg.weakThreshold} this drill works from.`,
      };
    }

    case "REVISION": {
      if (!m) return { headline, detail: null };
      if (m.lastCorrectAt) {
        const overdue = m.nextRevisionAt ? days(m.nextRevisionAt, now) : 0;
        const due =
          overdue > 0
            ? ` It fell due ${overdue === 1 ? "yesterday" : `${overdue} days ago`}.`
            : "";
        return {
          headline,
          detail: `You last got ${label} right ${ago(m.lastCorrectAt, now)}.${due} Checking it has stuck.`,
        };
      }
      return { headline, detail: `Coming back to ${label} to see what has stayed.` };
    }

    case "PROGRESSION":
      return {
        headline,
        detail: m
          ? `You are at ${m.masteryScore}/100 on ${label}${m.consecutiveCorrect >= 2 ? ` with ${plural(m.consecutiveCorrect, "correct answer")} in a row` : ""}, so this one is harder.`
          : null,
      };

    case "EXPLORATION":
      return {
        headline,
        detail: m
          ? m.lastAttemptedAt
            ? `${label} last came up ${ago(m.lastAttemptedAt, now)}, so it is due another look.`
            : null
          : `Your first question on ${label}.`,
      };

    case "FILLER":
    default:
      return { headline, detail: null };
  }
}

/**
 * What the engine did with the answer, said plainly.
 *
 * Shown under the solution. Again, every branch is a statement about
 * something the engine actually just did — a mastery delta it calculated, a
 * revision it scheduled, a concept it will prioritise — and not an
 * encouragement written in advance.
 */
export function outcomeNote(
  result: DrillResult,
  label: string,
  delta: number,
  after: MasteryState,
  cfg: DrillConfigValues,
  now: Date,
): string | null {
  if (result === "CORRECT") {
    if (after.nextRevisionAt && after.masteryScore >= cfg.strongThreshold) {
      const inDays = Math.max(1, days(now, after.nextRevisionAt) + 1);
      return `${label} is scheduled to come back in ${inDays === 1 ? "a day" : `${inDays} days`}.`;
    }
    if (delta === 0) {
      // Honest about the cap rather than silent: a candidate who answers
      // correctly and sees no movement deserves to know why.
      return `Mastery is built from several attempts, so this one did not move the score on its own.`;
    }
    return null;
  }

  // Wrong or skipped: the concept's priority has genuinely risen, and it will
  // be a *different* question on the same idea, which is the thing worth
  // saying.
  const sooner = result === "SKIPPED" ? "come back" : "be prioritised";
  return `A different ${label} question will ${sooner} in a future drill.`;
}

/**
 * The state of a concept, as a word.
 *
 * The same five the mastery page uses, so a candidate meets one vocabulary.
 */
export type ConceptState = "NEEDS_WORK" | "DUE" | "MASTERED" | "LEARNING" | "NEW";

export function conceptStateOf(
  m: MasteryState | null,
  cfg: DrillConfigValues,
  now: Date,
): ConceptState {
  if (!m || m.totalAttempts === 0) return "NEW";
  if (m.consecutiveIncorrect >= 1 || m.masteryScore < cfg.weakThreshold) return "NEEDS_WORK";
  if (m.nextRevisionAt && m.nextRevisionAt.getTime() <= now.getTime()) return "DUE";
  if (m.masteryScore >= 81) return "MASTERED";
  return m.masteryScore >= cfg.strongThreshold ? "MASTERED" : "LEARNING";
}

/** A short status for the mastery card: "Needs practice", "+6 this answer". */
export function masterySummary(state: ConceptState): string {
  switch (state) {
    case "NEEDS_WORK":
      return "Needs practice";
    case "DUE":
      return "Due for revision";
    case "MASTERED":
      return "Mastered";
    case "LEARNING":
      return "Learning";
    case "NEW":
    default:
      return "Not assessed";
  }
}

/**
 * What the rest of the session holds.
 *
 * Read off the questions still unanswered, so it is a description of the
 * drill rather than a promise. One concept left is named; several is "mixed
 * practice", because listing six labels is not useful and naming only one of
 * them would be misleading.
 */
export function nextUpFor(remaining: { conceptId: string; label: string }[]): string | null {
  if (remaining.length === 0) return null;
  const labels = [...new Map(remaining.map((r) => [r.conceptId, r.label])).values()];
  if (labels.length === 1) return `More ${labels[0]}`;
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return "Mixed practice";
}

/**
 * The concepts the next drill will prioritise, with the reason as a tag.
 *
 * Used by the completion page's "Next drill focus". Derived from the mastery
 * rows as they stand *after* the drill, which is the same input tomorrow's
 * generation will read — so it is a forecast from the real state rather than
 * a restatement of today's mistakes.
 */
export interface NextFocusRow {
  conceptId: string;
  label: string;
  subject: Subject;
  kind: "REINFORCEMENT" | "REVISION";
  masteryScore: number;
}

export function nextFocus(
  rows: {
    conceptId: string;
    label: string;
    subject: Subject;
    masteryScore: number;
    consecutiveIncorrect: number;
    totalAttempts: number;
    nextRevisionAt: Date | null;
  }[],
  cfg: DrillConfigValues,
  now: Date,
  limit = 4,
): NextFocusRow[] {
  const out: NextFocusRow[] = [];
  for (const r of rows) {
    if (r.totalAttempts === 0) continue;
    const weak = r.consecutiveIncorrect >= 1 || r.masteryScore < cfg.weakThreshold;
    const due =
      !weak &&
      r.nextRevisionAt !== null &&
      r.nextRevisionAt.getTime() <= now.getTime() + 86_400_000;
    if (!weak && !due) continue;
    out.push({
      conceptId: r.conceptId,
      label: r.label,
      subject: r.subject,
      kind: weak ? "REINFORCEMENT" : "REVISION",
      masteryScore: r.masteryScore,
    });
  }
  // Weakest first: that is the order tomorrow's drill will weigh them in.
  out.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === "REINFORCEMENT" ? -1 : 1) ||
      a.masteryScore - b.masteryScore ||
      a.label.localeCompare(b.label),
  );
  return out.slice(0, limit);
}

/** The level band, re-exported so a route needs one import for a concept card. */
export function levelOf(score: number) {
  return masteryLevel(score);
}

/** Difficulty, as a word a candidate reads rather than an enum. */
export function difficultyLabel(d: Difficulty): string {
  return d.charAt(0) + d.slice(1).toLowerCase();
}
