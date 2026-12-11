import { Router, Response } from "express";
import { z } from "zod";
import prisma from "../lib/prisma";
import { authenticate, requireAdmin, AuthRequest } from "../middleware/auth";
import { EXAM_KEYS, examSections, examSpec, parseExam } from "../lib/exams";
import type { Difficulty, Exam, Subject } from "../generated/prisma/enums";
import {
  DEFAULT_DRILL_CONFIG,
  DRILL_CATEGORIES,
  DRILL_QUESTION_TYPES,
  drillConfig,
  drillConfigPatchSchema,
  toStoredConfig,
} from "../lib/drills/config";
import { conceptOf, isValidConceptId } from "../lib/drills/concepts";
import { addDays, istDay } from "../lib/drills/day";
import { bustDrillPool, eligibleWhere, readPool } from "../lib/drills/pool";
import { LANGUAGES } from "../lib/i18n";
import { calibrateDifficulty, seedHeuristicDifficulty } from "../lib/drills/calibrateDifficulty";
import { DEFAULT_CALIBRATION } from "../lib/difficulty";

/**
 * The drill engine's controls.
 *
 * Mounted under /admin/drills, beside the rest of the panel's routes and
 * behind the same `requireAdmin`. Three jobs:
 *
 *   - the learning parameters, as a form rather than a code change;
 *   - coverage, so an admin can see which topics have too few questions to
 *     drill before candidates discover it for them;
 *   - engagement, so the feature can be judged on whether it is used.
 *
 * Questions themselves are managed where they already are. There is no
 * separate drill question bank and there must not be one: a drill draws from
 * the same questions as the papers, and the only drill-specific thing about a
 * question is the `drillEnabled` switch, which lives on the question form.
 */

const router = Router();
router.use(authenticate, requireAdmin);

// ── GET /admin/drills/config ─────────────────────────────────────────────
//
// Every exam's configuration in one response, with the defaults alongside, so
// the panel can show what a value would revert to and mark the ones that have
// been changed.
router.get("/config", async (_req: AuthRequest, res: Response) => {
  const rows = await prisma.drillConfig.findMany({ select: { exam: true, updatedAt: true } });
  const customised = new Map(rows.map((r) => [r.exam, r.updatedAt]));

  const exams = await Promise.all(
    EXAM_KEYS.map(async (exam) => ({
      exam,
      label: examSpec(exam).label,
      sections: examSpec(exam).sections,
      config: await drillConfig(exam),
      customisedAt: customised.get(exam) ?? null,
    })),
  );

  res.json({
    exams,
    defaults: DEFAULT_DRILL_CONFIG,
    categories: DRILL_CATEGORIES,
    questionTypes: DRILL_QUESTION_TYPES,
  });
});

// ── PUT /admin/drills/config/:exam ───────────────────────────────────────
//
// A partial update: only what was sent is changed, and everything else keeps
// the value it had — or the default, if this exam has never been configured.
router.put("/config/:exam", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.params.exam);
  const parsed = drillConfigPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues });
    return;
  }

  // Only the fields the client actually sent. `zod.partial()` leaves defaults
  // in place, so a body naming one weight would otherwise reset the rest —
  // the same trap `onlySent` exists for on the question form.
  const sent = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch = Object.fromEntries(
    Object.entries(parsed.data).filter(([k]) => Object.prototype.hasOwnProperty.call(sent, k)),
  );

  const current = await drillConfig(exam);
  const { values, row } = toStoredConfig(current, patch);

  // A section that is not part of this exam would silently empty the pool.
  const legal = examSections(exam);
  const illegal = (row.subjects ?? []).filter((s) => !legal.includes(s));
  if (illegal.length) {
    res.status(400).json({
      error: `${illegal.join(", ")} ${illegal.length === 1 ? "is not a section" : "are not sections"} of ${examSpec(exam).label}.`,
    });
    return;
  }
  if (values.weakThreshold >= values.strongThreshold) {
    res.status(400).json({
      error: "The weak threshold has to sit below the strong one, or every concept is both at once.",
    });
    return;
  }

  const saved = await prisma.drillConfig.upsert({
    where: { exam },
    create: { exam, ...row },
    update: row,
  });

  // The granularity and the section list both change what the cached pool
  // contains, so it goes.
  await bustDrillPool();

  res.json({ exam, config: await drillConfig(exam), updatedAt: saved.updatedAt });
});

