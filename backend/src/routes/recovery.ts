import { Router, Response } from "express";
import { z } from "zod";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { parseLanguage } from "../lib/i18n";
import { conceptLabel } from "../lib/drills/concepts";
import { asSnapshot, presentAnswered, presentUnanswered } from "../lib/drills/snapshot";
import {
  generateRecoverySession,
  RecoveryUnavailable,
  type GenerationPlan,
  type SourceType,
} from "../lib/recovery/generate";
import {
  RecoveryItemUnavailable,
  submitRecoveryAnswer,
} from "../lib/recovery/attempt";
import type { Language } from "../generated/prisma/enums";

/**
 * Intelligent Upsolving, over HTTP.
 *
 * Same security model as daily drills, and for the same reason: a recovery
 * session reveals answer keys and written explanations, so every route is
 * authenticated, scoped to the caller, and answers "not yours" as "not
 * found". An unanswered question leaves through `presentUnanswered`, which
 * strips both halves of the key; the key and the solution come back only in
 * the response to the answer itself.
 *
 * Nothing here can touch a contest score, a mock score or a rating. The
 * routes read those papers and never write to them.
 */

const router = Router();
router.use(authenticate);

const sourceSchema = z.object({
  sourceType: z.enum(["CONTEST", "MOCK"]),
  sourceId: z.string().uuid(),
  language: z.enum(["EN", "HI"]).optional(),
});

/** Maps a generation failure to a status and a reason the client can show. */
function unavailable(res: Response, e: RecoveryUnavailable) {
  const status = e.code === "NO_ATTEMPT" ? 404 : e.code === "NOTHING_TO_RECOVER" ? 200 : 409;
  res.status(status).json({ available: false, code: e.code, reason: e.message });
}

// ── GET /recovery/for?sourceType=&sourceId= ──────────────────────────────
//
// Whether a recovery session exists or could, for the CTA on a result page.
// Deliberately cheap and read-only: the result page should not create
// anything just by being opened.
router.get("/for", async (req: AuthRequest, res: Response) => {
  const parsed = sourceSchema.safeParse({
    sourceType: req.query.sourceType,
    sourceId: req.query.sourceId,
  });
  if (!parsed.success) {
    res.status(400).json({ error: "A sourceType of CONTEST or MOCK and a sourceId are required." });
    return;
  }
  const { sourceType, sourceId } = parsed.data;

  const existing = await prisma.recoverySession.findUnique({
    where: {
      userId_sourceType_sourceId: { userId: req.user!.id, sourceType, sourceId },
    },
    select: {
      id: true, status: true, itemCount: true, recoverableMarks: true, plan: true,
      _count: { select: { items: { where: { attempt: { isNot: null } } } } },
    },
  });

  if (existing) {
    res.json({
      available: true,
      sessionId: existing.id,
      status: existing.status,
      itemCount: existing.itemCount,
      answered: existing._count.items,
      recoverableMarks: Number(existing.recoverableMarks),
      plan: existing.plan as GenerationPlan | null,
    });
    return;
  }

  res.json({ available: true, sessionId: null, status: "NOT_STARTED" });
});

// ── POST /recovery/sessions ──────────────────────────────────────────────
//
// Generates the session, or returns the one that already exists. Idempotent
// by the unique index on (user, source), so a double-tapped button cannot
// produce two sessions.
router.post("/sessions", async (req: AuthRequest, res: Response) => {
  const parsed = sourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues });
    return;
  }
  try {
    const { sessionId, created } = await generateRecoverySession({
      userId: req.user!.id,
      sourceType: parsed.data.sourceType as SourceType,
      sourceId: parsed.data.sourceId,
      language: parsed.data.language as Language | undefined,
    });
    res.status(created ? 201 : 200).json({ sessionId, created });
  } catch (e) {
    if (e instanceof RecoveryUnavailable) return unavailable(res, e);
    throw e;
  }
});

