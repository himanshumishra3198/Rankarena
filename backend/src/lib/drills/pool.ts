import prisma from "../prisma";
import redis from "../redis";
import { Prisma } from "../../generated/prisma/client";
import type { Difficulty, Exam, Language, QuestionType, Subject } from "../../generated/prisma/enums";
import { ONLY_SAFE_TO_REVEAL } from "../questionSafety";
import { DRILL_QUESTION_TYPES } from "./config";
import { conceptOf, type ConceptGranularity, type ConceptRef } from "./concepts";

/**
 * The questions a drill may draw from, as a compact index.
 *
 * ── Why an index rather than a query per slot ───────────────────────────
 *
 * A drill needs, per candidate per morning: fifteen questions, chosen across
 * four to six concepts, at three difficulties, excluding everything the
 * candidate has seen recently. Done as queries that is a dozen round trips
 * with `ORDER BY random()` in several of them, per user, every day — the
 * shape the brief rules out twice over ("avoid expensive random ordering
 * across large database tables", "avoid scanning the entire question bank for
 * every user").
 *
 * So the eligible pool is read once per examination, reduced to five fields
 * per question, and cached in Redis for every candidate to share. Selection
 * then happens in memory against a seeded shuffle: no random ordering in SQL,
 * no N+1, and one further query at the end to fetch the full text of the
 * fifteen questions actually chosen.
 *
 * ── What is eligible ───────────────────────────────────────────────────
 *
 * Three filters, and the first is not negotiable:
 *
 *  1. `ONLY_SAFE_TO_REVEAL`. A drill hands over the answer key and the
 *     written solution the instant a question is submitted, so it is subject
 *     to exactly the same archive rule as the practice problemset: a question
 *     is drillable once a paper it was written for has finished, and not
 *     before. Without this, a drill would hand out the key to a contest
 *     nobody has sat yet.
 *  2. MCQ formats only — see DRILL_QUESTION_TYPES.
 *  3. `drillEnabled`, the admin's exclusion switch.
 *
 * And the exam, which is applied in the query and never weighed afterwards.
 * A CAT candidate's pool contains no SSC question; there is no ranking in
 * which one could win.
 */

/** One question, reduced to what selection needs to decide anything. */
export interface PoolEntry {
  id: string;
  subject: Subject;
  topic: string | null;
  difficulty: Difficulty;
  questionType: QuestionType;
  /** Which non-English languages this question has a complete translation in. */
  languages: Language[];
  /** Set when the question hangs off a shared passage or data table. */
  passageId: string | null;
  /**
   * Whether a written solution has been authored for it.
   *
   * A drill's whole value after the answer is the explanation, so a question
   * without one is a worse drill question than an otherwise identical
   * question with one — and the selector prefers accordingly.
   */
  hasSolution: boolean;
  /** SUBTOPIC tag slugs, loaded only when concepts are cut that finely. */
  subtopics: string[];
}

export interface Pool {
  entries: PoolEntry[];
  /** Concept id to its questions, built once per generation. */
  byConcept: Map<string, PoolEntry[]>;
  /** Concept id to the concept itself, for labels and subjects. */
  concepts: Map<string, ConceptRef>;
}

/** The where-clause for a drillable question. Shared with the admin coverage report. */
export function eligibleWhere(exam: Exam, subjects: Subject[]): Prisma.QuestionWhereInput {
  return {
    ...ONLY_SAFE_TO_REVEAL,
    exam,
    ...(subjects.length ? { subject: { in: subjects } } : {}),
    questionType: { in: DRILL_QUESTION_TYPES },
    drillEnabled: true,
  };
}

/**
 * A cap on how much of the bank is held in memory at once.
 *
 * At today's size the whole eligible pool is a few hundred rows. The cap is
 * for the bank this is being built for rather than the one that exists: a
 * hundred thousand questions would be roughly 12MB of index, which is still
 * cheap to cache once and share, but it is not unbounded, and a limit that is
 * hit is visible in the coverage report rather than silently degrading.
 */
const POOL_LIMIT = 50_000;

/** Ten minutes. Long enough to absorb a morning's traffic, short enough that a
 * newly published mock reaches drills without anybody clearing anything. */
const POOL_TTL_SECONDS = 600;

const VERSION_KEY = "drill:pool:version";

/**
 * Invalidates every cached pool.
 *
 * A counter rather than a scan-and-delete: the key names include the version,
 * so bumping it orphans the old entries and Redis expires them on its own.
 * Called from the admin write paths that can change what is eligible —
 * writing a question, publishing a mock, ending a contest.
 *
 * Failures are swallowed. A stale pool for ten minutes is a question that
 * could have appeared and did not; a 500 on an admin save because Redis is
 * down is worse.
 */
export async function bustDrillPool(): Promise<void> {
  try {
    await redis.incr(VERSION_KEY);
  } catch {
    // Redis unavailable: the pool is read straight from Postgres anyway.
  }
}