// ── POST /admin/drills/config/:exam/reset ────────────────────────────────
//
// Back to the defaults by deleting the row, not by writing the defaults into
// it: an exam with no row is the definition of "unconfigured", so this leaves
// no stale copy of today's defaults to diverge from tomorrow's.
router.post("/config/:exam/reset", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.params.exam);
  await prisma.drillConfig.deleteMany({ where: { exam } });
  await bustDrillPool();
  res.json({ exam, config: await drillConfig(exam), updatedAt: null });
});

// ── GET /admin/drills/coverage ───────────────────────────────────────────
//
// Which concepts can actually be drilled, and which cannot.
//
// The question an admin needs answered before a candidate finds out the hard
// way: a topic with two eligible questions will serve the same two for weeks,
// and a topic with none silently never appears. Read uncached, because the
// point of opening this page is to see the effect of what was just published.
router.get("/coverage", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);
  const cfg = await drillConfig(exam);

  const [entries, totalInBank, excluded] = await Promise.all([
    readPool(exam, cfg.subjects, cfg.conceptGranularity),
    prisma.question.count({ where: { exam } }),
    prisma.question.count({ where: { exam, drillEnabled: false } }),
  ]);

  // Everything the bank holds for this exam, so "eligible" can be compared
  // against "exists" and the gap explained rather than just reported.
  const byTypeRows = await prisma.question.groupBy({
    by: ["questionType"],
    where: { exam },
    _count: { _all: true },
  });
  const nonMcq = byTypeRows
    .filter((r) => !DRILL_QUESTION_TYPES.includes(r.questionType))
    .reduce((n, r) => n + r._count._all, 0);

  interface Bucket {
    conceptId: string;
    label: string;
    subject: Subject;
    topic: string | null;
    total: number;
    difficulties: Record<Difficulty, number>;
  }
  const buckets = new Map<string, Bucket>();

  for (const e of entries) {
    const concept = conceptOf(
      { subject: e.subject, topic: e.topic, subtopicSlugs: e.subtopics },
      cfg.conceptGranularity,
    );
    let b = buckets.get(concept.id);
    if (!b) {
      b = {
        conceptId: concept.id,
        label: concept.label,
        subject: concept.subject,
        topic: concept.topic,
        total: 0,
        difficulties: { EASY: 0, MEDIUM: 0, HARD: 0 },
      };
      buckets.set(concept.id, b);
    }
    b.total++;
    b.difficulties[e.difficulty]++;
  }

  /**
   * How thin a concept is.
   *
   * A drill asks a concept at the candidate's own level and withholds
   * anything they have seen in the last fortnight, so a concept needs several
   * questions *per difficulty* to keep working — not several in total. Three
   * per band is the point at which the cooldown stops biting.
   */
  const concepts = [...buckets.values()]
    .map((b) => {
      const bands = (["EASY", "MEDIUM", "HARD"] as Difficulty[]).filter((d) => b.difficulties[d] > 0);
      return {
        ...b,
        bandsCovered: bands.length,
        health: b.total >= 9 && bands.length === 3 ? "GOOD" : b.total >= 4 ? "THIN" : "CRITICAL",
      };
    })
    .sort((a, b) => a.total - b.total || a.label.localeCompare(b.label));

  const bySubject = examSections(exam).map((subject) => {
    const mine = concepts.filter((c) => c.subject === subject);
    return {
      subject,
      enabled: cfg.subjects.includes(subject),
      concepts: mine.length,
      questions: mine.reduce((n, c) => n + c.total, 0),
      critical: mine.filter((c) => c.health === "CRITICAL").length,
    };
  });

  res.json({
    exam,
    conceptGranularity: cfg.conceptGranularity,
    eligible: entries.length,
    totalInBank,
    /**
     * Why a question in the bank is not drillable. The first is almost always
     * the whole of it on a young platform: a drill reveals its answer key, so
     * a question is only eligible once a paper it was written for has
     * finished — the same archive rule the practice problemset runs on.
     */
    excludedCounts: {
      unreleased: Math.max(0, totalInBank - entries.length - excluded - nonMcq),
      adminDisabled: excluded,
      nonMcq,
    },
    bySubject,
    concepts,
  });
});

