import prisma from "../prisma";
import { judge } from "../answers";
import { conceptOf, type ConceptGranularity } from "./concepts";
import type { Exam } from "../../generated/prisma/enums";
// The shape and the threshold live with the ranking, which must stay free of
// prisma and redis; this module is the half that talks to the database.
import type { PriorEvidence } from "./priority";

export type { PriorEvidence };

/**
 * What a candidate's mocks and contests already said, before any drill.
 *
 * The drill engine learns a candidate from `UserConceptMastery`, and that
 * table is written in exactly one place — `drills/attempt.ts` — so it only
 * ever reflects drill answers. Every mock and every contest the candidate
 * has ever sat is invisible to it.
 *
 * The consequence was visible on the homepage: the practice card could say
 * "Improve a weak area — Quantitative Aptitude, 33% accuracy across 12
 * answered" while the drill beside it announced it was working on Reading
 * Comprehension and Indian Polity. Two panels, one screen, disagreeing about
 * what the candidate should do, because only one of them could see the
 * papers. A candidate who has sat four mocks is not a blank slate, and a
 * diagnostic that treats them as one wastes the first week.
 *
 * This reads those papers and returns per-concept tallies the ranking can
 * use as a prior. It is evidence of a different and weaker kind than a drill
 * attempt — untimed against a syllabus the candidate did not choose, often
 * months old — so it is weighted as a prior that fades, never as mastery.
 * Nothing here writes: mastery stays a record of drills alone, which keeps
 * `masteryScore` meaning one thing.
 */


/* No cache here, deliberately. An earlier version memoised this in Redis,
 * which meant importing the Redis client into a module that `generate.ts`
 * imports — and that pulled a live connection into every test process that
 * touches drill generation, doubling the suite's wall time while every test
 * still passed. Measured cold, this costs 26ms, and the only hot path (the
 * drill room narrating fifteen questions) reads the frozen copy in
 * `DrillPlan.priors` instead of calling here at all. There was nothing left
 * for a cache to buy. */

/** Most recent papers only. Evidence this old is already weak; reading a
 *  candidate's entire history on every call is what made it expensive. */
const MAX_PAPERS = 25;

export async function priorEvidenceFor(
  userId: string,
  exam: Exam,
  granularity: ConceptGranularity = "TOPIC",
): Promise<Map<string, PriorEvidence>> {
  const [mockAttempts, participations] = await Promise.all([
    prisma.mockAttempt.findMany({
      where: { userId, submittedAt: { not: null }, isTest: false },
      select: { answers: true },
      orderBy: { submittedAt: "desc" },
      take: MAX_PAPERS,
    }),
    prisma.participation.findMany({
      where: { userId, submittedAt: { not: null }, isTest: false },
      select: { answers: true },
      orderBy: { submittedAt: "desc" },
      take: MAX_PAPERS,
    }),
  ]);

  // The overwhelmingly common case on a young account, and the one worth
  // exiting on before touching the question table at all.
  if (mockAttempts.length === 0 && participations.length === 0) return new Map();

  const answered = new Map<string, unknown>();
  for (const a of [...mockAttempts, ...participations]) {
    for (const [id, ans] of Object.entries((a.answers ?? {}) as Record<string, unknown>)) {
      // Last answer wins when the same question appears on two papers. The
      // alternative — counting it twice — would let one much-reused question
      // outvote a whole topic.
      answered.set(id, ans);
    }
  }
  if (answered.size === 0) return new Map();

  // Only this exam's questions: a CAT paper says nothing about an SSC
  // syllabus, and the concept ids are not comparable across the two.
  // Subtopic slugs are a tag relation, not a column, and at TOPIC
  // granularity — the default — nothing reads them, so they are only joined
  // when concepts are actually cut that finely. Same reasoning as pool.ts.
  const select = {
    id: true, subject: true, topic: true,
    questionType: true, exam: true, correctOption: true, answerConfig: true,
    ...(granularity === "SUBTOPIC"
      ? { tags: { where: { tag: { category: "SUBTOPIC" as const } }, select: { tag: { select: { slug: true } } } } }
      : {}),
  };
  const questions = await prisma.question.findMany({
    where: { id: { in: [...answered.keys()] }, exam },
    select: select as never,
  }) as unknown as (
    { id: string; subject: never; topic: string | null; tags?: { tag: { slug: string } }[] }
  )[];

  const out = new Map<string, PriorEvidence>();
  for (const q of questions) {
    const verdict = judge(q as never, answered.get(q.id));
    // A skip is not evidence. It may mean "no idea", but it equally means
    // the candidate ran out of clock, and the two are not the same thing.
    if (!verdict.answered) continue;
    const { id } = conceptOf(
      { subject: q.subject, topic: q.topic, subtopicSlugs: q.tags?.map((t) => t.tag.slug) ?? [] },
      granularity,
    );
    const row = out.get(id) ?? { correct: 0, total: 0 };
    row.total++;
    if (verdict.correct) row.correct++;
    out.set(id, row);
  }

  return out;
}
