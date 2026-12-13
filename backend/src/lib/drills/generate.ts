import prisma from "../prisma";
import redis from "../redis";
import { Prisma } from "../../generated/prisma/client";
import type { Exam, Language } from "../../generated/prisma/enums";
import { drillConfig, type DrillConfigValues } from "./config";
import { addDays, daysBetween, istDay } from "./day";
import type { MasteryState } from "./mastery";
import { loadPool } from "./pool";
import { readSnapshots } from "./snapshot";
import { ALGORITHM_VERSION, selectDrillQuestions, type DrillPlan } from "./select";
import { priorEvidenceFor } from "./priorEvidence";
import { hashSeed, makeRng } from "./random";

/**
 * Building today's drill, once.
 *
 * ── Lazily, and exactly once ───────────────────────────────────────────
 *
 * Nothing is generated at midnight. A platform with a hundred thousand
 * accounts would spend the small hours building drills for the ninety
 * thousand who are not going to open the app, which is the cost the brief
 * asks to avoid. Instead the first request that needs a drill builds it, and
 * every request after that reads it.
 *
 * "Exactly once" is guaranteed twice over, deliberately:
 *
 *   - A short Redis lock, so two tabs opening together do not both do the
 *     work. This is for tidiness, not correctness.
 *   - The unique index on (user, exam, drill_date), which is the correctness.
 *     Whoever loses the race catches the constraint violation and reads the
 *     winner's drill. There is no path by which a candidate can hold two
 *     drills for one day, so there is no path by which regenerating can
 *     farm mastery or a streak.
 *
 * ── Honest about what it cannot do ─────────────────────────────────────
 *
 * If the eligible pool cannot fill the configured question count, the drill
 * is short and says so in its plan rather than being refused. A platform
 * where no contest has ended and no mock is published has no drillable
 * questions at all, and the honest answer there is a drill of zero questions
 * with a reason attached — which is what the dashboard renders.
 */

const LOCK_MS = 10_000;

export interface EnsureDrillOptions {
  userId: string;
  exam: Exam;
  language: Language;
  /** Overridable for tests; defaults to today in IST. */
  day?: string;
  now?: Date;
}

export interface DrillRow {
  id: string;
  userId: string;
  exam: Exam;
  drillDate: string;
  status: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED" | "EXPIRED";
  language: Language;
  totalQuestions: number;
  algorithmVersion: number;
  plan: Prisma.JsonValue;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}

/**
 * The candidate's drill for a day, generating it if there is not one.
 *
 * Returns the row and whether this call is what created it, which the route
 * uses for nothing but a log line — the response is identical either way, and
 * has to be: a client cannot tell whether it won the race and must not need
 * to.
 */
export async function ensureDrill(opts: EnsureDrillOptions): Promise<{ drill: DrillRow; created: boolean }> {
  const now = opts.now ?? new Date();
  const day = opts.day ?? istDay(now);

  const existing = await findDrill(opts.userId, opts.exam, day);
  if (existing) return { drill: existing, created: false };

  const lockKey = `drill:lock:${opts.userId}:${opts.exam}:${day}`;
  let holdsLock = false;
  try {
    holdsLock = (await redis.set(lockKey, "1", "PX", LOCK_MS, "NX")) === "OK";
  } catch {
    // Redis down. The unique index is the real guarantee, so carry on
    // without the lock rather than refusing to generate a drill.
    holdsLock = true;
  }

  if (!holdsLock) {
    // Somebody else is building it. Wait briefly rather than building a
    // second copy that the index would reject anyway.
    for (let i = 0; i < 12; i++) {
      await sleep(120);
      const row = await findDrill(opts.userId, opts.exam, day);
      if (row) return { drill: row, created: false };
    }
    // The holder died or is slower than we are prepared to wait. Fall
    // through and try; the index still protects us.
  }

  try {
    const drill = await generateDrill({ ...opts, day, now });
    return { drill, created: true };
  } catch (err) {
    // Lost the race on the unique index: the other request's drill is the
    // official one, and it is the one to return.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const row = await findDrill(opts.userId, opts.exam, day);
      if (row) return { drill: row, created: false };
    }
    throw err;
  } finally {
    if (holdsLock) await redis.del(lockKey).catch(() => {});
  }
}

export async function findDrill(userId: string, exam: Exam, day: string): Promise<DrillRow | null> {
  return prisma.dailyDrill.findUnique({
    where: { userId_exam_drillDate: { userId, exam, drillDate: day } },
    select: DRILL_SELECT,
  });
}

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

/**
 * Everything the selector needs about this candidate, in four queries.
 *
 * Batched rather than asked per concept: the brief's "avoid N+1 database
 * queries" is the difference between a drill costing four round trips and
 * costing four per syllabus topic.
 */
