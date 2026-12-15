import { TOPICS_BY_SUBJECT } from "../topics";
import { conceptOf } from "../drills/concepts";
import type { Subject } from "../../generated/prisma/enums";

/**
 * The syllabus as a shape: subject → learning category → concept.
 *
 * The taxonomy in `topics.ts` is a flat list of twelve topics per section,
 * which is the right model for tagging a question and the wrong one for
 * drawing a map — twelve siblings on one branch is a list with a trunk
 * attached. These groupings give the tree its middle tier.
 *
 * ── What these edges are, and are not ──────────────────────────────────
 *
 * They are curriculum grouping and nothing else: "these four belong to the
 * same part of the syllabus". They are **not** prerequisites. Nothing here
 * gates anything, no concept is locked behind another, and the order inside
 * a category carries no meaning. The roadmap asks for prerequisite edges and
 * says in the same breath that they must be defined by subject experts, so
 * until somebody qualified supplies them this file stays what it is — and
 * the UI must not draw these as dependencies.
 *
 * Every topic in `TOPICS_BY_SUBJECT` appears exactly once below. There is a
 * test that fails if that stops being true, because a concept silently
 * dropped from the map is a concept a candidate can no longer find.
 */

export interface CategorySpec {
  /** Stable id, used for layout keys and expand/collapse state. */
  id: string;
  label: string;
  /** Topic labels, exactly as `topics.ts` spells them. */
  topics: string[];
}

export const LEARNING_CATEGORIES: Partial<Record<Subject, CategorySpec[]>> = {
  QUANT: [
    {
      id: "quant-foundations",
      label: "Foundations",
      topics: [
        "Number System & Simplification",
        "Percentage",
        "Ratio, Proportion & Partnership",
        "Average & Mixture",
      ],
    },
    {
      id: "quant-applied",
      label: "Applied Arithmetic",
      topics: [
        "Profit, Loss & Discount",
        "Simple & Compound Interest",
        "Time & Work, Pipes & Cisterns",
        "Time, Speed & Distance",
      ],
    },
    {
      id: "quant-advanced",
      label: "Advanced Quant",
      topics: [
        "Algebra",
        "Geometry & Mensuration",
        "Trigonometry & Height and Distance",
        "Data Interpretation",
      ],
    },
  ],
  REASONING: [
    {
      id: "reasoning-patterns",
      label: "Patterns & Series",
      topics: [
        "Analogy",
        "Classification (Odd One Out)",
        "Series (Number & Alphabet)",
        "Coding-Decoding",
      ],
    },
    {
      id: "reasoning-deduction",
      label: "Logical Deduction",
      topics: [
        "Syllogism & Statement-Conclusion",
        "Venn Diagram",
        "Mathematical Operations",
        "Order & Ranking",
      ],
    },
    {
      id: "reasoning-spatial",
      label: "Spatial & Relational",
      topics: [
        "Blood Relations",
        "Direction & Distance",
        "Seating Arrangement & Puzzles",
        "Non-Verbal Reasoning",
      ],
    },
  ],
  ENGLISH: [
    {
      id: "english-grammar",
      label: "Grammar",
      topics: [
        "Spotting Errors",
        "Sentence Improvement",
        "Active & Passive Voice",
        "Direct & Indirect Speech",
      ],
    },
    {
      id: "english-vocabulary",
      label: "Vocabulary",
      topics: [
        "Synonyms & Antonyms",
        "Idioms & Phrases",
        "One Word Substitution",
        "Spelling Correction",
      ],
    },
    {
      id: "english-comprehension",
      label: "Comprehension",
      topics: [
        "Reading Comprehension",
        "Cloze Test",
        "Para Jumbles",
        "Fill in the Blanks",
      ],
    },
  ],
  GK: [
    {
      id: "gk-india",
      label: "India",
      topics: [
        "Indian History",
        "Indian Polity & Constitution",
        "Geography (India & World)",
        "Indian Economy",
      ],
    },
    {
      id: "gk-science",
      label: "Science & Technology",
      topics: [
        "General Science — Physics",
        "General Science — Chemistry",
        "General Science — Biology",
        "Computer & Technology",
      ],
    },
    {
      id: "gk-current",
      label: "Current & Culture",
      topics: [
        "Current Affairs",
        "Static GK (Books, Awards, Days)",
        "Art & Culture",
        "Sports",
      ],
    },
  ],
};

/** The id a topic gets in the concept taxonomy, for one subject. */
export function conceptIdFor(subject: Subject, topic: string): string {
  return conceptOf({ subject, topic }).id;
}

/** Every concept id the curriculum names for a subject, in branch order. */
export function curriculumConceptIds(subject: Subject): string[] {
  return (LEARNING_CATEGORIES[subject] ?? []).flatMap((c) =>
    c.topics.map((t) => conceptIdFor(subject, t)),
  );
}

/**
 * Where a concept belongs, or null for one the curriculum does not name.
 *
 * The null case is real and must stay visible: "— general" buckets hold
 * every question whose topic was never tagged, and a section can also carry
 * a concept from an older taxonomy. Both are grouped under an explicit
 * "Unsorted" branch by the caller rather than dropped.
 */
export function categoryOf(subject: Subject, conceptId: string): CategorySpec | null {
  for (const category of LEARNING_CATEGORIES[subject] ?? []) {
    if (category.topics.some((t) => conceptIdFor(subject, t) === conceptId)) return category;
  }
  return null;
}

/** Sanity: the curriculum names every topic in the taxonomy, once. */
export function curriculumGaps(subject: Subject): { missing: string[]; duplicated: string[] } {
  const named = (LEARNING_CATEGORIES[subject] ?? []).flatMap((c) => c.topics);
  const counts = new Map<string, number>();
  for (const t of named) counts.set(t, (counts.get(t) ?? 0) + 1);
  return {
    missing: (TOPICS_BY_SUBJECT[subject as keyof typeof TOPICS_BY_SUBJECT] ?? [])
      .filter((t: string) => !counts.has(t)),
    duplicated: [...counts.entries()].filter(([, n]) => n > 1).map(([t]) => t),
  };
}