// ── GET /recovery/history ────────────────────────────────────────────────
router.get("/history", async (req: AuthRequest, res: Response) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
  const rows = await prisma.recoverySession.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true, exam: true, sourceType: true, sourceId: true, status: true,
      itemCount: true, recoverableMarks: true, createdAt: true, completedAt: true,
      items: { select: { kind: true, attempt: { select: { result: true } } } },
    },
  });

  res.json({
    sessions: rows.map((s) => {
      // Only the transfer questions say anything about learning, so that is
      // what the history shows — a retry score would flatter every session.
      const transfers = s.items.filter((i) => i.kind === "TRANSFER");
      const done = transfers.filter((i) => i.attempt);
      return {
        id: s.id,
        exam: s.exam,
        sourceType: s.sourceType,
        sourceId: s.sourceId,
        status: s.status,
        itemCount: s.itemCount,
        recoverableMarks: Number(s.recoverableMarks),
        transfersAnswered: done.length,
        transfersCorrect: done.filter((i) => i.attempt!.result === "CORRECT").length,
        transfersTotal: transfers.length,
        createdAt: s.createdAt,
        completedAt: s.completedAt,
      };
    }),
  });
});

const SESSION_SELECT = {
  id: true, userId: true, exam: true, sourceType: true, sourceId: true,
  status: true, language: true, itemCount: true, recoverableMarks: true,
  plan: true, startedAt: true, completedAt: true, createdAt: true,
  items: {
    orderBy: { position: "asc" },
    select: {
      id: true, position: true, kind: true, reason: true, conceptId: true,
      originQuestionId: true, difficultyAtAssignment: true, snapshot: true,
      attempt: {
        select: { answer: true, result: true, timeTakenSeconds: true, masteryDelta: true },
      },
    },
  },
} as const;

/** The session, with every unanswered question stripped of its key. */
async function readSession(userId: string, sessionId: string, language: Language) {
  const s = await prisma.recoverySession.findFirst({
    where: { id: sessionId, userId },
    select: SESSION_SELECT,
  });
  if (!s) return null;

  const items = s.items.map((i) => {
    const snapshot = asSnapshot(i.snapshot);
    const base = {
      id: i.id,
      position: i.position,
      kind: i.kind,
      reason: i.reason,
      conceptId: i.conceptId,
      conceptLabel: snapshot?.topic?.trim() || conceptLabel(i.conceptId, snapshot?.subject),
      originQuestionId: i.originQuestionId,
      difficulty: i.difficultyAtAssignment,
      answered: !!i.attempt,
      result: i.attempt?.result ?? null,
      yourAnswer: i.attempt?.answer ?? null,
      timeTakenSeconds: i.attempt?.timeTakenSeconds ?? null,
      masteryDelta: i.attempt?.masteryDelta ?? null,
    };
    if (!snapshot) return { ...base, question: null, gone: true };
    return {
      ...base,
      gone: false,
      question: i.attempt
        ? presentAnswered(snapshot, language)
        : presentUnanswered(snapshot, language),
    };
  });

  return {
    id: s.id,
    exam: s.exam,
    sourceType: s.sourceType,
    sourceId: s.sourceId,
    status: s.status,
    language,
    itemCount: s.itemCount,
    recoverableMarks: Number(s.recoverableMarks),
    plan: s.plan as GenerationPlan | null,
    startedAt: s.startedAt,
    completedAt: s.completedAt,
    answered: items.filter((i) => i.answered).length,
    items,
  };
}

// ── GET /recovery/:sessionId ─────────────────────────────────────────────
router.get("/:sessionId", async (req: AuthRequest, res: Response) => {
  const language = parseLanguage(req.query.language);
  const session = await readSession(req.user!.id, req.params.sessionId as string, language);
  if (!session) {
    res.status(404).json({ error: "No such recovery session." });
    return;
  }
  res.json(session);
});

