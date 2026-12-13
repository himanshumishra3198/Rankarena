import type { Difficulty, DrillSelectionReason, Language, Subject } from "../../generated/prisma/enums";
import { allocateSlots, DRILL_CATEGORIES, type DrillCategory, type DrillConfigValues } from "./config";
import { conceptSimilarity } from "./concepts";
import { difficultyLadder, targetDifficulty, type MasteryState } from "./mastery";
import {
  isDiagnostic,
  personalisationLevel,
  rankByPriority,
  scoreConcept,
  subjectCap,
  type ConceptCandidate,
  type ScoredConcept,
  type PriorEvidence,
} from "./priority";
import type { Pool, PoolEntry } from "./pool";
import type { Rng } from "./random";

/**
 * Choosing fifteen questions.
 *
 * This is the brief's generation workflow, in one pure function. Everything
 * it needs — the eligible pool, the candidate's mastery, what they have seen
 * lately, the clock, the randomness — arrives as an argument, so a drill is
 * entirely reproducible from its inputs and the thirty-day adaptation test
 * can run without a database.
 *
 * The shape of it:
 *
 *   1. Every concept the pool can serve becomes a candidate, with a count of
 *      how many questions it still has after the cooldown.
 *   2. Each is scored and bucketed — weak, due for revision, unexplored,
 *      ready for harder.
 *   3. Slots are allocated per bucket from the configured distribution.
 *   4. Buckets are filled round-robin across their concepts, so six weakness
 *      questions become two or three concepts rather than six questions on
 *      the same one.
 *   5. Slots a bucket could not fill are redistributed, then filled from the
 *      wider pool, and only as a last resort by relaxing the cooldown.
 *
 * Two invariants hold whatever the inputs:
 *
 *   - No question appears twice in one drill.
 *   - No question from another examination can appear at all. That is not
 *     enforced here: the pool was built with the exam in the where-clause, so
 *     there is nothing to exclude. This file never sees a foreign question.
 */

export interface DrillSlotPlan {
  category: DrillCategory | "DIAGNOSTIC" | "FILLER";
  /** Slots the distribution asked for. */
  requested: number;
  /** Slots actually filled from this category. */
  filled: number;
}

export interface DrillPlanConcept {
  conceptId: string;
  label: string;
  subject: Subject;
  reason: DrillSelectionReason;
  questions: number;
  masteryScore: number | null;
}

export interface DrillPlan {
  algorithmVersion: number;
  diagnostic: boolean;
  /** 0 to 1: how far the engine is trusting this candidate's record. */
  personalisation: number;
  slots: DrillSlotPlan[];
  /** What today is training, in the order it should be listed. */
  focus: DrillPlanConcept[];
  weights: DrillConfigValues["weights"];
  /** Set when the pool was exhausted and recently-seen questions were reused. */
  cooldownRelaxed: boolean;
  /** Set when the pool could not fill the configured question count. */
  short: boolean;
  /**
   * What the candidate's mocks and contests said about each concept this
   * drill chose, frozen at generation.
   *
   * Stored rather than re-read: the room narrates every question's reason on
   * every load, and recomputing this from the papers each time made the hot
   * path do three queries and a full re-marking pass. Freezing it also keeps
   * the explanation honest — the drill says what it knew when it chose, not
   * what the record happens to say a week later, which is the same reason
   * the questions themselves are snapshotted.
   */
  priors?: Record<string, { correct: number; total: number }>;
  /**
   * How the questions actually fell across sections, largest first.
   *
   * A diagnostic spreads one question per concept across every section, so
   * naming three concepts describes it badly: a drill that was seven
   * fifteenths Quant was being summarised as "Reading Comprehension, Indian
   * Polity, Series" purely because those three concepts happened to have
   * two questions each while seven Quant concepts had one apiece.
   */
  spread?: { subject: Subject; questions: number }[];
}

export interface SelectedQuestion {
  questionId: string;
  conceptId: string;
  reason: DrillSelectionReason;
  /** The question's own difficulty, recorded as assigned. */
  difficulty: Difficulty;
}