// ── GET /admin/drills/metrics ────────────────────────────────────────────
//
// Is the feature being used, and is it working.
//
// Scoped to a window rather than all time, so the numbers answer "this week"
// instead of drifting towards a lifetime average that never moves.
router.get("/metrics", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 180);
  const since = addDays(istDay(), -(days - 1));

  const [drills, learners, streaks, masteryAgg] = await Promise.all([
    prisma.dailyDrill.groupBy({
      by: ["status"],
      where: { exam, drillDate: { gte: since } },
      _count: { _all: true },
    }),
    prisma.dailyDrill.findMany({
      where: { exam, drillDate: { gte: since } },
      select: { userId: true, drillDate: true, status: true },
    }),
    prisma.userDrillStats.aggregate({
      where: { exam },
      _avg: { currentStreak: true },
      _max: { longestStreak: true },
      _sum: { totalQuestionsAttempted: true, totalCorrect: true, totalDrillsCompleted: true },
      _count: { _all: true },
    }),
    prisma.userConceptMastery.aggregate({
      where: { exam },
      _avg: { masteryScore: true },
      _count: { _all: true },
    }),
  ]);

  const generated = drills.reduce((n, d) => n + d._count._all, 0);
  const completed = drills.find((d) => d.status === "COMPLETED")?._count._all ?? 0;
  const started = drills.find((d) => d.status === "IN_PROGRESS")?._count._all ?? 0;
  const untouched = drills.find((d) => d.status === "NOT_STARTED")?._count._all ?? 0;
  const expired = drills.find((d) => d.status === "EXPIRED")?._count._all ?? 0;

  // Drills a day, so the chart shows take-up rather than one total.
  const perDay = new Map<string, { generated: number; completed: number }>();
  for (const d of learners) {
    const row = perDay.get(d.drillDate) ?? { generated: 0, completed: 0 };
    row.generated++;
    if (d.status === "COMPLETED") row.completed++;
    perDay.set(d.drillDate, row);
  }

  const totalQuestions = streaks._sum.totalQuestionsAttempted ?? 0;
  const totalCorrect = streaks._sum.totalCorrect ?? 0;

  res.json({
    exam,
    windowDays: days,
    since,
    generated,
    completed,
    started,
    untouched,
    expired,
    completionRate: generated ? Math.round((completed / generated) * 100) : null,
    activeLearners: new Set(learners.map((l) => l.userId)).size,
    enrolledLearners: streaks._count._all,
    averageStreak: Math.round((streaks._avg.currentStreak ?? 0) * 10) / 10,
    longestStreak: streaks._max.longestStreak ?? 0,
    lifetimeDrillsCompleted: streaks._sum.totalDrillsCompleted ?? 0,
    lifetimeQuestions: totalQuestions,
    lifetimeAccuracy: totalQuestions ? Math.round((totalCorrect / totalQuestions) * 100) : null,
    conceptRows: masteryAgg._count._all,
    averageMastery: Math.round(masteryAgg._avg.masteryScore ?? 0),
    perDay: [...perDay.entries()].sort().map(([date, v]) => ({ date, ...v })),
  });
});

// ── PATCH /admin/drills/questions ────────────────────────────────────────
//
// Enable or disable a set of questions for drills, in one call.
//
// A bulk switch because that is how the need arises — "keep this whole topic
// out of drills until the solutions are written" — and doing it one question
// at a time through the question form is a hundred requests and a hundred
// chances to stop halfway.
const toggleSchema = z.object({
  questionIds: z.array(z.string().uuid()).min(1).max(500),
  drillEnabled: z.boolean(),
});

router.patch("/questions", async (req: AuthRequest, res: Response) => {
  const parsed = toggleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues });
    return;
  }
  const result = await prisma.question.updateMany({
    where: { id: { in: parsed.data.questionIds } },
    data: { drillEnabled: parsed.data.drillEnabled },
  });
  await bustDrillPool();
  res.json({ updated: result.count, drillEnabled: parsed.data.drillEnabled });
});

// ── Concept tips ─────────────────────────────────────────────────────────
//
// A short note shown beside the solution once a candidate has answered — the
// "concept-specific learning tip" the design asks for. There is no generator
// behind it and there must not be: a tip inferred from a concept's name is
// the fabricated personalisation the whole feature avoids. A concept with no
// row simply shows no tip, which is why this list starts empty and is
// expected to stay sparse.

