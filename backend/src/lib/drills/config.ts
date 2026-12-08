import { z } from "zod";
import prisma from "../prisma";
import { Prisma } from "../../generated/prisma/client";
import { examSections } from "../exams";
import type { Exam, QuestionType, Subject } from "../../generated/prisma/enums";
import type { ConceptGranularity } from "./concepts";

/**
 * Every number the drill engine weighs, as data.
 *
 * None of these is knowable in advance. How many questions a session should
 * hold, how hard to push a weak concept, how long before a learned one comes
 * back — all of it is a guess until real candidates have sat a few thousand
 * drills. So none of it is a literal in the selection code: the defaults
 * below are a starting point, `drill_configs` holds an admin's overrides per
 * examination, and the engine only ever reads a merged `DrillConfig`.
 *
 * An exam with no row behaves exactly like one with an untouched row, which
 * is why the migration deliberately leaves the table empty.
 */

/** The categories a drill's slots are divided between. */
export const DRILL_CATEGORIES = ["WEAKNESS", "REVISION", "EXPLORATION", "PROGRESSION"] as const;
export type DrillCategory = (typeof DRILL_CATEGORIES)[number];

/**
 * The answer formats a drill may use.
 *
 * MCQ only, as the brief requires: the four single-choice formats plus
 * multiple-select, which is still a question answered by choosing among
 * options. TITA is excluded — it has no options at all, so "highlight the
 * correct option" has nothing to highlight, and a drill is a learning loop
 * built around seeing which choice was right.
 *
 * Narrower than what the bank supports, deliberately. The bank keeps every
 * format for papers; drills take the subset they can teach with.
 */
export const DRILL_QUESTION_TYPES: QuestionType[] = ["STANDARD", "SYLLOGISM", "PASSAGE", "TABLE", "MSQ"];

export interface PriorityWeights {
  /** How far below mastery a concept is. */
  weakness: number;
  /** How overdue a revision is. */
  revision: number;
  /** Consecutive wrong answers, recency-decayed. */
  recentFailure: number;
  /** A concept on the rise, worth consolidating. */
  learningProgress: number;
  /** Something new, so nobody is trapped in their worst topic for ever. */
  exploration: number;
  /** Subtracted: how much of the recent few drills this concept already was. */
  recentExposure: number;
}

export interface MasteryParams {
  /** Mastery gain for a right answer, by the question's difficulty. */
  gain: Record<"EASY" | "MEDIUM" | "HARD", number>;
  /** Mastery lost for a wrong answer. Easy questions cost more to miss. */
  loss: Record<"EASY" | "MEDIUM" | "HARD", number>;
  /** A skip is not a wrong answer; it costs less and is counted apart. */
  skipPenalty: number;
  /** Nothing a single answer can do may exceed this, either way. */
  maxDeltaPerAttempt: number;
  /**
   * Mastery cannot pass `ceilingBase + ceilingPerAttempt * attempts`.
   *
   * This is what makes the score a judgement over several attempts rather
   * than a reading of the last one: five answers are needed before 100 is
   * even reachable, so one lucky guess cannot read as "Mastered".
   */
  ceilingBase: number;
  ceilingPerAttempt: number;
  /** Right, but over this multiple of the concept's own pace: gain is halved. */
  slowFactor: number;
  /** Right and under this multiple: a small bonus, and promotion is earned. */
  fastFactor: number;
  /** Seconds assumed per question before a concept has a pace of its own. */
  baselineSeconds: number;
  /** Consecutive right answers that promote difficulty a step. */
  promoteAfter: number;
  /** Consecutive wrong answers that demote it a step. */
  demoteAfter: number;
}

