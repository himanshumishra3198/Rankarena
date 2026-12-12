/**
 * The skill tree over HTTP, against a real database.
 *
 * What the pure tests cannot cover: that the map holds every concept the
 * bank can teach rather than only the ones the candidate has touched, that
 * the two exams keep separate progress, and that coverage counts questions
 * the candidate met on a paper rather than only ones they answered.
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
import skillTreeRoutes from "../src/routes/skillTree";
import { bustDrillPool } from "../src/lib/drills/pool";

const MARKER = `tree-${randomUUID()}`;

let server: Server;
let baseUrl = "";
let token = "";
let userId = "";
let contestId = "";
const questionIds: string[] = [];
/** Questions on the paper the candidate sat, by the role each plays. */
const sat: Record<string, string> = {};

async function get(path: string) {
  const res = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const TOPIC_A = "Percentage";
const TOPIC_B = "Ratio, Proportion & Partnership";

async function makeQuestion(label: string, topic: string) {
  const q = await prisma.question.create({
    data: {
      text: `${MARKER} ${label}`,
      optionA: "a", optionB: "b", optionC: "c", optionD: "d",
      correctOption: "B",
      solution: `<p>${MARKER}</p>`,
      exam: "SSC_CGL", subject: "QUANT", topic, difficulty: "MEDIUM",
    },
    select: { id: true },
  });
  questionIds.push(q.id);
  return q.id;
}

function conceptIn(body: any, topic: string) {
  for (const s of body.sections as any[]) {
    const hit = (s.concepts as any[]).find((c) => c.topic === topic);
    if (hit) return hit;
  }
  return null;
}

describe("the skill tree", () => {
  before(async () => {
    assert.ok(process.env.DATABASE_URL && process.env.JWT_SECRET);
    const app = express();
    app.use(express.json());
    app.use("/skill-tree", skillTreeRoutes);
    server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const me = await prisma.user.create({
      data: { name: "Tree", email: `${MARKER}@example.invalid` },
      select: { id: true, role: true },
    });
    userId = me.id;
    token = jwt.sign({ id: me.id, role: me.role }, process.env.JWT_SECRET!);

    // Four questions on one concept, so coverage has something to be a
    // fraction of; two on another that is never attempted.
    sat.answered = await makeQuestion("answered percentage", TOPIC_A);
    sat.skipped = await makeQuestion("skipped percentage", TOPIC_A);
    await makeQuestion("unseen percentage 1", TOPIC_A);
    await makeQuestion("unseen percentage 2", TOPIC_A);
    await makeQuestion("untouched ratio 1", TOPIC_B);
    await makeQuestion("untouched ratio 2", TOPIC_B);

    const contest = await prisma.contest.create({
      data: {
        title: `${MARKER} ended`, startTime: new Date(Date.now() - 7 * 86_400_000),
        durationMinutes: 60, status: "ENDED", exam: "SSC_CGL",
      },
      select: { id: true },
    });
    contestId = contest.id;
    await prisma.contestQuestion.createMany({
      data: questionIds.map((questionId, i) => ({ contestId, questionId, displayOrder: i + 1 })),
    });

    // The candidate sat the paper and answered one of the four, skipping
    // the rest. All six were on the paper, so all six were *seen*.
    await prisma.participation.create({
      data: {
        userId, contestId, submittedAt: new Date(), score: 0,
        answers: { [sat.answered]: "B" },
      },
    });

    await bustDrillPool();
  });

  after(async () => {
    await prisma.participation.deleteMany({ where: { contestId } });
    await prisma.contestQuestion.deleteMany({ where: { contestId } });
    await prisma.contest.deleteMany({ where: { id: contestId } });
    await prisma.userConceptMastery.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.question.deleteMany({ where: { id: { in: questionIds } } });
    await bustDrillPool();
    server?.close();
    await prisma.$disconnect();
    await redis.quit().catch(() => {});
  });

  it("is a map of the syllabus, not a history of what was touched", async () => {
    const res = await get("/skill-tree?exam=SSC_CGL");
    assert.equal(res.status, 200);
    // The ratio concept has never been attempted and must still appear.
    const untouched = conceptIn(res.body, TOPIC_B);
    assert.ok(untouched, "a concept with no attempts is missing from the map");
    assert.equal(untouched.state, "NOT_ASSESSED");
    assert.equal(untouched.confidence, "NONE");
    assert.ok(untouched.questionsAvailable >= 2);
  });

  it("counts a question as seen because it was on the paper, not because it was answered", async () => {
    // The candidate answered one of the four percentage questions and left
    // the other sat one blank. Both were in front of them.
    const res = await get("/skill-tree?exam=SSC_CGL");
    const c = conceptIn(res.body, TOPIC_A);
    assert.ok(c);
    assert.ok(c.questionsSeen >= 2, `expected the skipped question to count, saw ${c.questionsSeen}`);
    assert.ok(c.coverage !== null && c.coverage > 0);
  });

  it("reports coverage apart from mastery", async () => {
    const res = await get("/skill-tree?exam=SSC_CGL");
    const c = conceptIn(res.body, TOPIC_A);
    // Nothing has been drilled, so there is no mastery at all — and yet
    // part of the concept has been met. The two figures are independent.
    assert.equal(c.attempts, 0);
    assert.equal(c.masteryScore, 0);
    assert.ok(c.coverage > 0, "coverage must not be tied to having a mastery row");
  });

  it("keeps the two examinations apart", async () => {
    // The roadmap's acceptance criterion: switching exam must not reset
    // progress, which means the two trees are built from different rows.
    const ssc = await get("/skill-tree?exam=SSC_CGL");
    const cat = await get("/skill-tree?exam=CAT");
    assert.equal(cat.status, 200);
    assert.equal(ssc.body.exam, "SSC_CGL");
    assert.equal(cat.body.exam, "CAT");
    assert.ok(!conceptIn(cat.body, TOPIC_A), "an SSC concept leaked into the CAT tree");
  });

  it("agrees with itself: the section figures are the nodes added up", async () => {
    const res = await get("/skill-tree?exam=SSC_CGL");
    for (const s of res.body.sections as any[]) {
      assert.equal(s.summary.total, s.concepts.length);
      assert.equal(
        s.summary.questionsSeen,
        s.concepts.reduce((n: number, c: any) => n + c.questionsSeen, 0),
      );
      assert.equal(
        s.summary.mastered,
        s.concepts.filter((c: any) => c.state === "MASTERED").length,
      );
    }
    const allNodes = (res.body.sections as any[]).flatMap((s) => s.concepts);
    assert.equal(res.body.overall.concepts, allNodes.length);
  });

  it("opens on what needs doing", async () => {
    // Within a section, unassessed and weak concepts come before strong
    // ones — a map that opened alphabetically would bury the point.
    const res = await get("/skill-tree?exam=SSC_CGL");
    const ORDER = ["NOT_ASSESSED", "LEARNING", "DEVELOPING", "PROFICIENT", "MASTERED"];
    for (const s of res.body.sections as any[]) {
      const ranks = (s.concepts as any[])
        .filter((c) => !c.revisionDue)
        .map((c) => ORDER.indexOf(c.state));
      for (let i = 1; i < ranks.length; i++) {
        assert.ok(ranks[i] >= ranks[i - 1], `section ${s.subject} is out of order`);
      }
    }
  });

  it("refuses an anonymous caller", async () => {
    const res = await fetch(`${baseUrl}/skill-tree`);
    assert.equal(res.status, 401);
  });
});