export interface SelectionInput {
  pool: Pool;
  /** Concept id to the candidate's record. Absent means never attempted. */
  mastery: Map<string, MasteryState>;
  cfg: DrillConfigValues;
  now: Date;
  rng: Rng;
  /** The language the drill is being generated in, for the translation bonus. */
  language: Language;
  /** Questions this candidate has already met inside the cooldown window. */
  cooldown: Set<string>;
  /** Concept id to the fraction of recent drills it appeared in. */
  exposure: Map<string, number>;
  completedDrills: number;
  /**
   * Concept id to what this candidate's mocks and contests already showed.
   * Optional: a caller with no papers to read passes nothing and the ranking
   * behaves exactly as it did before this existed.
   */
  prior?: Map<string, PriorEvidence>;
}

export interface SelectionOutcome {
  questions: SelectedQuestion[];
  plan: DrillPlan;
}

export const ALGORITHM_VERSION = 1;

/** No more than this many questions from one passage, so a drill is not one
 * comprehension read five times. */
const MAX_PER_PASSAGE = 2;

const REASON_OF: Record<DrillCategory | "DIAGNOSTIC", DrillSelectionReason> = {
  WEAKNESS: "WEAKNESS",
  REVISION: "REVISION",
  EXPLORATION: "EXPLORATION",
  PROGRESSION: "PROGRESSION",
  DIAGNOSTIC: "DIAGNOSTIC",
};

/** The order buckets are filled in, and the order spare slots flow through. */
const FILL_ORDER: DrillCategory[] = ["WEAKNESS", "REVISION", "PROGRESSION", "EXPLORATION"];

export function selectDrillQuestions(input: SelectionInput): SelectionOutcome {
  const { pool, mastery, cfg, now, rng, language, cooldown, exposure, completedDrills, prior } = input;

  // ── 1. Candidates ──────────────────────────────────────────────────────
  const candidates: ConceptCandidate[] = [];
  for (const [conceptId, concept] of pool.concepts) {
    const entries = pool.byConcept.get(conceptId) ?? [];
    candidates.push({
      conceptId,
      subject: concept.subject,
      topic: concept.topic,
      label: concept.label,
      mastery: mastery.get(conceptId) ?? null,
      prior: prior?.get(conceptId) ?? null,
      available: entries.filter((e) => !cooldown.has(e.id)).length,
    });
  }

  const attemptedConcepts = [...mastery.values()].filter((m) => m.totalAttempts > 0).length;
  const diagnostic = isDiagnostic(completedDrills, attemptedConcepts, cfg);
  const personalisation = personalisationLevel(completedDrills, attemptedConcepts, cfg);

  const scored = candidates.map((c) =>
    scoreConcept(c, { cfg, now, exposure: exposure.get(c.conceptId) ?? 0, personalisation }),
  );

  // ── 2. Slots ───────────────────────────────────────────────────────────
  const chosen: SelectedQuestion[] = [];
  const used = new Set<string>();
  const perSubject = new Map<Subject, number>();
  const perPassage = new Map<string, number>();
  const perConcept = new Map<string, number>();
  const cap = subjectCap(cfg.questionCount, new Set(candidates.map((c) => c.subject)).size);

  const state: FillState = {
    chosen,
    used,
    perSubject,
    perPassage,
    perConcept,
    cap,
    passageCap: MAX_PER_PASSAGE,
    pool,
    cfg,
    rng,
    language,
    cooldown,
    mastery,
    neighbourhoods: new Map(),
  };

  const slots: DrillSlotPlan[] = [];

  if (diagnostic) {
    // No record worth personalising from. Spread the whole drill across as
    // many concepts and sections as it has questions for, which is both the
    // fairest first session and the fastest way to get a record to work with.
    const filled = fillDiagnostic(state, scored, cfg.questionCount);
    slots.push({ category: "DIAGNOSTIC", requested: cfg.questionCount, filled });
  } else {
    const allocation = allocateSlots(cfg.distribution, cfg.questionCount);
    const byCategory = new Map<DrillCategory, ScoredConcept[]>();
    for (const c of DRILL_CATEGORIES) {
      byCategory.set(c, rankByPriority(scored.filter((s) => s.category === c)));
    }

    let spare = 0;
    for (const category of FILL_ORDER) {
      const requested = allocation[category];
      const filled = fillCategory(state, byCategory.get(category) ?? [], category, requested);
      spare += requested - filled;
      slots.push({ category, requested, filled });
    }

    // ── 3. Redistribution ────────────────────────────────────────────────
    //
    // A bucket that came up short gives its slots to the others in the same
    // order, because the reason it came up short — no weak concepts, nothing
    // due — is a fact about this candidate and not a reason to hand them a
    // shorter drill.
    if (spare > 0) {
      for (const category of FILL_ORDER) {
        if (spare <= 0) break;
        const extra = fillCategory(state, byCategory.get(category) ?? [], category, spare);
        const slot = slots.find((s) => s.category === category);
        if (slot) slot.filled += extra;
        spare -= extra;
      }
    }
  }

  // ── 4. Filler ──────────────────────────────────────────────────────────
  //
  // Still short: take anything eligible, ranked by concept priority, so the
  // extra questions are at least the most useful of what is left.
  let fillerFilled = 0;
  if (chosen.length < cfg.questionCount) {
    fillerFilled = fillAnything(state, rankByPriority(scored), cfg.questionCount - chosen.length, false);
  }

  // ── 5. Relax the cooldown ──────────────────────────────────────────────
  //
  // The pool is exhausted: every eligible question has been seen recently.
  // Repeating one is better than handing over a drill of four questions, and
  // the plan records that it happened so the dashboard can say so.
  let cooldownRelaxed = false;
  if (chosen.length < cfg.questionCount) {
    const before = chosen.length;
    fillerFilled += fillAnything(state, rankByPriority(scored), cfg.questionCount - chosen.length, true);
    cooldownRelaxed = chosen.length > before;
  }

  if (fillerFilled > 0) slots.push({ category: "FILLER", requested: fillerFilled, filled: fillerFilled });

  // ── 6. Order ───────────────────────────────────────────────────────────
  //
  // Shuffled rather than grouped by category: a session that opened with six
  // questions on the candidate's worst topic would be six chances to give up
  // before reaching anything they can do.
  const ordered = rng.shuffle(chosen);

  return {
    questions: ordered,
    plan: {
      algorithmVersion: ALGORITHM_VERSION,
      diagnostic,
      personalisation: Math.round(personalisation * 100) / 100,
      slots: slots.filter((s) => s.requested > 0 || s.filled > 0),
      focus: buildFocus(ordered, scored),
      priors: priorsFor(ordered, candidates),
      spread: spreadOf(ordered, scored),
      weights: cfg.weights,
      cooldownRelaxed,
      short: ordered.length < cfg.questionCount,
    },
  };
}