async function poolVersion(): Promise<string> {
  try {
    return (await redis.get(VERSION_KEY)) ?? "0";
  } catch {
    return "0";
  }
}

function cacheKey(exam: Exam, granularity: ConceptGranularity, subjects: Subject[], version: string): string {
  return `drill:pool:${version}:${exam}:${granularity}:${[...subjects].sort().join(",")}`;
}

/**
 * Reads the eligible pool, from cache when it is there.
 *
 * Every Redis interaction is wrapped: a drill must still generate with the
 * cache cold, missing or broken, because the cache is an optimisation and
 * Postgres is the source of truth.
 */
export async function loadPool(
  exam: Exam,
  subjects: Subject[],
  granularity: ConceptGranularity,
): Promise<Pool> {
  const version = await poolVersion();
  const key = cacheKey(exam, granularity, subjects, version);

  let entries: PoolEntry[] | null = null;
  try {
    const cached = await redis.get(key);
    if (cached) entries = JSON.parse(cached) as PoolEntry[];
  } catch {
    entries = null;
  }

  if (!entries) {
    entries = await readPool(exam, subjects, granularity);
    try {
      await redis.set(key, JSON.stringify(entries), "EX", POOL_TTL_SECONDS);
    } catch {
      // Not cached this time. The next request pays the same read.
    }
  }

  return indexPool(entries, granularity);
}

/** The five fields plus the language list, which every read needs. */
const POOL_SELECT = {
  id: true,
  subject: true,
  topic: true,
  difficulty: true,
  questionType: true,
  passageId: true,
  // Which languages this question is fully readable in, so the selector can
  // prefer a translated one for a Hindi reader. The language column only —
  // the text is fetched later, for the fifteen questions actually chosen.
  translations: { select: { language: true } },
} satisfies Prisma.QuestionSelect;

/** The uncached read. Exported for the admin coverage report, which wants it fresh. */
export async function readPool(
  exam: Exam,
  subjects: Subject[],
  granularity: ConceptGranularity,
): Promise<PoolEntry[]> {
  // Which eligible questions have no written solution.
  //
  // Asked as a separate query returning ids only, rather than selecting
  // `solution` into the index: the column holds rich text, and pulling it for
  // every eligible question to compute one boolean would move megabytes to
  // throw them away. This returns the smaller side of the split — most
  // questions have a solution — and the index stores the boolean.
  const unexplained = new Set(
    (
      await prisma.question.findMany({
        where: {
          ...eligibleWhere(exam, subjects),
          OR: [{ solution: null }, { solution: "" }],
        },
        select: { id: true },
        take: POOL_LIMIT,
      })
    ).map((r) => r.id),
  );

  const query = {
    where: eligibleWhere(exam, subjects),
    // Stable, so two reads of an unchanged bank produce an identical index
    // and the seeded shuffle on top of it is reproducible.
    orderBy: { id: "asc" } as const,
    take: POOL_LIMIT,
  };

  // Two queries rather than one with a conditional select: the subtopic tags
  // are only read when concepts are cut that finely, and at TOPIC
  // granularity — which is the default, and all the bank is tagged for
  // today — they would be thousands of join rows nothing looks at.
  if (granularity === "SUBTOPIC") {
    const rows = await prisma.question.findMany({
      ...query,
      select: {
        ...POOL_SELECT,
        tags: {
          where: { tag: { category: "SUBTOPIC" } },
          select: { tag: { select: { slug: true } } },
        },
      },
    });
    return rows.map((r) => ({
      ...entryOf(r, unexplained),
      subtopics: r.tags.map((t) => t.tag.slug),
    }));
  }

  const rows = await prisma.question.findMany({ ...query, select: POOL_SELECT });
  return rows.map((r) => ({ ...entryOf(r, unexplained), subtopics: [] }));
}

function entryOf(
  r: Prisma.QuestionGetPayload<{ select: typeof POOL_SELECT }>,
  unexplained: Set<string>,
): Omit<PoolEntry, "subtopics"> {
  return {
    id: r.id,
    subject: r.subject,
    topic: r.topic,
    difficulty: r.difficulty,
    questionType: r.questionType,
    languages: r.translations.map((t) => t.language),
    passageId: r.passageId,
    hasSolution: !unexplained.has(r.id),
  };
}

/** Groups a flat index by concept, which is how selection walks it. */
export function indexPool(entries: PoolEntry[], granularity: ConceptGranularity): Pool {
  const byConcept = new Map<string, PoolEntry[]>();
  const concepts = new Map<string, ConceptRef>();

  for (const e of entries) {
    const concept = conceptOf({ subject: e.subject, topic: e.topic, subtopicSlugs: e.subtopics }, granularity);
    if (!concepts.has(concept.id)) concepts.set(concept.id, concept);
    const list = byConcept.get(concept.id);
    if (list) list.push(e);
    else byConcept.set(concept.id, [e]);
  }

  return { entries, byConcept, concepts };
}