async function readLearner(userId: string, exam: Exam, cfg: DrillConfigValues, day: string) {
  const cooldownFrom = addDays(day, -Math.max(cfg.cooldownDays, cfg.wrongCooldownDays));

  const [masteryRows, recentDrills, completedCount] = await Promise.all([
    prisma.userConceptMastery.findMany({ where: { userId, exam } }),
    // Both jobs in one read: which questions are inside the cooldown window,
    // and which concepts have been on the recent few drills. The verdict comes
    // too, because a question answered correctly rests for longer than one
    // the candidate got wrong.
    prisma.dailyDrill.findMany({
      where: { userId, exam, drillDate: { gte: cooldownFrom } },
      select: {
        drillDate: true,
        questions: {
          select: { questionId: true, conceptId: true, attempt: { select: { result: true } } },
        },
      },
      orderBy: { drillDate: "desc" },
    }),
    prisma.dailyDrill.count({ where: { userId, exam, status: "COMPLETED" } }),
  ]);

  const mastery = new Map<string, MasteryState>();
  for (const r of masteryRows) {
    mastery.set(r.conceptId, {
      masteryScore: r.masteryScore,
      currentDifficulty: r.currentDifficulty,
      totalAttempts: r.totalAttempts,
      correctAttempts: r.correctAttempts,
      incorrectAttempts: r.incorrectAttempts,
      skippedAttempts: r.skippedAttempts,
      consecutiveCorrect: r.consecutiveCorrect,
      consecutiveIncorrect: r.consecutiveIncorrect,
      avgTimeSeconds: r.avgTimeSeconds,
      lastAttemptedAt: r.lastAttemptedAt,
      lastCorrectAt: r.lastCorrectAt,
      nextRevisionAt: r.nextRevisionAt,
      revisionStage: r.revisionStage,
    });
  }

  // The cooldown: what this candidate has met too recently to meet again.
  //
  // Two windows, not one. A question answered correctly rests the full
  // period — there is nothing left to learn from it soon. One they got wrong,
  // skipped, or never reached comes back in days, because revisiting a
  // question you could not do is the most useful thing a practice session
  // does, and a single window makes reinforcing a thin topic impossible: a
  // topic with a dozen foundational questions could offer only one a day
  // however badly the candidate needed six.
  const cooldown = new Set<string>();
  for (const d of recentDrills) {
    const age = daysBetween(d.drillDate, day);
    for (const q of d.questions) {
      if (!q.questionId) continue;
      const window = q.attempt?.result === "CORRECT" ? cfg.cooldownDays : cfg.wrongCooldownDays;
      if (age < window) cooldown.add(q.questionId);
    }
  }

  // Exposure: of the last few drills, how many did this concept appear in.
  // A fraction, so the penalty is comparable to every other normalised term.
  const window = recentDrills.slice(0, Math.max(cfg.exposureWindow, 1));
  const exposure = new Map<string, number>();
  if (window.length) {
    const hits = new Map<string, number>();
    for (const d of window) {
      for (const c of new Set(d.questions.map((q) => q.conceptId))) {
        hits.set(c, (hits.get(c) ?? 0) + 1);
      }
    }
    for (const [conceptId, n] of hits) exposure.set(conceptId, n / window.length);
  }

  return { mastery, cooldown, exposure, completedDrills: completedCount };
}

async function generateDrill(opts: Required<Pick<EnsureDrillOptions, "userId" | "exam" | "language" | "day">> & { now: Date }): Promise<DrillRow> {
  const { userId, exam, language, day, now } = opts;

  const cfg = await drillConfig(exam);
  const [pool, learner, prior] = await Promise.all([
    loadPool(exam, cfg.subjects, cfg.conceptGranularity),
    readLearner(userId, exam, cfg, day),
    // What the candidate's mocks and contests already showed. The ranking
    // treats it as a prior that drill evidence overrides; see
    // priorEvidence.ts for why it is not folded into mastery.
    priorEvidenceFor(userId, exam, cfg.conceptGranularity),
  ]);

  // Seeded from the candidate, the exam and the day — so the drill is varied
  // between people and between mornings, and reproducible for a test.
  const rng = makeRng(hashSeed(userId, exam, day));

  const { questions, plan } = selectDrillQuestions({
    pool,
    cfg,
    now,
    rng,
    language,
    mastery: learner.mastery,
    cooldown: learner.cooldown,
    exposure: learner.exposure,
    completedDrills: learner.completedDrills,
    prior,
  });

  // The snapshots: one query for every question chosen, then frozen onto the
  // drill rows. See snapshot.ts for why a drill does not read the live
  // question again after this moment.
  const snapshots = await readSnapshots(questions.map((q) => q.questionId));

  const rows = questions
    .map((q, i) => {
      const snapshot = snapshots.get(q.questionId);
      // A question that vanished between the pool read and this query. Rare,
      // and dropped rather than stored half-formed.
      if (!snapshot) return null;
      return {
        questionId: q.questionId,
        position: i + 1,
        selectionReason: q.reason,
        conceptId: q.conceptId,
        difficultyAtAssignment: q.difficulty,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    // Re-numbered after any drop, so positions are 1..n with no hole.
    .map((r, i) => ({ ...r, position: i + 1 }));

  const finalPlan: DrillPlan = { ...plan, short: rows.length < cfg.questionCount };

  const created = await prisma.dailyDrill.create({
    data: {
      userId,
      exam,
      drillDate: day,
      language,
      totalQuestions: rows.length,
      algorithmVersion: ALGORITHM_VERSION,
      plan: finalPlan as unknown as Prisma.InputJsonValue,
      questions: { create: rows },
    },
    select: DRILL_SELECT,
  });

  return created;
}

export const DRILL_SELECT = {
  id: true,
  userId: true,
  exam: true,
  drillDate: true,
  status: true,
  language: true,
  totalQuestions: true,
  algorithmVersion: true,
  plan: true,
  startedAt: true,
  completedAt: true,
  createdAt: true,
} as const;
