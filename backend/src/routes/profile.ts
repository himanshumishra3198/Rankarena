import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { verifyUnsubscribeToken } from "../lib/unsubscribe";
import { z } from "zod";
import { settleEndedContests } from "../lib/settleContest";
import { placingFor } from "../lib/ladder";
import { judge } from "../lib/answers";
import type { Exam, QuestionType, Subject } from "../generated/prisma/enums";

const router = Router();

/** Days back from `now`, as calendar day strings. */
function daysBack(now: Date, from: number, to: number): string[] {
  const out: string[] = [];
  for (let i = from; i < to; i++) {
    out.push(new Date(now.getTime() - i * 86_400_000).toISOString().split("T")[0]);
  }
  return out;
}

export interface WeeklyWindow {
  solved: number;
  /** Days with at least one answer. Not days logged in. */
  days: number;
  /** Percent correct over answered questions, or null when nothing was answered. */
  accuracy: number | null;
  prevSolved: number;
  prevAccuracy: number | null;
}

/** The last 7 days and the 7 before, from a per-day verdict tally. */
export function weeklyWindow(
  byDay: Record<string, { correct: number; wrong: number; skipped: number }>,
  now: Date,
): WeeklyWindow {
  function sum(days: string[]) {
    let correct = 0, answered = 0, solved = 0, active = 0;
    for (const d of days) {
      const row = byDay[d];
      if (!row) continue;
      const seen = row.correct + row.wrong;
      // Answered only — the same definition as the lifetime `totalSolved`
      // beside it on the homepage. Counting skips here made the two
      // disagree loudly: a candidate who had answered 34 questions in their
      // life was told they had answered 175 of them this week, because 163
      // questions sat unanswered on papers they had opened.
      solved += seen;
      correct += row.correct;
      answered += seen;
      // A day counts as training if anything was *answered* on it. Opening
      // a paper and skipping every question is not a day's work.
      if (seen > 0) active++;
    }
    return {
      solved,
      days: active,
      accuracy: answered > 0 ? Math.round((correct / answered) * 100) : null,
    };
  }
  const recent = sum(daysBack(now, 0, 7));
  const previous = sum(daysBack(now, 7, 14));
  return {
    solved: recent.solved,
    days: recent.days,
    accuracy: recent.accuracy,
    prevSolved: previous.solved,
    prevAccuracy: previous.accuracy,
  };
}