// ── Filling ──────────────────────────────────────────────────────────────

interface FillState {
  chosen: SelectedQuestion[];
  used: Set<string>;
  perSubject: Map<Subject, number>;
  perPassage: Map<string, number>;
  perConcept: Map<string, number>;
  /** Most questions one section may contribute. */
  cap: number;
  /** Most questions one shared passage may contribute. */
  passageCap: number;
  pool: Pool;
  cfg: DrillConfigValues;
  rng: Rng;
  language: Language;
  cooldown: Set<string>;
  mastery: Map<string, MasteryState>;
  /**
   * Concept id to the concepts worth falling back to, nearest first.
   *
   * Memoised because the search widens on most picks and the ranking is over
   * every concept in the pool. Recomputing it per pick turned a drill into
   * a quadratic walk the day the bank is tagged at subtopic level.
   */
  neighbourhoods: Map<string, { near: string[]; wide: string[] }>;
}

/**
 * Fill a bucket's slots, one question per concept per pass.
 *
 * Round-robin rather than draining the top concept first: six weakness slots
 * should be two or three concepts the candidate is struggling with, not six
 * questions on one. A concept is allowed a second question only once every
 * concept in the bucket has had a first.
 */
function fillCategory(
  state: FillState,
  concepts: ScoredConcept[],
  category: DrillCategory,
  slots: number,
): number {
  if (slots <= 0 || concepts.length === 0) return 0;
  let filled = 0;
  let progressed = true;

  while (filled < slots && progressed) {
    progressed = false;
    for (const concept of concepts) {
      if (filled >= slots) break;
      const pick = pickForConcept(state, concept, category);
      if (!pick) continue;
      commit(state, pick);
      filled++;
      progressed = true;
    }
  }
  return filled;
}

