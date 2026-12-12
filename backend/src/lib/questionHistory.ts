import prisma from "./prisma";

/**
 * Every question this candidate has already met, anywhere on the platform.
 *
 * Shared because two features need exactly the same answer and must not
 * drift apart: Upsolving uses it to find a variant the candidate has never
 * seen, and the skill tree uses it to report how much of a concept's
 * question pool they have actually met.
 *
 * ── Met, not answered ──────────────────────────────────────────────────
 *
 * The obvious implementation reads the keys of each attempt's `answers` map
 * and is wrong: a question the candidate skipped never appears there, yet
 * they sat in front of it for the length of the paper. For Upsolving that
 * bug offered a skipped question back as its own "unseen" variant; for
 * coverage it would overstate how much of the syllabus is still ahead of
 * them. So the whole paper counts, answered or not.
 */
export async function seenQuestionIds(userId: string): Promise<Set<string>> {
  const [contests, mocks, drills, recoveries] = await Promise.all([
    prisma.contestQuestion.findMany({
      where: { contest: { participations: { some: { userId } } } },
      select: { questionId: true },
    }),
    prisma.mockTestQuestion.findMany({
      where: { mockTest: { attempts: { some: { userId } } } },
      select: { questionId: true },
    }),
    prisma.dailyDrillQuestion.findMany({
      where: { drill: { userId } },
      select: { questionId: true },
    }),
    prisma.recoveryItem.findMany({
      where: { session: { userId } },
      select: { questionId: true },
    }),
  ]);

  const seen = new Set<string>();
  for (const r of [...contests, ...mocks, ...drills, ...recoveries]) {
    if (r.questionId) seen.add(r.questionId);
  }
  return seen;
}
