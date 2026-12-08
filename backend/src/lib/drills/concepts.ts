import type { Subject } from "../../generated/prisma/enums";
import { sectionShort } from "../exams";
import { slugify } from "../tags";

/**
 * What a drill trains, and what mastery is measured against.
 *
 * ── Why this file exists ────────────────────────────────────────────────
 *
 * "Profit & Loss" is not one skill. A question on marked price and discount
 * and a question on successive discounts share a topic and test different
 * things, so treating every question under a topic as interchangeable would
 * reinforce the wrong thing after a wrong answer. The brief asked whether a
 * new concept-level tag was needed for this. It is not: the schema already
 * has two levels of label, and this file reads them both.
 *
 * ── What the question bank actually carries ─────────────────────────────
 *
 *   `questions.topic`  A free string, validated against lib/topics.ts. Every
 *                      SSC question on the platform has one — 49 topics
 *                      across four sections.
 *   `tags` + `question_tags`  The normalised replacement, with a SUBTOPIC
 *                      category that is exactly the finer level a drill
 *                      wants. The rows exist; nothing is attached to a
 *                      question yet.
 *
 * So a concept is the finest label a question actually has, and the engine
 * degrades through them rather than requiring the finest one:
 *
 *   SUBTOPIC tag  ->  topic string  ->  section
 *
 * `granularity` decides how far down it will look. It defaults to TOPIC,
 * because subtopic tagging has not been done and a mastery row per subtopic
 * would otherwise be a mastery row per question. The day the bank is tagged,
 * an admin flips one setting and the same engine gets finer without a
 * migration — the concept id is a string, not a foreign key, and the old
 * topic-level rows simply stop being the level questions resolve to.
 *
 * ── Identity ────────────────────────────────────────────────────────────
 *
 * A concept id is a slug path, never a uuid: `QUANT/percentage`,
 * `QUANT/profit-loss-discount/successive-discount`, `GK` for an untagged
 * question. Slugged through the same `slugify()` the tag system uses, so
 * "Time & Work" and "Time and Work" are one concept rather than two. The
 * exam is NOT part of the id — it is a column everywhere a concept is
 * stored, because the two exams' progress must stay separable by query.
 */

export type ConceptGranularity = "TOPIC" | "SUBTOPIC";

export interface ConceptRef {
  /** Stable slug path. The identity stored on mastery rows and drill rows. */
  id: string;
  subject: Subject;
  /** The topic string the concept came from, where there was one. */
  topic: string | null;
  /** The subtopic tag slug, when the concept is cut that finely. */
  subtopic: string | null;
  /** What a candidate reads: "Percentage", or "Quant — untagged". */
  label: string;
}

/** The labels a question carries, as the engine needs them. */
export interface ConceptSource {
  subject: Subject;
  topic?: string | null;
  /** SUBTOPIC-category tag slugs on the question, if any. */
  subtopicSlugs?: readonly string[];
}

/**
 * The concept a question belongs to.
 *
 * Deterministic: the same question always resolves to the same concept at a
 * given granularity, including when it carries several subtopic tags — the
 * lexicographically first is taken rather than whichever the join happened to
 * return first, because a concept that moved between drills would scatter one
 * candidate's mastery across several rows.
 */
export function conceptOf(q: ConceptSource, granularity: ConceptGranularity = "TOPIC"): ConceptRef {
  const topic = q.topic?.trim() ? q.topic.trim() : null;
  const topicSlug = topic ? slugify(topic) : null;

  const subtopic =
    granularity === "SUBTOPIC" && q.subtopicSlugs?.length
      ? [...q.subtopicSlugs].map((s) => slugify(s)).filter(Boolean).sort()[0] ?? null
      : null;

  if (topicSlug && subtopic) {
    return {
      id: `${q.subject}/${topicSlug}/${subtopic}`,
      subject: q.subject,
      topic,
      subtopic,
      label: `${topic} — ${humanise(subtopic)}`,
    };
  }
  if (topicSlug) {
    return {
      id: `${q.subject}/${topicSlug}`,
      subject: q.subject,
      topic,
      subtopic: null,
      label: topic!,
    };
  }
  // No topic at all. Still a concept rather than a dropped question: the
  // section is a real, if coarse, thing to be weak at, and withholding
  // untagged questions would silently shrink the pool for whole sections.
  return {
    id: q.subject,
    subject: q.subject,
    topic: null,
    subtopic: null,
    label: `${sectionShort(q.subject)} — general`,
  };
}

/** "successive-discount" -> "Successive Discount", for a tag with no row to read. */
function humanise(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * How alike two concepts are, 0 to 1.
 *
 * This is the similarity ladder from the brief, as a number the selector can
 * sort by: same concept, then same topic, then same section, then nothing.
 * The exam is not scored here because it is never crossed — a candidate's
 * eligible pool is one exam's questions and the filter is applied in the
 * query, not weighed afterwards.
 *
 * Deliberately metadata-only. No embeddings, no model call: the labels the
 * bank already carries put a marked-price question next to a
 * successive-discount one, and the cost of getting that slightly wrong is a
 * question that was merely adjacent rather than a wrong charge to somebody's
 * API bill.
 */
export function conceptSimilarity(a: ConceptRef, b: ConceptRef): number {
  if (a.id === b.id) return 1;
  if (a.subject !== b.subject) return 0;
  if (a.topic && b.topic && a.topic === b.topic) return 0.7;
  return 0.3;
}

/** Parses an id back into its parts, for an endpoint that receives one. */
export function parseConceptId(id: string): { subject: string; topicSlug: string | null; subtopic: string | null } {
  const [subject, topicSlug, subtopic] = id.split("/");
  return { subject: subject ?? "", topicSlug: topicSlug ?? null, subtopic: subtopic ?? null };
}

/** A concept id is a path of slugs, so it is safe in a URL and in a key. */
export function isValidConceptId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 200 && /^[A-Z_]+(\/[a-z0-9-]+){0,2}$/.test(id);
}

/** The mastery bands, as the brief lays them out. */
export const MASTERY_LEVELS = [
  { level: 1, name: "Beginner", min: 0, max: 20 },
  { level: 2, name: "Learning", min: 21, max: 40 },
  { level: 3, name: "Developing", min: 41, max: 60 },
  { level: 4, name: "Proficient", min: 61, max: 80 },
  { level: 5, name: "Mastered", min: 81, max: 100 },
] as const;

export function masteryLevel(score: number): { level: number; name: string } {
  const band = MASTERY_LEVELS.find((b) => score >= b.min && score <= b.max) ?? MASTERY_LEVELS[0];
  return { level: band.level, name: band.name };
}

/**
 * A readable label for a concept id with no row to read it off.
 *
 * Mastery rows carry their own label, denormalised at write time from the
 * question that minted them, so this is only for an id arriving from a URL —
 * where the slug is all there is.
 */
export function conceptLabel(conceptId: string, fallbackSubject?: Subject): string {
  const { subject, topicSlug, subtopic } = parseConceptId(conceptId);
  const section = (subject || fallbackSubject || "") as Subject;
  if (!topicSlug) return `${sectionShort(section)} — general`;
  const topic = humanise(topicSlug);
  return subtopic ? `${topic} — ${humanise(subtopic)}` : topic;
}