/**
 * A diagnostic drill: as wide as it can be.
 *
 * One question per concept, cycling through sections so the spread is even,
 * before any concept gets a second. A new candidate should leave their first
 * session having touched eight or ten different things, because that is the
 * record every later drill is built from.
 */
function fillDiagnostic(state: FillState, concepts: ScoredConcept[], slots: number): number {
  // Interleaved by section rather than shuffled flat, so a syllabus with
  // thirty Quant concepts and one GK concept still produces a drill with GK
  // in it.
  const bySubject = new Map<Subject, ScoredConcept[]>();
  for (const c of state.rng.shuffle(concepts)) {
    const list = bySubject.get(c.subject);
    if (list) list.push(c);
    else bySubject.set(c.subject, [c]);
  }
  // Shuffled above so concepts the ranking cannot separate come out in a
  // different order each day, then sorted by priority within each section.
  // The interleave below still takes one concept per section per pass, so
  // the drill is exactly as wide as it was; what changes is which concept
  // represents each section. Where a candidate's mocks already showed a
  // weakness, the diagnostic now asks about that rather than about an
  // arbitrary member of the same section.
  for (const list of bySubject.values()) {
    list.sort((a, b) => b.priority - a.priority);
  }
  const order: ScoredConcept[] = [];
  const queues = [...bySubject.values()];
  for (let i = 0; order.length < concepts.length; i++) {
    let moved = false;
    for (const q of queues) {
      const next = q[i];
      if (next) {
        order.push(next);
        moved = true;
      }
    }
    if (!moved) break;
  }

  let filled = 0;
  let progressed = true;
  while (filled < slots && progressed) {
    progressed = false;
    for (const concept of order) {
      if (filled >= slots) break;
      const pick = pickForConcept(state, concept, "DIAGNOSTIC");
      if (!pick) continue;
      commit(state, pick);
      filled++;
      progressed = true;
    }
  }
  return filled;
}

/**
 * The last resort, in two passes.
 *
 * `relaxCooldown` is the second one. It also drops the per-section cap: at
 * that point the choice is between an unbalanced drill and a short one, and a
 * short drill is the worse of the two.
 *
 * The per-passage cap is *not* dropped, and that is deliberate. The cooldown
 * exists to keep a candidate from meeting the same question twice in a
 * fortnight, and repeating one is a fair price for a full drill. The passage
 * cap is a different thing: it is what stops a session from being one reading
 * comprehension answered fifteen times, which is not a daily drill whatever
 * length it is. A short drill is the better outcome there, and the plan says
 * so.
 */
function fillAnything(
  state: FillState,
  concepts: ScoredConcept[],
  slots: number,
  relaxCooldown: boolean,
): number {
  let filled = 0;
  let progressed = true;
  const relaxed: FillState = relaxCooldown ? { ...state, cap: Number.POSITIVE_INFINITY } : state;

  while (filled < slots && progressed) {
    progressed = false;
    for (const concept of concepts) {
      if (filled >= slots) break;
      const pick = pickForConcept(relaxed, concept, "FILLER", relaxCooldown);
      if (!pick) continue;
      // Committed against the real state, so the shared sets stay in step.
      commit(state, pick);
      filled++;
      progressed = true;
    }
  }
  return filled;
}

/**
 * One question for one concept, at the right level.
 *
 * The difficulty ladder is tried in order — the target first, then its
 * nearest neighbours — so a candidate who should be on MEDIUM gets MEDIUM
 * when it exists and EASY rather than nothing when it does not.
 *
 * The concept is not the only place to look. When it is exhausted the search
 * widens along the brief's similarity ladder — same topic, then same section
 * — which is also what makes "give them a different question on the same
 * idea" work after a wrong answer: the concept's other questions are tried
 * first, and only a genuinely empty concept falls outward.
 */
