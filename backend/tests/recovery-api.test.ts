/**
 * Intelligent Upsolving, over HTTP and against a real database.
 *
 * The rule this feature lives or dies on is that retrying your own question
 * proves nothing. Most of what follows is there to pin that: the retry is
 * served, marked and recorded, and moves mastery by exactly zero, while the
 * unseen variant on the same concept moves it for real.
 *
 * The rest is the same contract daily drills has — the key never goes out
 * before the candidate commits, one answer per question however many times
 * it is submitted, and somebody else's session is not found rather than
 * forbidden.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import prisma from "../src/lib/prisma";
import redis from "../src/lib/redis";
import recoveryRoutes from "../src/routes/recovery";
import { bustDrillPool } from "../src/lib/drills/pool";

const MARKER = `recovery-${randomUUID()}`;

let server: Server;
let baseUrl = "";
let token = "";
let otherToken = "";
let userId = "";
let otherId = "";
let contestId = "";
let liveContestId = "";
let libraryContestId = "";
let mockTestId = "";
/** The questions the candidate sat, by the role each plays in the test. */
const sat: Record<string, string> = {};
/** Unseen questions on the same concepts, available as transfer variants. */
const spare: string[] = [];
const allQuestionIds: string[] = [];

interface Res { status: number; body: any }

async function call(method: string, path: string, body?: unknown, as = token): Promise<Res> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(as ? { Authorization: `Bearer ${as}` } : {}), "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const get = (p: string, as = token) => call("GET", p, undefined, as);
const post = (p: string, b?: unknown, as = token) => call("POST", p, b ?? {}, as);

async function makeQuestion(text: string, topic: string, difficulty: "EASY" | "MEDIUM" | "HARD" = "MEDIUM") {
  const q = await prisma.question.create({
    data: {
      text: `${MARKER} ${text}`,
      optionA: "alpha", optionB: "beta", optionC: "gamma", optionD: "delta",
      correctOption: "B",
      solution: `<p>${MARKER} because beta.</p>`,
      exam: "SSC_CGL", subject: "QUANT", topic, difficulty,
    },
    select: { id: true },
  });
  allQuestionIds.push(q.id);
  return q.id;
}

/** Any option that is not the key. */
const WRONG = "C";
const RIGHT = "B";