export interface DrillConfigValues {
  enabled: boolean;
  questionCount: number;
  distribution: Record<DrillCategory, number>;
  weights: PriorityWeights;
  /** Days before a concept returns, by how many times it has been reinforced. */
  revisionIntervals: number[];
  /** Days a question is withheld after this candidate answered it correctly. */
  cooldownDays: number;
  /**
   * Days a question is withheld after they got it wrong, skipped it, or never
   * reached it.
   *
   * Much shorter than the full cooldown, and deliberately so. The cooldown
   * exists to stop a drill feeling repetitive and to stop a candidate
   * memorising a rotation; neither applies to a question they could not do.
   * Coming back to a question you got wrong is the single most useful thing a
   * practice session can do, and without this the engine cannot reinforce a
   * weak topic at all: a topic with fourteen foundational questions and a
   * fortnight's cooldown can only ever offer one a day, however badly the
   * candidate needs six.
   */
  wrongCooldownDays: number;
  conceptGranularity: ConceptGranularity;
  /** Sections drills draw from. Empty means every section of the exam. */
  subjects: Subject[];
  /** Mastery at or below which a concept counts as weak. */
  weakThreshold: number;
  /** Mastery at or above which a concept is worth revising and pushing. */
  strongThreshold: number;
  /** Completed drills before personalisation is at full strength. */
  rampDrills: number;
  /** Attempted concepts below which a drill is still diagnostic. */
  diagnosticConcepts: number;
  /** Drills looked back over when charging the exposure penalty. */
  exposureWindow: number;
  /** Seconds per question, for the estimated completion time on the card. */
  secondsPerQuestion: number;
  mastery: MasteryParams;
}

/**
 * The starting point.
 *
 * The distribution is the brief's: six questions on what the candidate is
 * weak at, three revision, three new, three harder. It is expressed as slot
 * counts rather than percentages because that is how it reads on the
 * dashboard, and it is rescaled proportionally if an admin changes the
 * question count without changing the split.
 */
export const DEFAULT_DRILL_CONFIG: DrillConfigValues = {
  enabled: true,
  questionCount: 15,
  distribution: { WEAKNESS: 6, REVISION: 3, EXPLORATION: 3, PROGRESSION: 3 },
  weights: {
    weakness: 1.0,
    revision: 0.9,
    recentFailure: 0.8,
    learningProgress: 0.4,
    exploration: 0.5,
    recentExposure: 0.7,
  },
  // 1, 3, 7, 14, then 30 for ever after. Doubling-ish, as the brief sets out.
  revisionIntervals: [1, 3, 7, 14, 30],
  cooldownDays: 14,
  wrongCooldownDays: 3,
  conceptGranularity: "TOPIC",
  subjects: [],
  weakThreshold: 60,
  strongThreshold: 65,
  rampDrills: 7,
  diagnosticConcepts: 5,
  exposureWindow: 5,
  secondsPerQuestion: 48,
  mastery: {
    gain: { EASY: 4, MEDIUM: 6, HARD: 9 },
    // Getting an easy question wrong says more about a gap than missing a
    // hard one, so it costs more.
    loss: { EASY: 7, MEDIUM: 5, HARD: 3 },
    skipPenalty: 2,
    maxDeltaPerAttempt: 10,
    ceilingBase: 25,
    ceilingPerAttempt: 15,
    slowFactor: 1.8,
    fastFactor: 0.6,
    baselineSeconds: 60,
    promoteAfter: 3,
    demoteAfter: 2,
  },
};

const difficultyMap = z.object({
  EASY: z.number().min(0).max(50),
  MEDIUM: z.number().min(0).max(50),
  HARD: z.number().min(0).max(50),
});

/**
 * What an admin may send.
 *
 * Every field optional and bounded. A weight of 10,000 or a question count of
 * 900 is not a configuration, it is an outage, and the one place to stop it
 * is before it is stored.
 */
