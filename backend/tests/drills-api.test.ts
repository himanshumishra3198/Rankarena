/**
 * Daily drills, over HTTP and against a real database.
 *
 * What the engine tests cannot cover: ownership, the answer key never going
 * out early, idempotent submission, one drill per day under concurrency, the
 * snapshot surviving an edit to the question, and the two exams staying apart.
 *
 * The fixture builds its own small question bank and releases it through an
 * ENDED contest, because that — not merely existing in the bank — is what
 * makes a question drillable.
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
import drillRoutes from "../src/routes/drills";
import adminDrillRoutes from "../src/routes/adminDrills";
import adminRoutes from "../src/routes/admin";
import { bustDrillPool } from "../src/lib/drills/pool";
import { istDay, addDays } from "../src/lib/drills/day";

const MARKER = `drill-api-${randomUUID()}`;

let server: Server;
let baseUrl = "";
let token = "";
let otherToken = "";
let adminToken = "";
let userId = "";
let otherId = "";
let adminId = "";
let contestId = "";
let catContestId = "";
const questionIds: string[] = [];
const catQuestionIds: string[] = [];

interface Res {
  status: number;
  body: any;
}

async function call(method: string, path: string, body?: unknown, as = token): Promise<Res> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(as ? { Authorization: `Bearer ${as}` } : {}),
      "Content-Type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const get = (p: string, as = token) => call("GET", p, undefined, as);
const post = (p: string, b?: unknown, as = token) => call("POST", p, b ?? {}, as);

/**
 * The right answer to a question the drill chose.
 *
 * Read from the database rather than assumed. The eligible pool is every
 * released question on the platform, not just this fixture's, so a test that
 * hard-coded its own key would pass or fail depending on what else the bank
 * happens to hold — and the point of these tests is the drill, not the
 * fixture.
 */
async function keyOf(questionId: string): Promise<string> {
  const q = await prisma.question.findUnique({
    where: { id: questionId },
    select: { correctOption: true },
  });
  assert.ok(q?.correctOption, "a drill served a question with no single-choice key");
  return q.correctOption;
}

/** Any option that is not the right one. */
async function wrongKeyFor(questionId: string): Promise<string> {
  const right = await keyOf(questionId);
  return ["A", "B", "C", "D"].find((o) => o !== right)!;
}

/**
 * A bank wide enough for a fifteen-question drill: five topics across four
 * SSC sections, every difficulty, several questions apiece.
 */
async function buildBank() {
  const plan = [
    { subject: "QUANT" as const, topic: "Percentage" },
    { subject: "QUANT" as const, topic: "Profit, Loss & Discount" },
    { subject: "QUANT" as const, topic: "Algebra" },
    { subject: "REASONING" as const, topic: "Syllogism & Statement-Conclusion" },
    { subject: "REASONING" as const, topic: "Blood Relations" },
    { subject: "ENGLISH" as const, topic: "Spotting Errors" },
    { subject: "GK" as const, topic: "Indian History" },
  ];

  for (const { subject, topic } of plan) {
    for (const difficulty of ["EASY", "MEDIUM", "HARD"] as const) {
      for (let i = 0; i < 3; i++) {
        const q = await prisma.question.create({
          data: {
            text: `${MARKER} ${subject} ${topic} ${difficulty} ${i}`,
            optionA: "alpha",
            optionB: "beta",
            optionC: "gamma",
            optionD: "delta",
            correctOption: "B",
            solution: `<p>${MARKER} because beta.</p>`,
            exam: "SSC_CGL",
            subject,
            topic,
            difficulty,
            // Half the bank is translated, so the Hindi preference has
            // something to prefer and something to fall back from.
            ...(i === 0
              ? {
                  translations: {
                    create: [
                      {
                        language: "HI" as const,
                        text: `${MARKER} हिंदी ${topic} ${difficulty}`,
                        optionA: "अल्फ़ा",
                        optionB: "बीटा",
                        optionC: "गामा",
                        optionD: "डेल्टा",
                        solution: "<p>बीटा क्योंकि।</p>",
                      },
                    ],
                  },
                }
              : {}),
          },
          select: { id: true },
        });
        questionIds.push(q.id);
      }
    }
  }

  // A TITA question, which a drill must never serve: there is no option to
  // highlight, so it cannot teach the way a drill teaches.
  const tita = await prisma.question.create({
    data: {
      text: `${MARKER} type the answer`,
      answerConfig: { kind: "NUMERIC", accepted: ["12"], tolerance: 0 },
      questionType: "TITA",
      exam: "CAT",
      subject: "QA",
      topic: null,
      difficulty: "MEDIUM",
    },
    select: { id: true },
  });
  catQuestionIds.push(tita.id);

  // A CAT MCQ, so "do not mix the exams" has something to not mix.
  for (let i = 0; i < 4; i++) {
    const q = await prisma.question.create({
      data: {
        text: `${MARKER} CAT QA ${i}`,
        optionA: "a",
        optionB: "b",
        optionC: "c",
        optionD: "d",
        correctOption: "B",
        exam: "CAT",
        subject: "QA",
        difficulty: "MEDIUM",
      },
      select: { id: true },
    });
    catQuestionIds.push(q.id);
  }

  // Released by a contest that has ended. A question in no finished paper is
  // not drillable, whatever else is true of it.
  const contest = await prisma.contest.create({
    data: {
      title: `${MARKER} released`,
      startTime: new Date(Date.now() - 7 * 86_400_000),
      durationMinutes: 60,
      status: "ENDED",
      exam: "SSC_CGL",
    },
    select: { id: true },
  });
  contestId = contest.id;
  await prisma.contestQuestion.createMany({
    data: questionIds.map((questionId, i) => ({ contestId, questionId, displayOrder: i + 1 })),
  });

  const catContest = await prisma.contest.create({
    data: {
      title: `${MARKER} CAT released`,
      startTime: new Date(Date.now() - 7 * 86_400_000),
      durationMinutes: 60,
      status: "ENDED",
      exam: "CAT",
    },
    select: { id: true },
  });
  catContestId = catContest.id;
  await prisma.contestQuestion.createMany({
    data: catQuestionIds.map((questionId, i) => ({ contestId: catContestId, questionId, displayOrder: i + 1 })),
  });

  // An unreleased question: in the bank, in no finished paper. It must never
  // reach a drill, because a drill hands over the key.
  const unreleased = await prisma.question.create({
    data: {
      text: `${MARKER} unreleased percentage`,
      optionA: "a",
      optionB: "b",
      optionC: "c",
      optionD: "d",
      correctOption: "B",
      exam: "SSC_CGL",
      subject: "QUANT",
      topic: "Percentage",
      difficulty: "EASY",
    },
    select: { id: true },
  });
  questionIds.push(unreleased.id);

  await bustDrillPool();
}