function pickForConcept(
  state: FillState,
  concept: ScoredConcept,
  purpose: DrillCategory | "DIAGNOSTIC" | "FILLER",
  ignoreCooldown = false,
): { entry: PoolEntry; conceptId: string; reason: DrillSelectionReason } | null {
  const { pool, cfg } = state;
  const basis = purpose === "FILLER" ? "REVISION" : purpose;
  const reason: DrillSelectionReason = purpose === "FILLER" ? "FILLER" : REASON_OF[purpose];

  // How far the search may widen. A bucket with a purpose stays close — a
  // weakness slot exists to train one idea, and a question two topics away
  // does not train it. The filler pass has no such claim and may take
  // anything in the section.
  const { near, wide } = neighbourhoodOf(state, concept.conceptId);
  const search = purpose === "FILLER" ? [concept.conceptId, ...near, ...wide] : [concept.conceptId, ...near];

  for (const conceptId of search) {
    const entries = pool.byConcept.get(conceptId);
    if (!entries?.length) continue;

    // The level is a property of the concept being asked, not of the one the
    // search started from. Without this, a slot that widened from a mastered
    // concept would ask its neighbour at the mastered concept's difficulty —
    // which for a candidate's worst topic means a hard question on exactly
    // the thing they cannot do.
    const mastery = state.mastery.get(conceptId) ?? null;
    const ladder: Difficulty[] = difficultyLadder(basis, targetDifficulty(basis, mastery, cfg));

    for (const difficulty of ladder) {
      const viable = entries.filter((e) => e.difficulty === difficulty && isViable(state, e, ignoreCooldown));
      if (!viable.length) continue;
      const entry = bestOf(state, viable);
      if (entry) return { entry, conceptId, reason };
    }
  }
  return null;
}

/**
 * The concepts to fall back to, nearest first.
 *
 * `near` is the brief's similarity ladder at its useful rungs: another
 * concept under the same topic — which at subtopic granularity is "a
 * different kind of profit-and-loss question", and at topic granularity is
 * empty, because the concept *is* the topic. `wide` is the rest of the
 * section, which is only ever reached by the filler pass.
 *
 * The exam is absent from both, because it cannot be crossed: the pool was
 * built from one exam's questions, so there is no concept here belonging to
 * another.
 */
function neighbourhoodOf(state: FillState, conceptId: string): { near: string[]; wide: string[] } {
  const cached = state.neighbourhoods.get(conceptId);
  if (cached) return cached;

  const self = state.pool.concepts.get(conceptId);
  const near: string[] = [];
  const wide: string[] = [];
  if (self) {
    const ranked = [...state.pool.concepts.values()]
      .filter((c) => c.id !== self.id)
      .map((c) => ({ id: c.id, sim: conceptSimilarity(self, c) }))
      .filter((x) => x.sim > 0)
      .sort((a, b) => b.sim - a.sim || a.id.localeCompare(b.id));
    for (const r of ranked) (r.sim >= 0.7 ? near : wide).push(r.id);
  }

  const out = { near, wide };
  state.neighbourhoods.set(conceptId, out);
  return out;
}

/** Whether a question may be taken, given everything already chosen. */
function isViable(state: FillState, e: PoolEntry, ignoreCooldown: boolean): boolean {
  if (state.used.has(e.id)) return false;
  if (!ignoreCooldown && state.cooldown.has(e.id)) return false;
  if ((state.perSubject.get(e.subject) ?? 0) >= state.cap) return false;
  if (e.passageId && (state.perPassage.get(e.passageId) ?? 0) >= state.passageCap) return false;
  return true;
}

/**
 * Which of several viable questions to take.
 *
 * Shuffled by the seeded source first, so the same candidate on the same day
 * gets the same question and two consecutive days do not. Two preferences are
 * then applied over that shuffle, in order, and both fall back rather than
 * leaving a slot empty:
 *
 *  1. A written solution. The explanation is what a drill is *for* — it is
 *     the whole difference from a mock test — so a question that has one is a
 *     better drill question than an otherwise identical question that does
 *     not. A pool with none still fills the slot, and the client says plainly
 *     that no solution has been written.
 *
 *  2. The reader's language, which is the brief's "prefer questions with
 *     complete translations". A readable question in the wrong language still
 *     beats no question at all.
 *
 * Solution first, because a Hindi candidate handed an English-only question
 * can still read it with effort, whereas a question with no explanation
 * teaches nobody anything in any language.
 */