export const drillConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  questionCount: z.number().int().min(5).max(50).optional(),
  distribution: z
    .object({
      WEAKNESS: z.number().int().min(0).max(50),
      REVISION: z.number().int().min(0).max(50),
      EXPLORATION: z.number().int().min(0).max(50),
      PROGRESSION: z.number().int().min(0).max(50),
    })
    .optional(),
  weights: z
    .object({
      weakness: z.number().min(0).max(5),
      revision: z.number().min(0).max(5),
      recentFailure: z.number().min(0).max(5),
      learningProgress: z.number().min(0).max(5),
      exploration: z.number().min(0).max(5),
      recentExposure: z.number().min(0).max(5),
    })
    .optional(),
  revisionIntervals: z.array(z.number().int().min(1).max(365)).min(1).max(10).optional(),
  cooldownDays: z.number().int().min(0).max(365).optional(),
  wrongCooldownDays: z.number().int().min(0).max(365).optional(),
  conceptGranularity: z.enum(["TOPIC", "SUBTOPIC"]).optional(),
  subjects: z.array(z.enum(["QUANT", "REASONING", "ENGLISH", "GK", "VARC", "DILR", "QA"])).max(10).optional(),
  weakThreshold: z.number().int().min(1).max(99).optional(),
  strongThreshold: z.number().int().min(1).max(99).optional(),
  rampDrills: z.number().int().min(1).max(60).optional(),
  diagnosticConcepts: z.number().int().min(0).max(60).optional(),
  exposureWindow: z.number().int().min(0).max(30).optional(),
  secondsPerQuestion: z.number().int().min(10).max(600).optional(),
  mastery: z
    .object({
      gain: difficultyMap,
      loss: difficultyMap,
      skipPenalty: z.number().min(0).max(50),
      maxDeltaPerAttempt: z.number().min(1).max(50),
      ceilingBase: z.number().min(0).max(100),
      ceilingPerAttempt: z.number().min(1).max(100),
      slowFactor: z.number().min(1).max(10),
      fastFactor: z.number().min(0.1).max(1),
      baselineSeconds: z.number().min(5).max(600),
      promoteAfter: z.number().int().min(1).max(20),
      demoteAfter: z.number().int().min(1).max(20),
    })
    .partial()
    .optional(),
});

export type DrillConfigPatch = z.infer<typeof drillConfigPatchSchema>;