// GET /admin/drills/tips?exam=  — every authored tip, with the concepts that
// could carry one, so an admin can see the gaps rather than guess at ids.
router.get("/tips", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);
  const cfg = await drillConfig(exam);

  const [tips, entries] = await Promise.all([
    prisma.drillConceptTip.findMany({
      where: { exam },
      orderBy: [{ conceptId: "asc" }, { language: "asc" }],
    }),
    readPool(exam, cfg.subjects, cfg.conceptGranularity),
  ]);

  // The concepts that exist to be written about, with how many questions
  // sit behind each — a tip on a concept with two questions matters less
  // than one on a concept with fifty.
  const concepts = new Map<string, { conceptId: string; label: string; subject: string; questions: number }>();
  for (const e of entries) {
    const c = conceptOf(
      { subject: e.subject, topic: e.topic, subtopicSlugs: e.subtopics },
      cfg.conceptGranularity,
    );
    const seen = concepts.get(c.id);
    if (seen) seen.questions++;
    else concepts.set(c.id, { conceptId: c.id, label: c.label, subject: c.subject, questions: 1 });
  }

  res.json({
    exam,
    languages: LANGUAGES,
    tips,
    concepts: [...concepts.values()].sort(
      (a, b) => a.subject.localeCompare(b.subject) || a.label.localeCompare(b.label),
    ),
  });
});

const tipSchema = z.object({
  conceptId: z.string().min(1).max(200),
  language: z.enum(["EN", "HI"]).default("EN"),
  // Short on purpose. This sits in a strip under the solution; a paragraph
  // there competes with the explanation it is meant to complement.
  tip: z.string().trim().max(400),
});

// PUT /admin/drills/tips/:exam — writes one, or clears it when sent blank.
router.put("/tips/:exam", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.params.exam);
  const parsed = tipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues });
    return;
  }
  const { conceptId, language, tip } = parsed.data;

  if (!isValidConceptId(conceptId)) {
    res.status(400).json({ error: "That is not a concept id." });
    return;
  }

  // An empty tip means "remove it", so clearing the field in the form is the
  // delete. A row holding an empty string would render as a blank strip.
  if (!tip) {
    await prisma.drillConceptTip.deleteMany({ where: { exam, conceptId, language } });
    res.json({ ok: true, removed: true });
    return;
  }

  const row = await prisma.drillConceptTip.upsert({
    where: { exam_conceptId_language: { exam, conceptId, language } },
    create: { exam, conceptId, language, tip },
    update: { tip },
  });
  res.json({ ok: true, removed: false, tip: row });
});

// ── GET /admin/drills/difficulty ─────────────────────────────────────────
//
// Where every question's difficulty came from, and what the attempts say
// about it.
//
// The engine's ladder is only as good as this spread, so the panel needs to
// show three things plainly: how much of the bank is still carrying an
// importer's default, how much is a provisional estimate, and — the one that
// actually needs a human — where an admin's judgement and the measured
// performance disagree.
router.get("/difficulty", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);

  const [bySource, byBand, measured, pending] = await Promise.all([
    prisma.question.groupBy({ by: ["difficultySource"], where: { exam }, _count: { _all: true } }),
    prisma.question.groupBy({ by: ["difficulty"], where: { exam }, _count: { _all: true } }),
    // Enough attempts to have said something.
    prisma.questionStats.count({
      where: { question: { exam }, answered: { gte: DEFAULT_CALIBRATION.minAnswered } },
    }),
    // Seen, but not yet enough times to measure.
    prisma.questionStats.count({
      where: { question: { exam }, answered: { gt: 0, lt: DEFAULT_CALIBRATION.minAnswered } },
    }),
  ]);

  /**
   * Questions where the data disagrees with a person.
   *
   * Calibration leaves these alone by design — an admin may know the
   * question is mis-keyed, or that candidates are failing it for a reason
   * worth fixing rather than encoding. Listing them is the useful thing to
   * do: each one is either a question to repair or a prior to correct.
   */
  const disagreementRows = await prisma.questionStats.findMany({
    where: {
      question: { exam, difficultySource: "ADMIN" },
      answered: { gte: DEFAULT_CALIBRATION.minAnswered },
      suggested: { not: null },
    },
    orderBy: { answered: "desc" },
    take: 50,
    select: {
      questionId: true,
      answered: true,
      correctRate: true,
      suggested: true,
      skipped: true,
      question: { select: { difficulty: true, subject: true, topic: true, text: true } },
    },
  });

  const disagreements = disagreementRows
    .filter((r) => r.suggested !== r.question.difficulty)
    .map((r) => ({
      questionId: r.questionId,
      subject: r.question.subject,
      topic: r.question.topic,
      // Enough to recognise the question in a list, not the whole stem.
      preview: r.question.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140),
      stored: r.question.difficulty,
      suggested: r.suggested,
      correctRate: r.correctRate,
      answered: r.answered,
      skipped: r.skipped,
    }));

  const count = (rows: { _count: { _all: number } }[], key: string, field: string) =>
    rows.find((r) => (r as unknown as Record<string, unknown>)[field] === key)?._count._all ?? 0;

  res.json({
    exam,
    rules: DEFAULT_CALIBRATION,
    sources: {
      IMPORTED: count(bySource, "IMPORTED", "difficultySource"),
      HEURISTIC: count(bySource, "HEURISTIC", "difficultySource"),
      CALIBRATED: count(bySource, "CALIBRATED", "difficultySource"),
      ADMIN: count(bySource, "ADMIN", "difficultySource"),
    },
    bands: {
      EASY: count(byBand, "EASY", "difficulty"),
      MEDIUM: count(byBand, "MEDIUM", "difficulty"),
      HARD: count(byBand, "HARD", "difficulty"),
    },
    evidence: { measured, pending },
    disagreements,
  });
});