function bestOf(state: FillState, viable: PoolEntry[]): PoolEntry | undefined {
  const shuffled = state.rng.shuffle(viable);
  const wanted = state.language === "EN"
    ? shuffled
    : // Stable partition rather than a sort: the shuffle is the tie-break,
      // and sorting would throw it away.
      [...shuffled.filter((e) => e.languages.includes(state.language)),
       ...shuffled.filter((e) => !e.languages.includes(state.language))];
  return wanted.find((e) => e.hasSolution) ?? wanted[0];
}

function commit(state: FillState, pick: { entry: PoolEntry; conceptId: string; reason: DrillSelectionReason }): void {
  const { entry, conceptId, reason } = pick;
  state.used.add(entry.id);
  state.perSubject.set(entry.subject, (state.perSubject.get(entry.subject) ?? 0) + 1);
  state.perConcept.set(conceptId, (state.perConcept.get(conceptId) ?? 0) + 1);
  if (entry.passageId) state.perPassage.set(entry.passageId, (state.perPassage.get(entry.passageId) ?? 0) + 1);
  state.chosen.push({
    questionId: entry.id,
    conceptId,
    reason,
    difficulty: entry.difficulty,
  });
}

/**
 * What the drill says it is training.
 *
 * Ordered by how many questions each concept actually got, so the dashboard's
 * "Today's Focus" is the truth about the drill rather than a restatement of
 * the ranking. Capped at four: a list of nine topics is not a focus.
 */
/** Questions per section, largest first — what the drill is really made of. */
function spreadOf(
  questions: SelectedQuestion[],
  scored: ScoredConcept[],
): { subject: Subject; questions: number }[] {
  const subjectOf = new Map(scored.map((s) => [s.conceptId, s.subject]));
  const counts = new Map<Subject, number>();
  for (const q of questions) {
    const subject = subjectOf.get(q.conceptId);
    if (!subject) continue;
    counts.set(subject, (counts.get(subject) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([subject, n]) => ({ subject, questions: n }))
    .sort((a, b) => b.questions - a.questions || a.subject.localeCompare(b.subject));
}

/** The papers' verdict on each concept the drill actually chose, and no others. */
function priorsFor(
  questions: SelectedQuestion[],
  candidates: ConceptCandidate[],
): Record<string, { correct: number; total: number }> {
  const chosen = new Set(questions.map((q) => q.conceptId));
  const out: Record<string, { correct: number; total: number }> = {};
  for (const c of candidates) {
    if (!chosen.has(c.conceptId) || !c.prior || c.prior.total <= 0) continue;
    out[c.conceptId] = { correct: c.prior.correct, total: c.prior.total };
  }
  return out;
}

function buildFocus(questions: SelectedQuestion[], scored: ScoredConcept[]): DrillPlanConcept[] {
  const counts = new Map<string, { n: number; reason: DrillSelectionReason }>();
  for (const q of questions) {
    const seen = counts.get(q.conceptId);
    if (seen) seen.n++;
    // The first reason a concept was chosen for is the one reported. A
    // concept that supplied a weakness question and later a filler is a
    // weakness.
    else counts.set(q.conceptId, { n: 1, reason: q.reason });
  }

  const byId = new Map(scored.map((s) => [s.conceptId, s]));
  // Count first, then the engine's own ranking. Falling back to the concept
  // id sorted alphabetically, which is what this did, meant the fourth name
  // on the homepage was whichever single-question concept began with the
  // earliest letter — "Algebra", every time.
  return [...counts.entries()]
    .sort((a, b) =>
      b[1].n - a[1].n ||
      (byId.get(b[0])?.priority ?? 0) - (byId.get(a[0])?.priority ?? 0) ||
      a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([conceptId, { n, reason }]) => {
      const s = byId.get(conceptId);
      return {
        conceptId,
        label: s?.label ?? conceptId,
        subject: (s?.subject ?? "QUANT") as Subject,
        reason,
        questions: n,
        masteryScore: s?.mastery ? s.mastery.masteryScore : null,
      };
    });
}