/** A stored row, which may predate a field, merged over the defaults. */
function merge(stored: Partial<DrillConfigValues> | null | undefined): DrillConfigValues {
  const d = DEFAULT_DRILL_CONFIG;
  if (!stored) return { ...d, mastery: { ...d.mastery }, distribution: { ...d.distribution }, weights: { ...d.weights } };
  return {
    ...d,
    ...stripUndefined(stored),
    distribution: { ...d.distribution, ...stripUndefined(stored.distribution ?? {}) },
    weights: { ...d.weights, ...stripUndefined(stored.weights ?? {}) },
    mastery: {
      ...d.mastery,
      ...stripUndefined(stored.mastery ?? {}),
      gain: { ...d.mastery.gain, ...stripUndefined(stored.mastery?.gain ?? {}) },
      loss: { ...d.mastery.loss, ...stripUndefined(stored.mastery?.loss ?? {}) },
    },
  };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

/**
 * The configuration in force for one examination.
 *
 * Reads at most one row and never writes: a row is created only when an admin
 * saves one. `subjects` is resolved here so that callers never have to
 * remember that empty means "all of them", and an impossible setting — a
 * section that is not part of this exam — is dropped rather than quietly
 * emptying the pool.
 */
export async function drillConfig(exam: Exam): Promise<DrillConfigValues> {
  const row = await prisma.drillConfig.findUnique({ where: { exam } });
  const cfg = merge(
    row
      ? ({
          enabled: row.enabled,
          questionCount: row.questionCount,
          distribution: row.distribution as Record<DrillCategory, number>,
          // The row's JSON columns hold whatever shape was last saved, which
          // for an older row may be missing keys added since; `merge` fills
          // them from the defaults rather than handing the engine undefined.
          weights: weightsOf(row.weights),
          revisionIntervals: row.revisionIntervals.length ? row.revisionIntervals : undefined,
          cooldownDays: row.cooldownDays,
          conceptGranularity: row.conceptGranularity as ConceptGranularity,
          subjects: row.subjects,
          ...(extra(row.weights) ?? {}),
        } as Partial<DrillConfigValues>)
      : null,
  );

  const legal = examSections(exam);
  const chosen = cfg.subjects.filter((s) => legal.includes(s));
  return { ...cfg, subjects: chosen.length ? chosen : legal };
}

/**
 * The thresholds and the mastery parameters ride along in the `weights`
 * column under a reserved key.
 *
 * Not elegant, and deliberate: they are tuning constants of exactly the same
 * kind as the weights, and giving each its own column would mean a migration
 * every time the engine grows a knob. The reserved key is read back here and
 * nowhere else.
 */
const EXTRA_KEY = "_params";

function extra(weights: unknown): Partial<DrillConfigValues> | null {
  const bag = (weights as Record<string, unknown> | null)?.[EXTRA_KEY];
  return bag && typeof bag === "object" ? (bag as Partial<DrillConfigValues>) : null;
}

/** The weights themselves, with the reserved bag left behind. */
function weightsOf(weights: unknown): Partial<PriorityWeights> {
  const { [EXTRA_KEY]: _params, ...rest } = (weights ?? {}) as Record<string, unknown>;
  void _params;
  return rest as Partial<PriorityWeights>;
}

/** Splits a patch into the row's own columns and the reserved bag. */
export function toStoredConfig(current: DrillConfigValues, patch: DrillConfigPatch) {
  const next = merge({ ...current, ...stripUndefined(patch as Partial<DrillConfigValues>) } as Partial<DrillConfigValues>);
  const params: Partial<DrillConfigValues> = {
    wrongCooldownDays: next.wrongCooldownDays,
    weakThreshold: next.weakThreshold,
    strongThreshold: next.strongThreshold,
    rampDrills: next.rampDrills,
    diagnosticConcepts: next.diagnosticConcepts,
    exposureWindow: next.exposureWindow,
    secondsPerQuestion: next.secondsPerQuestion,
    mastery: next.mastery,
  };
  return {
    values: next,
    row: {
      questionCount: next.questionCount,
      // Cast because Prisma's InputJsonValue wants an index signature these
      // interfaces deliberately do not have. The shapes are plain data — they
      // are read back through `merge`, which fills anything missing — so the
      // JSON column is the right home for them and the cast is the price.
      distribution: next.distribution as unknown as Prisma.InputJsonValue,
      weights: { ...next.weights, [EXTRA_KEY]: params } as unknown as Prisma.InputJsonValue,
      revisionIntervals: next.revisionIntervals,
      cooldownDays: next.cooldownDays,
      conceptGranularity: next.conceptGranularity,
      subjects: next.subjects,
      enabled: next.enabled,
    },
  };
}


/**
 * Slot counts for one drill, scaled to the question count.
 *
 * The distribution is written as counts, so an admin who raises the question
 * count from 15 to 20 without touching the split would otherwise get a
 * 15-question drill. Scaled proportionally, with the remainder going to the
 * largest categories so the total always matches exactly.
 */
export function allocateSlots(
  distribution: Record<DrillCategory, number>,
  questionCount: number,
): Record<DrillCategory, number> {
  const total = DRILL_CATEGORIES.reduce((n, c) => n + Math.max(0, distribution[c] ?? 0), 0);
  const out = { WEAKNESS: 0, REVISION: 0, EXPLORATION: 0, PROGRESSION: 0 } as Record<DrillCategory, number>;
  if (questionCount <= 0) return out;
  if (total <= 0) {
    // A split of all zeroes would mean a drill of nothing. Spread evenly
    // rather than refusing: the candidate still gets their session.
    DRILL_CATEGORIES.forEach((c, i) => {
      out[c] = Math.floor(questionCount / DRILL_CATEGORIES.length) + (i < questionCount % DRILL_CATEGORIES.length ? 1 : 0);
    });
    return out;
  }

  const exact = DRILL_CATEGORIES.map((c) => ({
    c,
    want: (Math.max(0, distribution[c] ?? 0) / total) * questionCount,
  }));
  let assigned = 0;
  for (const e of exact) {
    out[e.c] = Math.floor(e.want);
    assigned += out[e.c];
  }
  // Largest fractional part first, then the brief's own order, so the result
  // does not depend on object key iteration.
  const order = [...exact].sort((a, b) => b.want - Math.floor(b.want) - (a.want - Math.floor(a.want)));
  for (let i = 0; assigned < questionCount; i++, assigned++) out[order[i % order.length].c]++;
  return out;
}