// ── GET /admin/drills/solutions ──────────────────────────────────────────
//
// How much of the bank actually explains itself, and who wrote the
// explanations.
//
// A drill reveals the solution once the candidate has committed, so a
// question without one teaches nothing — it just says "wrong" and moves on.
// Roughly half the released bank was in that state. The ones filled in since
// were written by a model that solved each question *without* being shown the
// key and kept only where its answer matched, which is a real check but not
// the same as a person having read it. The panel says which is which so an
// admin can review them, and so they could be withdrawn as a batch if the
// quality does not hold up.
router.get("/solutions", async (req: AuthRequest, res: Response) => {
  const exam = parseExam(req.query.exam);

  const [bySource, missing, total, generatedSample] = await Promise.all([
    prisma.question.groupBy({
      by: ["solutionSource"],
      where: { exam, NOT: [{ solution: null }, { solution: "" }] },
      _count: { _all: true },
    }),
    prisma.question.count({
      where: { exam, OR: [{ solution: null }, { solution: "" }] },
    }),
    prisma.question.count({ where: { exam } }),
    // Questions carry no timestamp, so there is no "most recently written"
    // to sort by. A stable order by id at least means an admin working
    // through the list sees the same page twice rather than a reshuffle.
    prisma.question.findMany({
      where: { exam, solutionSource: "GENERATED" },
      orderBy: [{ subject: "asc" }, { id: "asc" }],
      take: 50,
      select: {
        id: true, subject: true, topic: true, text: true,
        solution: true, correctOption: true,
      },
    }),
  ]);

  const count = (key: string) =>
    bySource.find((r) => r.solutionSource === key)?._count._all ?? 0;

  res.json({
    exam,
    total,
    missing,
    sources: {
      IMPORTED: count("IMPORTED"),
      ADMIN: count("ADMIN"),
      GENERATED: count("GENERATED"),
    },
    review: generatedSample.map((q) => ({
      questionId: q.id,
      subject: q.subject,
      topic: q.topic,
      preview: q.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140),
      answer: q.correctOption,
      solution: q.solution,
    })),
  });
});

// ── POST /admin/drills/difficulty/recalibrate ────────────────────────────
//
// Runs the sweep now instead of waiting for the next one. Same code path, so
// there is nothing an admin can do here that the schedule would not have done
// on its own — `dryRun` just reports what it would change.
router.post("/difficulty/recalibrate", async (req: AuthRequest, res: Response) => {
  const dryRun = req.body?.dryRun === true;
  const seed = req.body?.seed === true;

  // Seeding first, so a question that has never been sat at least carries an
  // estimate rather than an importer's default. Evidence overrides it in the
  // same pass if there is any.
  const seeded = seed ? await seedHeuristicDifficulty(!dryRun) : null;
  const outcome = await calibrateDifficulty({ apply: !dryRun });

  res.json({
    dryRun,
    seeded,
    calibration: {
      measured: outcome.measured,
      changed: outcome.changed,
      confirmed: outcome.confirmed,
      withheld: outcome.withheld,
      adminOverrides: outcome.adminOverrides,
      // Capped: an admin wants to see that it worked, not read a thousand rows.
      changes: outcome.changes.slice(0, 50),
    },
  });
});

// ── GET /admin/drills/eligible-count ─────────────────────────────────────
//
// How many questions a given exam would draw on right now. Cheap enough to
// poll, and the fastest way for an admin to confirm that publishing a mock
// did what they expected.
router.get("/eligible-count", async (req: AuthRequest, res: Response) => {
  const exam: Exam = parseExam(req.query.exam);
  const cfg = await drillConfig(exam);
  const count = await prisma.question.count({ where: eligibleWhere(exam, cfg.subjects) });
  res.json({ exam, count, questionCount: cfg.questionCount, enabled: cfg.enabled });
});

export default router;