describe("intelligent upsolving", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL && process.env.JWT_SECRET);
    const app = express();
    app.use(express.json());
    app.use("/recovery", recoveryRoutes);
    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const [me, other] = await Promise.all([
      prisma.user.create({ data: { name: "Recover", email: `${MARKER}-me@example.invalid` }, select: { id: true, role: true } }),
      prisma.user.create({ data: { name: "Other", email: `${MARKER}-other@example.invalid` }, select: { id: true, role: true } }),
    ]);
    userId = me.id;
    otherId = other.id;
    token = jwt.sign({ id: me.id, role: me.role }, process.env.JWT_SECRET!);
    otherToken = jwt.sign({ id: other.id, role: other.role }, process.env.JWT_SECRET!);

    // The paper: one wrong, one skipped, one correct, one slow-correct.
    sat.wrong = await makeQuestion("wrong percentage", "Percentage");
    sat.skipped = await makeQuestion("skipped ratio", "Ratio, Proportion & Partnership");
    sat.right = await makeQuestion("correct algebra", "Algebra");
    sat.slow = await makeQuestion("slow geometry", "Geometry & Mensuration");

    // Unseen variants, several per concept so a transfer always exists.
    for (const topic of ["Percentage", "Ratio, Proportion & Partnership", "Geometry & Mensuration"]) {
      for (let i = 0; i < 3; i++) spare.push(await makeQuestion(`spare ${topic} ${i}`, topic));
    }

    // Released by an ENDED contest, which is what makes the answers showable.
    const contest = await prisma.contest.create({
      data: {
        title: `${MARKER} ended`, startTime: new Date(Date.now() - 7 * 86_400_000),
        durationMinutes: 60, status: "ENDED", exam: "SSC_CGL",
      },
      select: { id: true },
    });
    contestId = contest.id;
    await prisma.contestQuestion.createMany({
      data: Object.values(sat).map((questionId, i) => ({
        contestId, questionId, displayOrder: i + 1, marks: 2, negativeMarks: 0.5,
      })),
    });

    // The spares are released by a *different* finished paper. Putting them
    // on the paper under recovery would make them skipped questions of it,
    // and the fixture would be testing a paper nobody could sit.
    const library = await prisma.contest.create({
      data: {
        title: `${MARKER} library`, startTime: new Date(Date.now() - 14 * 86_400_000),
        durationMinutes: 60, status: "ENDED", exam: "SSC_CGL",
      },
      select: { id: true },
    });
    libraryContestId = library.id;
    await prisma.contestQuestion.createMany({
      data: spare.map((questionId, i) => ({ contestId: libraryContestId, questionId, displayOrder: i + 1 })),
    });

    await prisma.participation.create({
      data: {
        userId, contestId, submittedAt: new Date(), score: 0,
        answers: { [sat.wrong]: WRONG, [sat.right]: RIGHT, [sat.slow]: RIGHT },
        timeSpent: { [sat.wrong]: 50, [sat.right]: 40, [sat.slow]: 300, [sat.skipped]: 20 },
      },
    });

    // A second paper that has not finished, to prove recovery stays shut.
    const live = await prisma.contest.create({
      data: {
        title: `${MARKER} live`, startTime: new Date(Date.now() - 600_000),
        durationMinutes: 600, status: "LIVE", exam: "SSC_CGL",
      },
      select: { id: true },
    });
    liveContestId = live.id;
    const liveQ = await makeQuestion("live paper question", "Percentage");
    await prisma.contestQuestion.create({
      data: { contestId: liveContestId, questionId: liveQ, displayOrder: 1 },
    });
    await prisma.participation.create({
      data: { userId, contestId: liveContestId, submittedAt: new Date(), score: 0, answers: { [liveQ]: WRONG } },
    });

    const mock = await prisma.mockTest.create({
      data: { title: `${MARKER} mock`, durationMinutes: 60, exam: "SSC_CGL", subject: "QUANT", isPublished: true },
      select: { id: true },
    });
    mockTestId = mock.id;

    await bustDrillPool();
  });

  after(async () => {
    await prisma.recoverySession.deleteMany({ where: { userId: { in: [userId, otherId] } } });
    await prisma.participation.deleteMany({ where: { contestId: { in: [contestId, liveContestId, libraryContestId] } } });
    await prisma.contestQuestion.deleteMany({ where: { contestId: { in: [contestId, liveContestId, libraryContestId] } } });
    await prisma.contest.deleteMany({ where: { id: { in: [contestId, liveContestId, libraryContestId] } } });
    await prisma.mockTest.deleteMany({ where: { id: mockTestId } });
    await prisma.userConceptMastery.deleteMany({ where: { userId: { in: [userId, otherId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.question.deleteMany({ where: { id: { in: allQuestionIds } } });
    await bustDrillPool();
    server?.close();
    await prisma.$disconnect();
    await redis.quit().catch(() => {});
  });

  describe("when a session may exist", () => {
    it("refuses to recover a paper that has not finished", async () => {
      // The whole session reveals answer keys, so generating one for a live
      // contest would hand out the paper.
      const res = await post("/recovery/sessions", { sourceType: "CONTEST", sourceId: liveContestId });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, "PAPER_UNFINISHED");
    });

    it("refuses a paper the candidate never sat", async () => {
      const res = await post("/recovery/sessions", { sourceType: "MOCK", sourceId: mockTestId });
      assert.equal(res.status, 404);
      assert.equal(res.body.code, "NO_ATTEMPT");
    });

    it("says nothing is available without creating anything", async () => {
      const res = await get(`/recovery/for?sourceType=CONTEST&sourceId=${contestId}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.sessionId, null, "opening a result page must not generate a session");
    });
  });

  describe("generation", () => {
    let sessionId = "";

    it("builds a session from the paper's mistakes", async () => {
      const res = await post("/recovery/sessions", { sourceType: "CONTEST", sourceId: contestId });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.created, true);
      sessionId = res.body.sessionId;
    });

    it("is idempotent — asking twice returns the same session", async () => {
      const again = await post("/recovery/sessions", { sourceType: "CONTEST", sourceId: contestId });
      assert.equal(again.status, 200);
      assert.equal(again.body.created, false);
      assert.equal(again.body.sessionId, sessionId);
      const count = await prisma.recoverySession.count({ where: { userId, sourceId: contestId } });
      assert.equal(count, 1);
    });

    it("pairs every mistake with an unseen question on the same concept", async () => {
      const res = await get(`/recovery/${sessionId}`);
      assert.equal(res.status, 200);
      const items = res.body.items as any[];
      assert.ok(items.length >= 2 && items.length % 2 === 0, "items come in retry/transfer pairs");

      for (let i = 0; i < items.length; i += 2) {
        const retry = items[i];
        const transfer = items[i + 1];
        assert.equal(retry.kind, "RETRY");
        assert.equal(transfer.kind, "TRANSFER");
        assert.equal(retry.conceptId, transfer.conceptId, "the variant must be on the same concept");
        assert.equal(
          transfer.originQuestionId, retry.originQuestionId,
          "the variant must say which mistake it is recovering",
        );
      }
    });

    it("never offers back a question they skipped on the paper", async () => {
      // The trap this guards. A skipped question never appears in the
      // attempt's `answers` map, so the obvious "what have they seen"
      // query misses it entirely — and the transfer variant offered for a
      // skip would then be the very question that was skipped.
      const res = await get(`/recovery/${sessionId}`);
      const transfers = (res.body.items as any[]).filter((i) => i.kind === "TRANSFER");
      const rows = await prisma.recoveryItem.findMany({
        where: { id: { in: transfers.map((t) => t.id) } },
        select: { questionId: true },
      });
      assert.ok(
        !rows.some((r) => r.questionId === sat.skipped),
        "the skipped question came back as its own unseen variant",
      );
    });

    it("never offers a question the candidate has already answered", async () => {
      const res = await get(`/recovery/${sessionId}`);
      const transfers = (res.body.items as any[]).filter((i) => i.kind === "TRANSFER");
      const seen = new Set(Object.values(sat));
      for (const t of transfers) {
        const row = await prisma.recoveryItem.findUnique({ where: { id: t.id }, select: { questionId: true } });
        assert.ok(
          !seen.has(row!.questionId!),
          "a variant they already sat tests recall, not transfer",
        );
      }
    });

    it("opens with the wrong answer rather than the slow one", async () => {
      const res = await get(`/recovery/${sessionId}`);
      const first = (res.body.items as any[])[0];
      assert.equal(first.originQuestionId, sat.wrong);
      assert.equal(first.reason, "INCORRECT");
    });

    it("does not include the question they got right and quickly", async () => {
      const res = await get(`/recovery/${sessionId}`);
      const origins = new Set((res.body.items as any[]).map((i) => i.originQuestionId));
      assert.ok(!origins.has(sat.right));
    });

    it("withholds the answer key until the candidate commits", async () => {
      const res = await get(`/recovery/${sessionId}`);
      for (const item of res.body.items as any[]) {
        assert.equal(item.question.correctOption, undefined, "the key went out early");
        assert.equal(item.question.solution, undefined, "the explanation went out early");
        assert.equal(typeof item.question.hasSolution, "boolean");
      }
    });

    it("prefers a variant that has an explanation to read", async () => {
      // The pool is the whole released bank, not just this fixture, so this
      // is a preference rather than a guarantee — but every question this
      // fixture released has a solution, so the variants it picks should.
      const res = await get(`/recovery/${sessionId}`);
      const ours = (res.body.items as any[]).filter((i) => i.question?.text?.includes(MARKER));
      assert.ok(ours.length > 0);
      for (const item of ours) {
        assert.equal(item.question.hasSolution, true, "picked an unexplained variant over an explained one");
      }
    });

    it("is not readable by anybody else", async () => {
      const res = await get(`/recovery/${sessionId}`, otherToken);
      assert.equal(res.status, 404, "somebody else's session must be not-found, not forbidden");
    });
  });

  describe("the rule the feature rests on", () => {
    let sessionId = "";
    let retry: any;
    let transfer: any;

    before(async () => {
      const created = await post("/recovery/sessions", { sourceType: "CONTEST", sourceId: contestId });
      sessionId = created.body.sessionId;
      const res = await get(`/recovery/${sessionId}`);
      [retry, transfer] = (res.body.items as any[]).slice(0, 2);
    });

    it("answering the retry correctly moves mastery by nothing at all", async () => {
      const before = await prisma.userConceptMastery.findUnique({
        where: { userId_exam_conceptId: { userId, exam: "SSC_CGL", conceptId: retry.conceptId } },
      });

      const res = await post(`/recovery/${sessionId}/items/${retry.id}/answer`, {
        answer: RIGHT, timeTakenSeconds: 20,
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.kind, "RETRY");
      assert.equal(res.body.correct, true);
      assert.equal(res.body.mastery, null);
      assert.match(res.body.masteryWithheldBecause, /already sat/);

      const after = await prisma.userConceptMastery.findUnique({
        where: { userId_exam_conceptId: { userId, exam: "SSC_CGL", conceptId: retry.conceptId } },
      });
      assert.equal(after?.masteryScore ?? null, before?.masteryScore ?? null);
      assert.equal(after?.totalAttempts ?? 0, before?.totalAttempts ?? 0);
    });

    it("but the explanation is released, which is what the retry is for", async () => {
      const res = await get(`/recovery/${sessionId}`);
      const answered = (res.body.items as any[]).find((i) => i.id === retry.id);
      assert.equal(answered.question.correctOption, RIGHT);
      assert.ok(answered.question.solution.includes("because beta"));
    });

    it("and the attempt is recorded with a delta of exactly zero", async () => {
      const row = await prisma.recoveryAttempt.findUnique({ where: { recoveryItemId: retry.id } });
      assert.equal(row?.masteryDelta, 0);
      assert.equal(row?.result, "CORRECT");
    });

    it("answering the transfer correctly does move mastery", async () => {
      const res = await post(`/recovery/${sessionId}/items/${transfer.id}/answer`, {
        answer: RIGHT, timeTakenSeconds: 30,
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.kind, "TRANSFER");
      assert.ok(res.body.mastery, "a transfer is the only evidence there is");
      assert.ok(res.body.mastery.delta > 0);
      assert.equal(res.body.masteryWithheldBecause, null);

      const row = await prisma.userConceptMastery.findUnique({
        where: { userId_exam_conceptId: { userId, exam: "SSC_CGL", conceptId: transfer.conceptId } },
      });
      assert.ok(row && row.totalAttempts >= 1);
    });

    it("counts the answer once however many times it is submitted", async () => {
      const before = await prisma.userConceptMastery.findUnique({
        where: { userId_exam_conceptId: { userId, exam: "SSC_CGL", conceptId: transfer.conceptId } },
      });
      const again = await post(`/recovery/${sessionId}/items/${transfer.id}/answer`, {
        answer: WRONG, timeTakenSeconds: 5,
      });
      assert.equal(again.body.duplicate, true);
      assert.equal(again.body.correct, true, "the first answer stands");

      const after = await prisma.userConceptMastery.findUnique({
        where: { userId_exam_conceptId: { userId, exam: "SSC_CGL", conceptId: transfer.conceptId } },
      });
      assert.equal(after?.masteryScore, before?.masteryScore);
      assert.equal(after?.totalAttempts, before?.totalAttempts);
    });

    it("reports retries and transfers apart on the result", async () => {
      const res = await get(`/recovery/${sessionId}/result`);
      assert.equal(res.status, 200);
      const s = res.body.summary;
      assert.equal(s.retriesAnswered, 1);
      assert.equal(s.transfersAnswered, 1);
      assert.equal(s.transfersCorrect, 1);
      assert.equal(s.conceptsRecovered, 1, "only a transfer can recover a concept");
    });

    it("will not let anybody else answer into the session", async () => {
      const res = await post(
        `/recovery/${sessionId}/items/${transfer.id}/answer`,
        { answer: RIGHT, timeTakenSeconds: 1 },
        otherToken,
      );
      assert.equal(res.status, 404);
    });
  });

  describe("the source paper", () => {
    it("is left exactly as it was", async () => {
      // Recovery records what was learned afterwards. The score, and the
      // rating that came from it, are settled.
      const p = await prisma.participation.findUnique({
        where: { userId_contestId: { userId, contestId } },
        select: { score: true, answers: true, submittedAt: true },
      });
      assert.equal(Number(p!.score), 0);
      assert.deepEqual(p!.answers, { [sat.wrong]: WRONG, [sat.right]: RIGHT, [sat.slow]: RIGHT });
      assert.ok(p!.submittedAt);
    });
  });
});