// ── POST /recovery/:sessionId/start ──────────────────────────────────────
router.post("/:sessionId/start", async (req: AuthRequest, res: Response) => {
  const language = parseLanguage(req.body?.language ?? req.query.language);
  const owned = await prisma.recoverySession.findFirst({
    where: { id: req.params.sessionId as string, userId: req.user!.id },
    select: { id: true, startedAt: true, status: true },
  });
  if (!owned) {
    res.status(404).json({ error: "No such recovery session." });
    return;
  }
  if (!owned.startedAt) {
    await prisma.recoverySession.update({
      where: { id: owned.id },
      data: { startedAt: new Date(), status: "IN_PROGRESS" },
    });
  }
  res.json(await readSession(req.user!.id, owned.id, language));
});

const answerSchema = z.object({
  answer: z.union([z.string(), z.array(z.string())]).optional(),
  timeTakenSeconds: z.number().int().min(0).max(36_000).default(0),
  language: z.enum(["EN", "HI"]).optional(),
});

async function submit(req: AuthRequest, res: Response, kind: "ANSWER" | "SKIP") {
  const parsed = answerSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues });
    return;
  }
  try {
    const outcome = await submitRecoveryAnswer({
      userId: req.user!.id,
      sessionId: req.params.sessionId as string,
      itemId: req.params.itemId as string,
      kind,
      answer: parsed.data.answer,
      timeTakenSeconds: parsed.data.timeTakenSeconds,
    });
    res.json(outcome);
  } catch (e) {
    if (e instanceof RecoveryItemUnavailable) {
      res.status(e.code === "NOT_FOUND" ? 404 : 410).json({ error: e.message });
      return;
    }
    throw e;
  }
}

// ── POST /recovery/:sessionId/items/:itemId/answer ───────────────────────
router.post("/:sessionId/items/:itemId/answer", (req: AuthRequest, res: Response) =>
  submit(req, res, "ANSWER"),
);

// ── POST /recovery/:sessionId/items/:itemId/skip ─────────────────────────
router.post("/:sessionId/items/:itemId/skip", (req: AuthRequest, res: Response) =>
  submit(req, res, "SKIP"),
);

// ── GET /recovery/:sessionId/result ──────────────────────────────────────
//
// What the session actually demonstrated. Retries and transfers are reported
// apart, because only one of them is evidence of anything.
router.get("/:sessionId/result", async (req: AuthRequest, res: Response) => {
  const language = parseLanguage(req.query.language);
  const session = await readSession(req.user!.id, req.params.sessionId as string, language);
  if (!session) {
    res.status(404).json({ error: "No such recovery session." });
    return;
  }

  const retries = session.items.filter((i) => i.kind === "RETRY" && i.answered);
  const transfers = session.items.filter((i) => i.kind === "TRANSFER" && i.answered);
  const recovered = transfers.filter((i) => i.result === "CORRECT");

  // Grouped by concept so the summary reads as "what you now know", rather
  // than as a list of individual questions.
  const byConcept = new Map<string, { label: string; attempted: number; correct: number; delta: number }>();
  for (const t of transfers) {
    const row = byConcept.get(t.conceptId) ?? { label: t.conceptLabel, attempted: 0, correct: 0, delta: 0 };
    row.attempted++;
    if (t.result === "CORRECT") row.correct++;
    row.delta += t.masteryDelta ?? 0;
    byConcept.set(t.conceptId, row);
  }

  res.json({
    ...session,
    summary: {
      retriesAnswered: retries.length,
      retriesCorrect: retries.filter((i) => i.result === "CORRECT").length,
      transfersAnswered: transfers.length,
      transfersCorrect: recovered.length,
      /**
       * Only transfers count. A candidate who re-answers their own question
       * correctly after reading the explanation has not yet shown anything,
       * and a figure that counted it would say they had.
       */
      conceptsRecovered: [...byConcept.values()].filter((c) => c.correct > 0).length,
      concepts: [...byConcept.entries()].map(([conceptId, c]) => ({ conceptId, ...c })),
    },
  });
});

export default router;