async function buildProfileData(userId: string) {
  // The profile is where a stale rating is noticed, so settle anything
  // overdue before reading it rather than showing 1500 and an empty graph
  // until someone happens to open a contest result. Throttled, and a no-op
  // once everything overdue is marked ENDED.
  await settleEndedContests();

  const [user, ratingHistory, participations, mockAttempts, drills] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, role: true, rating: true, createdAt: true, contestEmails: true, preferredExam: true },
    }),
    prisma.ratingHistory.findMany({
      where: { userId },
      include: { contest: { select: { title: true, startTime: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.participation.findMany({
      where: { userId, submittedAt: { not: null } },
      select: { contestId: true, submittedAt: true, answers: true },
      orderBy: { submittedAt: "asc" },
    }),
    prisma.mockAttempt.findMany({
      where: { userId, submittedAt: { not: null } },
      select: {
        submittedAt: true, correctCount: true, wrongCount: true,
        mockTestId: true, answers: true,
      },
    }),
    // Drills count as problem-solving too. They were missing here, which is
    // why a candidate who drilled every morning and sat no paper was told
    // their streak was zero on a page whose main action is the drill.
    prisma.dailyDrill.findMany({
      where: { userId, status: { in: ["IN_PROGRESS", "COMPLETED"] } },
      select: { drillDate: true, questions: { select: { attempt: { select: { result: true } } } } },
    }),
  ]);

  if (!user) return null;

  // Heatmap: date → number of problems solved that day, across contests,
  // mocks and drills. A day only appears if at least one problem was actually
  // attempted, so it reflects a problem-solving streak, not just tests taken.
  // All three sources feed it, because the streak beside the homepage's drill
  // button has to count the drills.
  const heatmap: Record<string, number> = {};
  let totalSolved = 0;
  for (const p of participations) {
    const answered = Object.keys((p.answers as Record<string, string>) ?? {}).length;
    if (answered <= 0) continue;
    const date = p.submittedAt!.toISOString().split("T")[0];
    heatmap[date] = (heatmap[date] ?? 0) + answered;
    totalSolved += answered;
  }
  for (const a of mockAttempts) {
    const solved = a.correctCount + a.wrongCount;
    if (solved <= 0) continue;
    const date = a.submittedAt!.toISOString().split("T")[0];
    heatmap[date] = (heatmap[date] ?? 0) + solved;
    totalSolved += solved;
  }
  // `drillDate` is already the local calendar day the drill belongs to, which
  // is the day to credit — not the timestamp of the last answer, which can
  // land after midnight and break an otherwise unbroken run.
  let drillSolved = 0;
  for (const d of drills) {
    const answered = d.questions.filter(q => q.attempt !== null).length;
    if (answered <= 0) continue;
    heatmap[d.drillDate] = (heatmap[d.drillDate] ?? 0) + answered;
    totalSolved += answered;
    drillSolved += answered;
  }

  // ── Accuracy, by subject and by topic ──────────────────────────────────
  //
  // Walks contests and mocks together. It used to count contests only, which
  // meant the subject bars ignored every mock a candidate had ever sat while
  // the heatmap right above them counted those same questions — two numbers
  // on one page disagreeing about the same work.
  //
  // Topic is the level the answer actually lives at. `subject` is four
  // buckets, so "61% at Quant" says nothing you can act on; topics/lib has 49
  // entries, and knowing you are 32% on Simple & Compound Interest tells you
  // what to open next. Questions with no topic tag are counted in the subject
  // totals and skipped for topics — an "Untagged" row is not a study plan.
  /**
   * Verdicts by calendar day, which is what the homepage's weekly view is
   * built from. Same verdicts as `subjectStats` — one marker, one definition
   * of correct — just bucketed by when rather than by what.
   */
  const byDay: Record<string, { correct: number; wrong: number; skipped: number }> = {};
  function onDay(day: string | null, verdict: "correct" | "wrong" | "skipped") {
    if (!day) return;
    (byDay[day] ??= { correct: 0, wrong: 0, skipped: 0 })[verdict]++;
  }

  const subjectStats: Record<string, { correct: number; wrong: number; skipped: number }> = {};
  const topicStats: Record<string, { subject: string; correct: number; wrong: number; skipped: number }> = {};
  let totalCorrect = 0, totalWrong = 0, totalSkipped = 0;

  type QMeta = {
    subject: Subject;
    topic: string | null;
    questionType: QuestionType;
    exam: Exam;
    correctOption: string | null;
    answerConfig: unknown;
  };

  // Verdicts come from the shared marker, not a comparison here, so that a
  // multiple-select or type-in answer counts the same way on a profile as it
  // did when the paper was scored.
  function record(meta: QMeta, given: unknown, day: string | null = null) {
    const { answered, correct } = judge(meta, given);
    const verdict = !answered ? "skipped" : correct ? "correct" : "wrong";
    onDay(day, verdict);

    if (!subjectStats[meta.subject]) subjectStats[meta.subject] = { correct: 0, wrong: 0, skipped: 0 };
    subjectStats[meta.subject][verdict]++;

    if (meta.topic) {
      if (!topicStats[meta.topic]) {
        topicStats[meta.topic] = { subject: meta.subject, correct: 0, wrong: 0, skipped: 0 };
      }
      topicStats[meta.topic][verdict]++;
    }

    if (verdict === "correct") totalCorrect++;
    else if (verdict === "wrong") totalWrong++;
    else totalSkipped++;
  }

  const questionSelect = {
    subject: true, topic: true, correctOption: true,
    questionType: true, exam: true, answerConfig: true,
  } as const;

  const contestIds = [...new Set(participations.map((p) => p.contestId))];
  const mockIds = [...new Set(mockAttempts.map((a) => a.mockTestId))];

  const [contestQuestions, mockQuestions] = await Promise.all([
    contestIds.length > 0
      ? prisma.contestQuestion.findMany({
          where: { contestId: { in: contestIds } },
          select: { contestId: true, questionId: true, question: { select: questionSelect } },
        })
      : [],
    mockIds.length > 0
      ? prisma.mockTestQuestion.findMany({
          where: { mockTestId: { in: mockIds } },
          select: { mockTestId: true, questionId: true, question: { select: questionSelect } },
        })
      : [],
  ]);

  // testId -> questionId -> metadata, so each attempt is scored against the
  // paper it was actually sat on.
  function groupByTest<T extends { questionId: string; question: QMeta }>(
    rows: T[],
    testIdOf: (row: T) => string,
  ) {
    const byTest = new Map<string, Map<string, QMeta>>();
    for (const row of rows) {
      const id = testIdOf(row);
      if (!byTest.has(id)) byTest.set(id, new Map());
      byTest.get(id)!.set(row.questionId, row.question);
    }
    return byTest;
  }

  const cqByContest = groupByTest(contestQuestions, (r) => r.contestId);
  const mqByMock = groupByTest(mockQuestions, (r) => r.mockTestId);

  for (const p of participations) {
    const answers = (p.answers as Record<string, string>) ?? {};
    const day = p.submittedAt?.toISOString().split("T")[0] ?? null;
    for (const [qId, meta] of cqByContest.get(p.contestId) ?? []) record(meta, answers[qId], day);
  }
  for (const a of mockAttempts) {
    const answers = (a.answers as Record<string, string>) ?? {};
    const day = a.submittedAt?.toISOString().split("T")[0] ?? null;
    for (const [qId, meta] of mqByMock.get(a.mockTestId) ?? []) record(meta, answers[qId], day);
  }
  // Drills carry their own verdicts, already marked when they were answered.
  for (const d of drills) {
    for (const q of d.questions) {
      if (!q.attempt) continue;
      onDay(
        d.drillDate,
        q.attempt.result === "CORRECT" ? "correct" : q.attempt.result === "INCORRECT" ? "wrong" : "skipped",
      );
    }
  }

  // Streak computation
  const sortedDates = Object.keys(heatmap).sort();
  let maxStreak = 0, currentStreak = 0;

  if (sortedDates.length > 0) {
    let streak = 1;
    maxStreak = 1;
    for (let i = 1; i < sortedDates.length; i++) {
      const prev = new Date(sortedDates[i - 1]);
      const curr = new Date(sortedDates[i]);
      const diffDays = Math.round((curr.getTime() - prev.getTime()) / 86_400_000);
      streak = diffDays === 1 ? streak + 1 : 1;
      if (streak > maxStreak) maxStreak = streak;
    }
    const todayStr = new Date().toISOString().split("T")[0];
    const lastDate = sortedDates[sortedDates.length - 1];
    const daysAgo = Math.round(
      (new Date(todayStr).getTime() - new Date(lastDate).getTime()) / 86_400_000
    );
    if (daysAgo <= 1) {
      currentStreak = 1;
      for (let i = sortedDates.length - 1; i > 0; i--) {
        const prev = new Date(sortedDates[i - 1]);
        const curr = new Date(sortedDates[i]);
        if (Math.round((curr.getTime() - prev.getTime()) / 86_400_000) === 1) currentStreak++;
        else break;
      }
    }
  }

  const bestRank = ratingHistory.length > 0 ? Math.min(...ratingHistory.map((r) => r.rank)) : null;
  const maxRating = ratingHistory.length > 0 ? Math.max(...ratingHistory.map((r) => r.newRating)) : user.rating;

  /**
   * Where this user sits on the global ladder.
   *
   * /ratings/leaderboard takes the top 100, so it cannot answer this for
   * anybody below that — which is most people, and exactly the people who
   * want to know. Counting the students rated above them is one indexed
   * count and gives everyone a real number instead of a blank.
   *
   * Ties share a place: two students on the same rating both sit at the
   * position after everyone who beat them, which is how the contest
   * standings read too.
   */
  const examRatingRows = await prisma.userRating.findMany({
    where: { userId },
    select: { exam: true, rating: true },
  });

  /**
   * Where this candidate stands in each exam they have a rating in.
   *
   * Ranked within the exam, because that is the only ranking that means
   * anything: a CAT result and an SSC result are not the same achievement
   * and were not earned against the same field.
   */
  /* Ranked against the people on the ladder, which is not everybody holding
     a `user_ratings` row: the per-exam migration backfilled one for every
     account, so counting those ranked this candidate among 34 people of whom
     28 had never sat a contest. `placingFor` is the one definition, shared
     with the leaderboard — so a rank here and a rank there are the same
     number, and `rated: false` is reported rather than a position in a field
     nobody earned a place in. */
  const examRatings = user.role === "STUDENT"
    ? await Promise.all(examRatingRows.map(async (r) => {
        const p = await placingFor(userId, r.exam);
        return {
          exam: r.exam,
          rating: r.rating,
          rated: p.rated,
          rank: p.rank,
          total: p.total,
          contests: p.contests,
        };
      }))
    : [];

  // The headline placing stays whole-platform, on the display rating, so the
  // profile still opens with one number rather than making a candidate who
  // has only ever sat SSC read a table to find theirs.
  const globalRank = user.role === "STUDENT"
    ? (await prisma.user.count({ where: { role: "STUDENT", rating: { gt: user.rating } } })) + 1
    : null;
  const totalRanked = await prisma.user.count({ where: { role: "STUDENT" } });

  const [followerCount, followingCount] = await Promise.all([
    prisma.follow.count({ where: { followingId: userId } }),
    prisma.follow.count({ where: { followerId: userId } }),
  ]);

  return {
    user: { ...user, createdAt: user.createdAt.toISOString(), followerCount, followingCount },
    examRatings,
    ratingHistory: ratingHistory.map((r) => ({
      contestId: r.contestId,
      contestTitle: r.contest.title,
      exam: r.exam,
      // When the rating actually changed, not when the contest was scheduled.
      // These are minutes apart for a normal contest, but a contest that is
      // rescheduled after it has been rated keeps its rating history and gains
      // a new start time — sometimes a future one, which plotted the point
      // ahead of today and made the graph double back on itself.
      date: r.createdAt.toISOString(),
      oldRating: r.oldRating,
      newRating: r.newRating,
      rank: r.rank,
      totalParticipants: r.totalParticipants,
    })),
    heatmap,
    stats: {
      totalContests: participations.length,
      totalMocks: mockAttempts.length,
      // Reported separately so the homepage can name every source behind
      // `totalSolved` instead of crediting drill questions to mocks.
      totalDrills: drills.filter(d => d.questions.some(q => q.attempt !== null)).length,
      drillSolved,
      /**
       * The last seven days, and the seven before them for comparison.
       *
       * Same verdicts and the same sources as the lifetime figures beside
       * them — contests, mocks and drills, marked once by `judge` — so the
       * homepage's weekly toggle is a narrower window on one definition
       * rather than a second, differently-counted statistic.
       */
      weekly: weeklyWindow(byDay, new Date()),
      totalSolved,
      activeDays: Object.keys(heatmap).length,
      bestRank, maxRating, maxStreak, currentStreak,
      globalRank, totalRanked,
    },
    subjectStats,
    topicStats: Object.entries(topicStats).map(([topic, v]) => ({ topic, ...v })),
    verdictTotals: { correct: totalCorrect, wrong: totalWrong, skipped: totalSkipped, total: totalCorrect + totalWrong + totalSkipped },
  };
}

/**
 * The writable preferences.
 *
 * Separate from the profile payload they are read from because they are the
 * only writable things here, and a PATCH that could touch a rating would be a
 * different kind of endpoint.
 *
 * Both fields are optional and only what was sent is written, so a client
 * that knows about one of them cannot clear the other by omission.
 */
const preferencesSchema = z.object({
  contestEmails: z.boolean().optional(),
  /**
   * Which examination this candidate is preparing for.
   *
   * Read by daily drills, which need a standing answer before the candidate
   * has asked for anything. Changing it switches which exam's drill and
   * mastery they see; it does not touch the other exam's progress, which is
   * stored against its own rows and is still there on switching back.
   */
  preferredExam: z.enum(["SSC_CGL", "CAT"]).optional(),
});

router.patch("/preferences", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = preferencesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Send contestEmails as a boolean, or preferredExam as SSC_CGL or CAT." });
    return;
  }
  const sent = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const data: { contestEmails?: boolean; preferredExam?: Exam } = {};
  if ("contestEmails" in sent && parsed.data.contestEmails !== undefined) {
    data.contestEmails = parsed.data.contestEmails;
  }
  if ("preferredExam" in sent && parsed.data.preferredExam !== undefined) {
    data.preferredExam = parsed.data.preferredExam;
  }
  if (Object.keys(data).length === 0) {
    res.status(400).json({ error: "Nothing to change." });
    return;
  }

  const user = await prisma.user.update({
    where: { id: req.user!.id },
    data,
    select: { contestEmails: true, preferredExam: true },
  });
  res.json(user);
});