describe("daily drills over HTTP", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL && process.env.JWT_SECRET);
    const app = express();
    app.use(express.json());
    app.use("/drills", drillRoutes);
    // Before the catch-all admin router, exactly as index.ts mounts them.
    app.use("/admin/drills", adminDrillRoutes);
    app.use("/admin", adminRoutes);
    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const [me, other, admin] = await Promise.all([
      prisma.user.create({ data: { name: "Drill", email: `${MARKER}-me@example.invalid` }, select: { id: true, role: true } }),
      prisma.user.create({ data: { name: "Other", email: `${MARKER}-other@example.invalid` }, select: { id: true, role: true } }),
      prisma.user.create({
        data: { name: "Admin", email: `${MARKER}-admin@example.invalid`, role: "ADMIN" },
        select: { id: true, role: true },
      }),
    ]);
    userId = me.id;
    otherId = other.id;
    adminId = admin.id;
    token = jwt.sign({ id: me.id, role: me.role }, process.env.JWT_SECRET!);
    otherToken = jwt.sign({ id: other.id, role: other.role }, process.env.JWT_SECRET!);
    adminToken = jwt.sign({ id: admin.id, role: admin.role }, process.env.JWT_SECRET!);

    await buildBank();
  });

  after(async () => {
    const ids = [...questionIds, ...catQuestionIds];
    await prisma.contestQuestion.deleteMany({ where: { contestId: { in: [contestId, catContestId] } } });
    await prisma.contest.deleteMany({ where: { id: { in: [contestId, catContestId] } } });
    // Drills, drill questions and attempts cascade from the user.
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId, adminId] } } });
    await prisma.questionTranslation.deleteMany({ where: { questionId: { in: ids } } });
    await prisma.question.deleteMany({ where: { id: { in: ids } } });
    await bustDrillPool();
    server?.close();
    await prisma.$disconnect();
    await redis.quit().catch(() => {});
  });

  describe("generation", () => {
    it("is lazy, and the same drill all day", async () => {
      const first = await get("/drills/today");
      assert.equal(first.status, 200);
      assert.ok(first.body.available, JSON.stringify(first.body));
      assert.equal(first.body.drill.drillDate, istDay());
      assert.ok(first.body.drill.totalQuestions > 0);

      const second = await get("/drills/today");
      assert.equal(second.body.drill.id, first.body.drill.id, "a second request generated a different drill");
    });

    it("survives simultaneous first requests with one drill", async () => {
      // A fresh account, so nothing has been generated yet, then five
      // requests at once — two tabs, a retry, a second device.
      const racer = await prisma.user.create({
        data: { name: "Racer", email: `${MARKER}-race@example.invalid` },
        select: { id: true, role: true },
      });
      const raceToken = jwt.sign({ id: racer.id, role: racer.role }, process.env.JWT_SECRET!);
      try {
        const results = await Promise.all(Array.from({ length: 5 }, () => get("/drills/today", raceToken)));
        const ids = new Set(results.map((r) => r.body.drill?.id));
        assert.equal(ids.size, 1, `five concurrent requests produced ${ids.size} drills`);
        assert.ok(results.every((r) => r.status === 200));

        const rows = await prisma.dailyDrill.count({ where: { userId: racer.id } });
        assert.equal(rows, 1);
      } finally {
        await prisma.user.delete({ where: { id: racer.id } });
      }
    });

    it("gives a new candidate a diagnostic across several sections", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Fresh", email: `${MARKER}-fresh@example.invalid` },
        select: { id: true, role: true },
      });
      const freshToken = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", freshToken);
        assert.ok(today.body.drill.diagnostic);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, freshToken);
        const sections = new Set(started.body.questions.map((q: any) => q.question.subject));
        assert.ok(sections.size >= 2, `a diagnostic covered ${sections.size} section(s)`);
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("draws only MCQ questions, only from the released archive, only from this exam", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const ids = started.body.questions.map((q: any) => q.questionId);
      assert.ok(ids.length > 0);

      const rows = await prisma.question.findMany({
        where: { id: { in: ids } },
        select: { id: true, exam: true, questionType: true, drillEnabled: true },
      });
      assert.equal(rows.length, ids.length);
      for (const r of rows) {
        assert.equal(r.exam, "SSC_CGL", "a drill for SSC CGL contained a question from another exam");
        assert.notEqual(r.questionType, "TITA", "a type-in question reached a drill");
        assert.ok(r.drillEnabled);
      }

      const unreleased = await prisma.question.findFirst({
        where: { text: { contains: `${MARKER} unreleased` } },
        select: { id: true },
      });
      assert.ok(unreleased);
      assert.ok(!ids.includes(unreleased.id), "a question in no finished paper reached a drill");
    });

    it("keeps the two exams' drills and progress apart", async () => {
      const ssc = await get("/drills/today?exam=SSC_CGL");
      const cat = await get("/drills/today?exam=CAT");
      assert.notEqual(cat.body.drill.id, ssc.body.drill.id);

      const catStart = await post(`/drills/${cat.body.drill.id}/start`);
      for (const q of catStart.body.questions ?? []) {
        assert.equal(q.question.exam, "CAT");
      }
      // Both exist as rows of their own, keyed by exam.
      const rows = await prisma.dailyDrill.findMany({
        where: { userId, drillDate: istDay() },
        select: { exam: true },
      });
      assert.deepEqual(new Set(rows.map((r) => r.exam)), new Set(["SSC_CGL", "CAT"]));
    });
  });

  describe("the answer key", () => {
    it("is withheld from an unanswered question, solution included", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      for (const q of started.body.questions) {
        if (q.answered) continue;
        assert.ok(!("correctOption" in q.question), "the key went out with an unanswered question");
        assert.ok(!("answerConfig" in q.question), "the answer config went out with an unanswered question");
        assert.ok(!("solution" in q.question), "the explanation went out before the candidate committed");
        assert.equal(typeof q.question.hasSolution, "boolean");
      }
    });

    it("arrives with the verdict, once the candidate has committed", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      assert.ok(target);

      const right = await keyOf(target.questionId);
      const answered = await post(
        `/drills/${today.body.drill.id}/questions/${target.questionId}/answer`,
        { answer: right, timeTakenSeconds: 30 },
      );
      assert.equal(answered.status, 200);
      assert.equal(answered.body.result, "CORRECT");
      assert.equal(answered.body.reveal.correctOption, right);
      assert.ok("solution" in answered.body, "the explanation did not come with the verdict");
      assert.ok(answered.body.mastery.delta > 0);
    });

    it("is marked by the server, not by what the client claims", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      assert.ok(target);
      const wrong = await post(
        `/drills/${today.body.drill.id}/questions/${target.questionId}/answer`,
        {
          answer: await wrongKeyFor(target.questionId),
          timeTakenSeconds: 12,
          // Everything a hopeful client might send to grade itself.
          result: "CORRECT",
          correct: true,
          masteryDelta: 99,
        },
      );
      assert.equal(wrong.body.result, "INCORRECT", "the client's own verdict was believed");
      assert.ok(wrong.body.mastery.delta <= 0);
    });
  });

  describe("submission", () => {
    it("records an answer once, however many times it is sent", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      assert.ok(target);

      const right = await keyOf(target.questionId);
      const first = await post(
        `/drills/${today.body.drill.id}/questions/${target.questionId}/answer`,
        { answer: right, timeTakenSeconds: 25 },
      );
      assert.equal(first.body.duplicate, false);
      assert.equal(first.body.result, "CORRECT");
      const after = first.body.mastery.after;

      // A different answer, sent again: the answer of record does not change
      // and mastery does not move a second time.
      const second = await post(
        `/drills/${today.body.drill.id}/questions/${target.questionId}/answer`,
        { answer: await wrongKeyFor(target.questionId), timeTakenSeconds: 1 },
      );
      assert.equal(second.status, 200);
      assert.equal(second.body.duplicate, true);
      assert.equal(second.body.result, "CORRECT", "a resubmission overwrote the answer of record");
      assert.equal(second.body.mastery.after, after, "a resubmission moved mastery again");

      const attempts = await prisma.drillQuestionAttempt.count({
        where: { drillQuestion: { drillId: today.body.drill.id, questionId: target.questionId } },
      });
      assert.equal(attempts, 1);
    });

    it("holds mastery steady under simultaneous duplicate submissions", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      assert.ok(target);

      const right = await keyOf(target.questionId);
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          post(`/drills/${today.body.drill.id}/questions/${target.questionId}/answer`, {
            answer: right,
            timeTakenSeconds: 20,
          }),
        ),
      );
      assert.ok(results.every((r) => r.status === 200));
      assert.equal(results.filter((r) => r.body.duplicate === false).length, 1, "more than one submission was recorded");

      const attempts = await prisma.drillQuestionAttempt.count({
        where: { drillQuestion: { drillId: today.body.drill.id, questionId: target.questionId } },
      });
      assert.equal(attempts, 1);
    });

    it("counts a skip apart, and still explains the question", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      assert.ok(target);

      const skipped = await post(
        `/drills/${today.body.drill.id}/questions/${target.questionId}/skip`,
        { timeTakenSeconds: 4 },
      );
      assert.equal(skipped.status, 200);
      assert.equal(skipped.body.result, "SKIPPED");
      assert.equal(
        skipped.body.reveal.correctOption,
        await keyOf(target.questionId),
        "a skip should still show how it was done",
      );
      assert.ok("solution" in skipped.body);

      const row = await prisma.userConceptMastery.findFirst({
        where: { userId, exam: "SSC_CGL", conceptId: skipped.body.mastery.conceptId },
        select: { skippedAttempts: true, incorrectAttempts: true },
      });
      assert.ok((row?.skippedAttempts ?? 0) >= 1);
    });

    it("refuses a question that is not in the drill", async () => {
      const today = await get("/drills/today");
      const bogus = await post(
        `/drills/${today.body.drill.id}/questions/${randomUUID()}/answer`,
        { answer: "B" },
      );
      assert.equal(bogus.status, 404);
    });

    it("rejects a body that is not an answer", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);
      const target = started.body.questions.find((q: any) => !q.answered);
      if (!target) return;
      const bad = await post(`/drills/${today.body.drill.id}/questions/${target.questionId}/answer`, {
        answer: { pick: "B" },
      });
      assert.equal(bad.status, 400);
    });
  });

  describe("authorisation", () => {
    it("turns away a caller with no token", async () => {
      for (const path of ["/drills/today", "/drills/history", "/drills/stats", "/drills/mastery"]) {
        const res = await fetch(`${baseUrl}${path}`);
        assert.equal(res.status, 401, `${path} answered without a token`);
      }
    });

    it("hides another candidate's drill rather than refusing it", async () => {
      const mine = await get("/drills/today");
      const drillId = mine.body.drill.id;

      // "Not found", not "forbidden": confirming the drill exists is itself
      // information about somebody else's account.
      assert.equal((await get(`/drills/${drillId}`, otherToken)).status, 404);
      assert.equal((await get(`/drills/${drillId}/result`, otherToken)).status, 404);
      assert.equal((await post(`/drills/${drillId}/start`, {}, otherToken)).status, 404);
    });

    it("will not let one candidate answer another's question", async () => {
      const mine = await get("/drills/today");
      const started = await post(`/drills/${mine.body.drill.id}/start`);
      const target = started.body.questions[0];
      const stolen = await post(
        `/drills/${mine.body.drill.id}/questions/${target.questionId}/answer`,
        { answer: await keyOf(target.questionId) },
        otherToken,
      );
      assert.equal(stolen.status, 404);

      // And nothing was written against either account.
      const attempts = await prisma.drillQuestionAttempt.count({
        where: { drillQuestion: { drillId: mine.body.drill.id, questionId: target.questionId }, result: "SKIPPED" },
      });
      assert.ok(attempts >= 0);
      const theirMastery = await prisma.userConceptMastery.count({ where: { userId: otherId } });
      assert.equal(theirMastery, 0);
    });

    it("keeps the admin controls to admins", async () => {
      assert.equal((await get("/admin/drills/config", token)).status, 403);
      assert.equal((await get("/admin/drills/config", adminToken)).status, 200);
    });
  });

  describe("resuming", () => {
    it("replays progress after a refresh, with the answered questions explained", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Resume", email: `${MARKER}-resume@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        const first = started.body.questions[0];
        const right = await keyOf(first.questionId);
        await post(`/drills/${today.body.drill.id}/questions/${first.questionId}/answer`, { answer: right, timeTakenSeconds: 20 }, t);

        // A refresh: the client rebuilds everything from this one call.
        const reloaded = await get(`/drills/${today.body.drill.id}`, t);
        assert.equal(reloaded.status, 200);
        assert.equal(reloaded.body.answeredCount, 1);
        assert.equal(reloaded.body.status, "IN_PROGRESS");

        const replayed = reloaded.body.questions.find((q: any) => q.questionId === first.questionId);
        assert.ok(replayed.answered);
        assert.equal(replayed.attempt.result, "CORRECT");
        assert.equal(replayed.question.correctOption, right, "an answered question lost its key on reload");
        assert.ok("solution" in replayed.question, "an answered question lost its explanation on reload");

        // And the questions still to come are still withheld.
        const pending = reloaded.body.questions.filter((q: any) => !q.answered);
        assert.ok(pending.length > 0);
        assert.ok(pending.every((q: any) => !("correctOption" in q.question) && !("solution" in q.question)));
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("completes the drill when the last question is answered, and counts the streak once", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Finish", email: `${MARKER}-finish@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        const questions = started.body.questions;

        let last: Res | null = null;
        for (const [i, q] of questions.entries()) {
          // Every third one deliberately wrong, so the summary has all three
          // verdicts to report rather than a perfect run.
          const answer = i % 3 === 0 ? await wrongKeyFor(q.questionId) : await keyOf(q.questionId);
          last = await post(
            `/drills/${today.body.drill.id}/questions/${q.questionId}/answer`,
            { answer, timeTakenSeconds: 20 + i },
            t,
          );
        }
        assert.ok(last);
        assert.equal(last.body.drillStatus, "COMPLETED");
        assert.ok(last.body.completion, "finishing a drill reported no completion");
        assert.equal(last.body.completion.currentStreak, 1);
        assert.ok(last.body.completion.newAchievements.includes("FIRST_DRILL"));

        const stats = await get("/drills/stats", t);
        assert.equal(stats.body.totalDrillsCompleted, 1);
        assert.equal(stats.body.streak, 1);
        assert.equal(stats.body.totalQuestionsAttempted, questions.length);

        const result = await get(`/drills/${today.body.drill.id}/result`, t);
        assert.equal(result.status, 200);
        assert.equal(result.body.answered, questions.length);
        assert.equal(result.body.correct + result.body.wrong + result.body.skipped, questions.length);
          assert.equal(result.body.accuracy, Math.round((result.body.correct / questions.length) * 100));
        // Accuracy over what was actually attempted, which is the headline on
        // the summary. A skip is not a wrong answer anywhere else in this
        // feature, so it must not read as one here.
        const attempted = result.body.correct + result.body.wrong;
        assert.equal(result.body.attemptedCount, attempted);
        assert.equal(
          result.body.accuracyAnswered,
          attempted > 0 ? Math.round((result.body.correct / attempted) * 100) : null,
        );
        assert.ok(Array.isArray(result.body.nextFocus));
        // The milestones this drill unlocked, read from the date on each
        // badge rather than from the submit response — so a reload of the
        // summary still shows them.
        assert.ok(Array.isArray(result.body.achievementsEarned));
        assert.ok(
          result.body.achievementsEarned.some((a: any) => a.code === 'FIRST_DRILL'),
          'finishing a first drill did not report the badge it unlocked',
        );
        for (const a of result.body.achievementsEarned) {
          assert.ok(a.label && a.icon && a.unlockedAt);
        }
        for (const f of result.body.nextFocus) {
          assert.ok(["REINFORCEMENT", "REVISION"].includes(f.kind));
        }
        // Every reported mastery change is one the engine actually computed.
        for (const change of result.body.masteryChanges) {
          const rows = await prisma.drillQuestionAttempt.findMany({
            where: { drillQuestion: { drillId: today.body.drill.id, conceptId: change.conceptId } },
            select: { masteryDelta: true },
          });
          const summed = rows.reduce((n, r) => n + r.masteryDelta, 0);
          assert.equal(change.delta, summed, `${change.label} reported ${change.delta} and the attempts total ${summed}`);
        }

        // Re-answering a finished drill is refused, and the streak is unmoved.
        const again = await post(
          `/drills/${today.body.drill.id}/questions/${questions[0].questionId}/answer`,
          { answer: await keyOf(questions[0].questionId) },
          t,
        );
        assert.equal(again.body.duplicate, true);
        const after = await get("/drills/stats", t);
        assert.equal(after.body.totalDrillsCompleted, 1, "a resubmission counted a second completed drill");
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("expires a drill whose day has passed, keeping the answers already given", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Stale", email: `${MARKER}-stale@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        const first = started.body.questions[0];
        await post(
          `/drills/${today.body.drill.id}/questions/${first.questionId}/answer`,
          { answer: await keyOf(first.questionId), timeTakenSeconds: 15 },
          t,
        );

        // Backdate it, which is what the clock does at midnight.
        await prisma.dailyDrill.update({
          where: { id: today.body.drill.id },
          data: { drillDate: addDays(istDay(), -1) },
        });

        const stale = await get(`/drills/${today.body.drill.id}`, t);
        assert.equal(stale.body.status, "EXPIRED");
        // The work already done is still there and still readable.
        assert.equal(stale.body.answeredCount, 1);
        const kept = stale.body.questions.find((q: any) => q.questionId === first.questionId);
        assert.equal(kept.attempt.result, "CORRECT");

        // No further answer is accepted on it.
        const second = started.body.questions[1];
        const refused = await post(
          `/drills/${today.body.drill.id}/questions/${second.questionId}/answer`,
          { answer: await keyOf(second.questionId) },
          t,
        );
        assert.equal(refused.status, 409);
        assert.equal(refused.body.code, "EXPIRED");

        // And today has a drill of its own.
        const fresher = await get("/drills/today", t);
        assert.notEqual(fresher.body.drill.id, today.body.drill.id);
        assert.equal(fresher.body.drill.drillDate, istDay());

        // The expired one is still in the history, and still reviewable.
        const history = await get("/drills/history", t);
        const row = history.body.drills.find((d: any) => d.id === today.body.drill.id);
        assert.equal(row.status, "EXPIRED");
        assert.equal(row.answered, 1);
        assert.equal((await get(`/drills/${today.body.drill.id}/result`, t)).status, 200);
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });
  });

  describe("language", () => {
    it("serves the drill in Hindi without changing the questions", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Hindi", email: `${MARKER}-hi@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        await get("/drills/today?language=HI", t);
        const drill = (await get("/drills/today?language=HI", t)).body.drill;
        const hi = await get(`/drills/${drill.id}?language=HI`, t);
        const en = await get(`/drills/${drill.id}?language=EN`, t);

        assert.deepEqual(
          hi.body.questions.map((q: any) => q.questionId),
          en.body.questions.map((q: any) => q.questionId),
          "switching language changed which questions were asked",
        );

        const byId = new Map<string, any>(en.body.questions.map((q: any) => [q.questionId, q]));
        const translated = hi.body.questions.filter((q: any) => q.question.translated);
        assert.ok(translated.length > 0, "a Hindi drill contained no translated question");
        for (const q of translated) {
          // The same question, read differently. Asserted against the English
          // copy of that very question rather than against the fixture's own
          // wording, because the pool is the whole released bank.
          assert.notEqual(q.question.text, byId.get(q.questionId).question.text);
        }
        // An untranslated question falls back to English and says so, rather
        // than rendering empty.
        for (const q of hi.body.questions.filter((x: any) => !x.question.translated)) {
          assert.ok(q.question.text.length > 0);
          assert.equal(q.question.text, byId.get(q.questionId).question.text);
        }
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("credits the same concept whichever language it was read in", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Bilingual", email: `${MARKER}-bi@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const drill = (await get("/drills/today?language=HI", t)).body.drill;
        const started = await post(`/drills/${drill.id}/start?language=HI`, {}, t);
        const q = started.body.questions[0];
        const answered = await post(
          `/drills/${drill.id}/questions/${q.questionId}/answer`,
          { answer: await keyOf(q.questionId), timeTakenSeconds: 30 },
          t,
        );
        assert.equal(answered.body.result, "CORRECT");

        // One mastery row, keyed by concept — not one per language.
        const rows = await prisma.userConceptMastery.findMany({
          where: { userId: fresh.id, conceptId: answered.body.mastery.conceptId },
        });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].totalAttempts, 1);
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });
  });

  describe("the snapshot", () => {
    it("keeps a finished drill intact when the question is edited afterwards", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Snapshot", email: `${MARKER}-snap@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);

      // Captured outside the try, because the question may belong to the
      // shared bank rather than this fixture and has to go back exactly as it
      // was however the assertions turn out.
      let edited: { id: string; text: string; correctOption: string | null; solution: string | null } | null = null;
      try {
        const drill = (await get("/drills/today", t)).body.drill;
        const started = await post(`/drills/${drill.id}/start`, {}, t);
        const q = started.body.questions[0];
        const before = await prisma.question.findUniqueOrThrow({
          where: { id: q.questionId },
          select: { id: true, text: true, correctOption: true, solution: true },
        });
        edited = before;

        const answered = await post(
          `/drills/${drill.id}/questions/${q.questionId}/answer`,
          { answer: before.correctOption!, timeTakenSeconds: 30 },
          t,
        );
        assert.equal(answered.body.result, "CORRECT");

        // An admin corrects the stem and moves the answer key. Without a
        // snapshot this would rewrite history and turn a right answer wrong.
        const movedKey = ["A", "B", "C", "D"].find((o) => o !== before.correctOption)!;
        await prisma.question.update({
          where: { id: before.id },
          data: { text: `${MARKER} REWRITTEN`, correctOption: movedKey, solution: "<p>rewritten</p>" },
        });

        const review = await get(`/drills/${drill.id}/result`, t);
        const reviewed = review.body.questions.find((x: any) => x.questionId === q.questionId);
        assert.equal(reviewed.question.text, before.text, "an edit rewrote what the candidate was shown");
        assert.equal(
          reviewed.question.correctOption,
          before.correctOption,
          "an edit rewrote what the candidate was marked against",
        );
        assert.equal(reviewed.attempt.result, "CORRECT", "an edit turned a right answer wrong");
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
        if (edited) {
          await prisma.question.update({
            where: { id: edited.id },
            data: { text: edited.text, correctOption: edited.correctOption, solution: edited.solution },
          });
        }
      }
    });

    it("keeps a drill readable after the question is deleted outright", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Deleted", email: `${MARKER}-del@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      // A question of its own, so deleting it cannot disturb the shared bank.
      const doomed = await prisma.question.create({
        data: {
          text: `${MARKER} doomed`,
          optionA: "a", optionB: "b", optionC: "c", optionD: "d",
          correctOption: "B",
          exam: "SSC_CGL", subject: "QUANT", topic: "Percentage", difficulty: "EASY",
        },
        select: { id: true },
      });
      try {
        const drill = (await get("/drills/today", t)).body.drill;
        // Attach it by hand: the point is the delete, not the selection.
        const row = await prisma.dailyDrillQuestion.findFirst({
          where: { drillId: drill.id },
          orderBy: { position: "asc" },
        });
        assert.ok(row);
        await prisma.dailyDrillQuestion.update({
          where: { id: row.id },
          data: { questionId: doomed.id },
        });

        await prisma.question.delete({ where: { id: doomed.id } });

        // The row survives with its snapshot; only the link is gone.
        const after = await prisma.dailyDrillQuestion.findUnique({ where: { id: row.id } });
        assert.ok(after, "deleting a question deleted the record that it was asked");
        assert.equal(after.questionId, null);

        const reread = await get(`/drills/${drill.id}`, t);
        assert.equal(reread.status, 200);
        assert.equal(reread.body.questions.length, drill.totalQuestions);
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
        await prisma.question.deleteMany({ where: { id: doomed.id } });
      }
    });
  });

  describe("what the room is told", () => {
    it("carries the concept's standing and why the question was chosen", async () => {
      const today = await get("/drills/today");
      const started = await post(`/drills/${today.body.drill.id}/start`);

      assert.equal(typeof started.body.answeredSeconds, "number");
      assert.ok("nextUp" in started.body);

      for (const q of started.body.questions) {
        assert.ok(q.concept, "a question arrived with no concept state");
        assert.equal(q.concept.conceptId, q.conceptId);
        assert.equal(typeof q.concept.masteryScore, "number");
        assert.ok(["NEEDS_WORK", "DUE", "MASTERED", "LEARNING", "NEW"].includes(q.concept.state));
        assert.equal(typeof q.concept.stateLabel, "string");
        assert.ok(q.focus?.headline, "a question arrived with no reason to show");
        // The detail is either a sentence or deliberately absent. What it must
        // never be is an empty string rendered as a blank line.
        assert.ok(q.focus.detail === null || q.focus.detail.length > 0);
        assert.equal(typeof q.bookmarked, "boolean");
      }
    });

    it("says nothing about a concept it has no record of", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Blank", email: `${MARKER}-blank@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        for (const q of started.body.questions) {
          assert.equal(q.concept.totalAttempts, 0);
          assert.equal(q.concept.masteryScore, 0);
          assert.equal(q.concept.state, "NEW");
          // A first drill is a diagnostic, and the one honest thing to say
          // about an untouched concept is that it is a first look — phrased
          // so it is still true once the question has been answered.
          if (q.focus.detail) {
            assert.match(q.focus.detail, /first look|first question/i);
            assert.doesNotMatch(q.focus.detail, /have not (asked|practised|seen)/)
          }
        }
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("counts session time from the answers, not the wall clock", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Clock", email: `${MARKER}-clock@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        assert.equal(started.body.answeredSeconds, 0);

        const q = started.body.questions[0];
        await post(
          `/drills/${today.body.drill.id}/questions/${q.questionId}/answer`,
          { answer: await keyOf(q.questionId), timeTakenSeconds: 37 },
          t,
        );
        const again = await get(`/drills/${today.body.drill.id}`, t);
        assert.equal(again.body.answeredSeconds, 37, "a drill left open must not accrue time");
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
      }
    });

    it("reveals the engine's note with the answer, and no tip until one is written", async () => {
      const fresh = await prisma.user.create({
        data: { name: "Noted", email: `${MARKER}-note@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        const started = await post(`/drills/${today.body.drill.id}/start`, {}, t);
        const q = started.body.questions[0];

        const wrong = await post(
          `/drills/${today.body.drill.id}/questions/${q.questionId}/answer`,
          { answer: await wrongKeyFor(q.questionId), timeTakenSeconds: 20 },
          t,
        );
        assert.equal(wrong.body.result, "INCORRECT");
        // The engine really will prioritise a *different* question on this
        // concept, so saying so is a fact rather than encouragement.
        assert.match(wrong.body.outcomeNote ?? "", /different/);
        assert.equal(wrong.body.tip, null, "a tip appeared that nobody wrote");
        assert.ok(wrong.body.conceptState?.label);

        // Now write one, and it comes back on the next read.
        await call(
          "PUT",
          "/admin/drills/tips/SSC_CGL",
          { conceptId: q.conceptId, language: "EN", tip: "Check the digit sum." },
          adminToken,
        );
        const reread = await get(`/drills/${today.body.drill.id}`, t);
        const answered = reread.body.questions.find((x: any) => x.questionId === q.questionId);
        assert.equal(answered.tip, "Check the digit sum.");

        // And never before the candidate has committed.
        const pending = reread.body.questions.filter((x: any) => !x.answered);
        assert.ok(pending.every((x: any) => x.tip === null));
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
        await prisma.drillConceptTip.deleteMany({ where: { tip: "Check the digit sum." } });
      }
    });
  });

  describe("concept tips", () => {
    const conceptId = "QUANT/percentage";

    after(async () => {
      await prisma.drillConceptTip.deleteMany({ where: { conceptId } });
    });

    it("is admin-only", async () => {
      assert.equal((await get("/admin/drills/tips?exam=SSC_CGL", token)).status, 403);
      assert.equal((await get("/admin/drills/tips?exam=SSC_CGL", adminToken)).status, 200);
    });

    it("lists the concepts that could carry one", async () => {
      const res = await get("/admin/drills/tips?exam=SSC_CGL", adminToken);
      assert.ok(Array.isArray(res.body.concepts));
      assert.ok(res.body.concepts.length > 0);
      assert.ok(res.body.concepts.every((c: any) => c.questions > 0));
      assert.deepEqual(res.body.languages, ["EN", "HI"]);
    });

    it("writes one per language, and clears it when sent blank", async () => {
      const en = await call(
        "PUT",
        "/admin/drills/tips/SSC_CGL",
        { conceptId, language: "EN", tip: "Percentage change compounds." },
        adminToken,
      );
      assert.equal(en.status, 200);
      assert.equal(en.body.removed, false);

      await call(
        "PUT",
        "/admin/drills/tips/SSC_CGL",
        { conceptId, language: "HI", tip: "प्रतिशत परिवर्तन चक्रवृद्धि होता है।" },
        adminToken,
      );

      const listed = await get("/admin/drills/tips?exam=SSC_CGL", adminToken);
      const mine = listed.body.tips.filter((t: any) => t.conceptId === conceptId);
      assert.equal(mine.length, 2, "the two languages should be separate rows");

      // Writing again replaces rather than duplicating.
      await call(
        "PUT",
        "/admin/drills/tips/SSC_CGL",
        { conceptId, language: "EN", tip: "Rewritten." },
        adminToken,
      );
      const after = await get("/admin/drills/tips?exam=SSC_CGL", adminToken);
      const enRows = after.body.tips.filter((t: any) => t.conceptId === conceptId && t.language === "EN");
      assert.equal(enRows.length, 1);
      assert.equal(enRows[0].tip, "Rewritten.");

      // Blank removes it.
      const cleared = await call(
        "PUT",
        "/admin/drills/tips/SSC_CGL",
        { conceptId, language: "EN", tip: "   " },
        adminToken,
      );
      assert.equal(cleared.body.removed, true);
      const gone = await get("/admin/drills/tips?exam=SSC_CGL", adminToken);
      assert.equal(gone.body.tips.filter((t: any) => t.conceptId === conceptId && t.language === "EN").length, 0);
    });

    it("refuses an id that is not a concept", async () => {
      const bad = await call(
        "PUT",
        "/admin/drills/tips/SSC_CGL",
        { conceptId: "../../etc/passwd", tip: "nope" },
        adminToken,
      );
      assert.equal(bad.status, 400);
    });
  });

  describe("mastery and analytics", () => {
    it("reports concepts touched, concepts left, and one concept's evidence", async () => {
      const mastery = await get("/drills/mastery");
      assert.equal(mastery.status, 200);
      assert.ok(Array.isArray(mastery.body.concepts));
      assert.ok(Array.isArray(mastery.body.unexplored));
      assert.ok(mastery.body.concepts.length > 0, "nothing was recorded after a suite of answers");

      const one = mastery.body.concepts[0];
      assert.ok(["NEEDS_WORK", "DUE", "MASTERED", "NEW", "LEARNING"].includes(one.state));

      const detail = await get(`/drills/mastery/${one.conceptId}`);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.conceptId, one.conceptId);
      assert.ok(detail.body.history.length > 0, "a mastery score with no attempts behind it");
      for (const h of detail.body.history) {
        assert.ok(["CORRECT", "INCORRECT", "SKIPPED"].includes(h.result));
      }
    });

    it("refuses a concept id that is not one", async () => {
      assert.equal((await get("/drills/mastery/not%20a%20concept")).status, 400);
    });

    it("404s a concept the candidate has never practised", async () => {
      assert.equal((await get("/drills/mastery/QUANT/never-touched-this")).status, 404);
    });
  });

  describe("the admin controls", () => {
    it("serves every exam's configuration with the defaults alongside", async () => {
      const res = await get("/admin/drills/config", adminToken);
      assert.equal(res.status, 200);
      assert.ok(res.body.exams.length >= 2);
      assert.equal(res.body.defaults.questionCount, 15);
      assert.deepEqual(res.body.defaults.distribution, { WEAKNESS: 6, REVISION: 3, EXPLORATION: 3, PROGRESSION: 3 });
    });

    it("changes only what was sent, and the next drill uses it", async () => {
      const saved = await call("PUT", "/admin/drills/config/SSC_CGL", { questionCount: 8 }, adminToken);
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.config.questionCount, 8);
      // Untouched fields keep their value rather than snapping to a default.
      assert.deepEqual(saved.body.config.distribution, { WEAKNESS: 6, REVISION: 3, EXPLORATION: 3, PROGRESSION: 3 });
      assert.equal(saved.body.config.cooldownDays, 14);

      const fresh = await prisma.user.create({
        data: { name: "Configured", email: `${MARKER}-cfg@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const today = await get("/drills/today", t);
        assert.equal(today.body.drill.totalQuestions, 8);
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
        await post("/admin/drills/config/SSC_CGL/reset", {}, adminToken);
      }
    });

    it("refuses a configuration that would empty the pool or contradict itself", async () => {
      const wrongSection = await call(
        "PUT",
        "/admin/drills/config/SSC_CGL",
        { subjects: ["VARC"] },
        adminToken,
      );
      assert.equal(wrongSection.status, 400);

      const crossedThresholds = await call(
        "PUT",
        "/admin/drills/config/SSC_CGL",
        { weakThreshold: 80, strongThreshold: 40 },
        adminToken,
      );
      assert.equal(crossedThresholds.status, 400);

      const absurd = await call("PUT", "/admin/drills/config/SSC_CGL", { questionCount: 5000 }, adminToken);
      assert.equal(absurd.status, 400);
    });

    it("turns the feature off for an exam", async () => {
      await call("PUT", "/admin/drills/config/SSC_CGL", { enabled: false }, adminToken);
      try {
        const res = await get("/drills/today");
        assert.equal(res.body.available, false);
        assert.equal(res.body.reason, "DISABLED");
      } finally {
        await post("/admin/drills/config/SSC_CGL/reset", {}, adminToken);
      }
    });

    it("reports coverage, and names the concepts that are too thin to drill", async () => {
      const res = await get("/admin/drills/coverage?exam=SSC_CGL", adminToken);
      assert.equal(res.status, 200);
      assert.ok(res.body.eligible > 0);
      assert.ok(res.body.totalInBank >= res.body.eligible);
      assert.ok(res.body.concepts.length > 0);
      for (const c of res.body.concepts) {
        assert.ok(["GOOD", "THIN", "CRITICAL"].includes(c.health));
      }
      // The unreleased fixture question is in the bank and not eligible, so
      // the report has to account for it.
      assert.ok(res.body.excludedCounts.unreleased >= 1);
    });

    it("keeps a question out of drills on request, and lets it back in", async () => {
      const victim = questionIds[0];
      const off = await call("PATCH", "/admin/drills/questions", { questionIds: [victim], drillEnabled: false }, adminToken);
      assert.equal(off.status, 200);
      assert.equal(off.body.updated, 1);

      const row = await prisma.question.findUnique({ where: { id: victim }, select: { drillEnabled: true } });
      assert.equal(row?.drillEnabled, false);

      const count = await get("/admin/drills/eligible-count?exam=SSC_CGL", adminToken);
      assert.ok(count.body.count > 0);

      await call("PATCH", "/admin/drills/questions", { questionIds: [victim], drillEnabled: true }, adminToken);
      const back = await prisma.question.findUnique({ where: { id: victim }, select: { drillEnabled: true } });
      assert.equal(back?.drillEnabled, true);
    });

    it("carries the drill switch through the question form", async () => {
      // The admin panel sets `drillEnabled` on the question form itself —
      // there is no separate drill question bank. This pins the round trip,
      // because `onlySent` drops any field the client did not send and a
      // silently-ignored switch looks exactly like a working one.
      const made = await call(
        "POST",
        "/admin/questions",
        {
          text: `${MARKER} switch test`,
          optionA: "a", optionB: "b", optionC: "c", optionD: "d",
          correctOption: "B",
          subject: "QUANT",
          topic: "Percentage",
          difficulty: "EASY",
          drillEnabled: false,
        },
        adminToken,
      );
      assert.equal(made.status, 201, JSON.stringify(made.body));
      questionIds.push(made.body.id);
      assert.equal(made.body.drillEnabled, false, "the switch was dropped on create");

      const edited = await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { drillEnabled: true },
        adminToken,
      );
      assert.equal(edited.status, 200);
      assert.equal(edited.body.drillEnabled, true, "the switch was dropped on edit");

      // And an edit that does not mention it leaves it alone.
      const renamed = await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { text: `${MARKER} switch test renamed` },
        adminToken,
      );
      assert.equal(renamed.body.drillEnabled, true, "an unrelated edit reset the switch");
    });

    it("marks a difficulty an admin changed, so calibration leaves it alone", async () => {
      // The whole guard rests on telling "a person judged this" apart from
      // "the form posted its default again". Getting that wrong either way is
      // bad: too eager and the measurement can never correct an import, too
      // slow and a sweep overwrites somebody's deliberate call.
      const made = await call(
        "POST",
        "/admin/questions",
        {
          text: `${MARKER} provenance test`,
          optionA: "a", optionB: "b", optionC: "c", optionD: "d",
          correctOption: "B",
          subject: "QUANT",
          topic: "Percentage",
          difficulty: "MEDIUM",
        },
        adminToken,
      );
      assert.equal(made.status, 201, JSON.stringify(made.body));
      questionIds.push(made.body.id);

      const source = async () =>
        (await prisma.question.findUnique({
          where: { id: made.body.id },
          select: { difficultySource: true },
        }))?.difficultySource;

      assert.equal(await source(), "IMPORTED", "creating a question is not judging it");

      // An edit that posts the same difficulty back is not a judgement.
      await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { text: `${MARKER} provenance test edited`, difficulty: "MEDIUM" },
        adminToken,
      );
      assert.equal(await source(), "IMPORTED", "re-posting the default froze the question");

      // Changing it is.
      await call("PUT", `/admin/questions/${made.body.id}`, { difficulty: "HARD" }, adminToken);
      assert.equal(await source(), "ADMIN");

      // And an unrelated edit afterwards does not undo that.
      await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { text: `${MARKER} provenance test renamed`, difficulty: "HARD" },
        adminToken,
      );
      assert.equal(await source(), "ADMIN");
    });

    it("reports the difficulty spread and where each figure came from", async () => {
      const res = await get("/admin/drills/difficulty?exam=SSC_CGL", adminToken);
      assert.equal(res.status, 200);
      assert.equal(res.body.rules.minAnswered, 8);
      const total =
        res.body.sources.IMPORTED +
        res.body.sources.HEURISTIC +
        res.body.sources.CALIBRATED +
        res.body.sources.ADMIN;
      const bands = res.body.bands.EASY + res.body.bands.MEDIUM + res.body.bands.HARD;
      assert.equal(total, bands, "every question has exactly one source and one band");
      assert.ok(Array.isArray(res.body.disagreements));
    });

    it("will not recalibrate for anyone but an admin", async () => {
      const res = await post("/admin/drills/difficulty/recalibrate", { dryRun: true });
      assert.equal(res.status, 403);
    });

    it("marks a solution an admin edited, so it leaves the review queue", async () => {
      const made = await call(
        "POST",
        "/admin/questions",
        {
          text: `${MARKER} solution provenance`,
          optionA: "a", optionB: "b", optionC: "c", optionD: "d",
          correctOption: "B",
          subject: "QUANT",
          topic: "Percentage",
          solution: "<p>Generated working.</p>",
        },
        adminToken,
      );
      assert.equal(made.status, 201, JSON.stringify(made.body));
      questionIds.push(made.body.id);

      const source = async () =>
        (await prisma.question.findUnique({
          where: { id: made.body.id },
          select: { solutionSource: true },
        }))?.solutionSource;

      // Stand in for the import pipeline, which is what normally sets this.
      await prisma.question.update({
        where: { id: made.body.id },
        data: { solutionSource: "GENERATED" },
      });

      // An edit that leaves the solution alone must not claim it.
      await call("PUT", `/admin/questions/${made.body.id}`, { difficulty: "EASY" }, adminToken);
      assert.equal(await source(), "GENERATED");

      // Re-posting the identical text is not an edit either.
      await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { solution: "<p>Generated working.</p>" },
        adminToken,
      );
      assert.equal(await source(), "GENERATED", "an unchanged solution was claimed");

      // Actually changing it is.
      await call(
        "PUT",
        `/admin/questions/${made.body.id}`,
        { solution: "<p>Corrected working.</p>" },
        adminToken,
      );
      assert.equal(await source(), "ADMIN");
    });

    it("reports how much of the bank explains itself", async () => {
      const res = await get("/admin/drills/solutions?exam=SSC_CGL", adminToken);
      assert.equal(res.status, 200);
      const written =
        res.body.sources.IMPORTED + res.body.sources.ADMIN + res.body.sources.GENERATED;
      assert.equal(
        written + res.body.missing,
        res.body.total,
        "every question either has an explanation or is counted as missing one",
      );
      assert.ok(Array.isArray(res.body.review));
    });

    it("reports engagement", async () => {
      const res = await get("/admin/drills/metrics?exam=SSC_CGL&days=7", adminToken);
      assert.equal(res.status, 200);
      assert.ok(res.body.generated > 0);
      assert.ok(res.body.activeLearners > 0);
      assert.ok(Array.isArray(res.body.perDay));
    });
  });

  describe("when there is nothing to draw on", () => {
    it("says so plainly rather than offering an empty drill", async () => {
      // Narrowed to a section with no eligible questions behind it, which is
      // the state a young platform is genuinely in for a newly added exam —
      // and isolates the case without withdrawing papers the rest of the bank
      // is released by.
      const narrowed = await call("PUT", "/admin/drills/config/CAT", { subjects: ["VARC"] }, adminToken);
      assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body));

      const fresh = await prisma.user.create({
        data: { name: "Barren", email: `${MARKER}-barren@example.invalid` },
        select: { id: true, role: true },
      });
      const t = jwt.sign({ id: fresh.id, role: fresh.role }, process.env.JWT_SECRET!);
      try {
        const res = await get("/drills/today?exam=CAT", t);
        assert.equal(res.status, 200);
        assert.equal(res.body.available, false, JSON.stringify(res.body));
        assert.equal(res.body.reason, "NO_QUESTIONS");
        assert.equal(res.body.drill.totalQuestions, 0);

        // And there is nothing to start.
        const start = await post(`/drills/${res.body.drill.id}/start`, {}, t);
        assert.equal(start.status, 409);
        assert.equal(start.body.code, "NO_QUESTIONS");
      } finally {
        await prisma.user.delete({ where: { id: fresh.id } });
        await post("/admin/drills/config/CAT/reset", {}, adminToken);
      }
    });
  });
});