/**
 * One-click unsubscribe from an email, with no session.
 *
 * Deliberately unauthenticated: the whole point is that it works from an inbox
 * on a device that has never signed in. The signed token is the authorisation,
 * and it only ever turns contest mail off — the worst a leaked link can do is
 * stop someone's reminders, which is the same thing the link is for.
 *
 * Idempotent, so the "did it work?" second click says yes rather than erroring.
 */
router.post("/unsubscribe", async (req, res: Response) => {
  const parsed = z.object({ userId: z.string(), token: z.string() }).safeParse(req.body);
  if (!parsed.success || !verifyUnsubscribeToken(parsed.data.userId, parsed.data.token)) {
    res.status(400).json({ error: "This unsubscribe link is not valid." });
    return;
  }
  const user = await prisma.user.findUnique({
    where: { id: parsed.data.userId },
    select: { email: true },
  });
  if (!user) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  await prisma.user.update({
    where: { id: parsed.data.userId },
    data: { contestEmails: false },
  });
  res.json({ ok: true, email: user.email });
});

// Own profile
router.get("/", authenticate, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const data = await buildProfileData(userId);
  if (!data) { res.status(404).json({ error: "User not found" }); return; }
  const email = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  res.json({ ...data, user: { ...data.user, email: email?.email } });
});

// Public profile for any user
router.get("/:id", authenticate, async (req: AuthRequest, res: Response) => {
  const userId = req.params.id as string;
  const viewerId = req.user!.id;
  const data = await buildProfileData(userId);
  if (!data) { res.status(404).json({ error: "User not found" }); return; }
  const isFollowing = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: viewerId, followingId: userId } },
  });
  res.json({ ...data, isFollowing: !!isFollowing, isOwnProfile: userId === viewerId });
});

export default router;
