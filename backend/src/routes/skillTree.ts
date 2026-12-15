import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { parseExamOrNull, examSections, examSpec } from "../lib/exams";
import { drillConfig } from "../lib/drills/config";
import { conceptLabel, masteryLevel, MASTERY_LEVELS } from "../lib/drills/concepts";
import { loadPool } from "../lib/drills/pool";
import { seenQuestionIds } from "../lib/questionHistory";
import {
  DEFAULT_CONFIDENCE_RULES,
  nextStepFor,
  standingOf,
  type Evidence,
} from "../lib/skilltree/state";
import {
  LEARNING_CATEGORIES,
  categoryOf,
  conceptIdFor,
} from "../lib/skilltree/curriculum";
import type { Difficulty, Exam, Subject } from "../generated/prisma/enums";

/**
 * The skill tree: the syllabus as a map rather than a list.
 *
 * Built from what already exists — the concept taxonomy, the drill engine's
 * mastery rows and the eligible-question pool — and adds the two things a
 * flat mastery list cannot say: how much evidence a score rests on, and how
 * much of a concept the candidate has actually met.
 *
 * ── What it deliberately does not have ─────────────────────────────────
 *
 * Prerequisite edges. The roadmap asks for them and says in the same breath
 * that they "should be defined and reviewed by subject experts". Inventing a
 * dependency graph here would produce a confident-looking diagram that no
 * teacher had agreed to, and candidates would plan around it. The map ships
 * without edges, grouped by section, until somebody qualified supplies them.
 *
 * Everything else the roadmap asks of the graph is already true of what is
 * here: it is exam-specific, it cannot contain a cycle because it contains
 * no edges, and every concept is reachable whatever the state of any other.
 */

const router = Router();
router.use(authenticate);

async function resolveExam(req: AuthRequest): Promise<Exam> {
  const asked = parseExamOrNull(req.query.exam);
  if (asked) return asked;
  const u = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { preferredExam: true },
  });
  return u?.preferredExam ?? "SSC_CGL";
}

// ── GET /skill-tree?exam= ────────────────────────────────────────────────
router.get("/", async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const exam = await resolveExam(req);
  const cfg = await drillConfig(exam);
  const now = new Date();

  const [rows, pool, seen] = await Promise.all([
    prisma.userConceptMastery.findMany({ where: { userId, exam } }),
    loadPool(exam, cfg.subjects, cfg.conceptGranularity),
    seenQuestionIds(userId),
  ]);
  const byConcept = new Map(rows.map((r) => [r.conceptId, r]));

  interface Node {
    conceptId: string;
    label: string;
    subject: Subject;
    topic: string | null;
    masteryScore: number;
    level: { level: number; name: string };
    attempts: number;
    accuracy: number | null;
    avgTimeSeconds: number;
    lastAttemptedAt: Date | null;
    nextRevisionAt: Date | null;
    questionsAvailable: number;
    questionsSeen: number;
    byDifficulty: Record<Difficulty, number>;
    state: string;
    confidence: string;
    coverage: number | null;
    lowConfidenceMastery: boolean;
    revisionDue: boolean;
    nextStep: string | null;
  }

  /** Headline figures for any set of nodes. One function, so a category's
   *  numbers and its section's are produced the same way. */
  function summarise(set: Node[]) {
    const seenSet = set.filter((n) => n.attempts > 0);
    return {
      total: set.length,
      assessed: seenSet.length,
      mastered: set.filter((n) => n.state === "MASTERED").length,
      revisionDue: set.filter((n) => n.revisionDue).length,
      lowConfidence: set.filter((n) => n.lowConfidenceMastery).length,
      averageMastery: seenSet.length
        ? Math.round(seenSet.reduce((n, c) => n + c.masteryScore, 0) / seenSet.length)
        : null,
      questionsAvailable: set.reduce((n, c) => n + c.questionsAvailable, 0),
      questionsSeen: set.reduce((n, c) => n + c.questionsSeen, 0),
    };
  }

  const nodes: Node[] = [];

  /**
   * Every concept the syllabus names, plus every concept the pool holds.
   *
   * The pool alone was the old source, and it hides part of the map: a topic
   * whose questions have not been released yet simply did not exist on the
   * tree. In production that is one Reasoning topic of twelve — invisible,
   * with nothing to tell a candidate it was coming. A map that omits the
   * parts not yet built is a map you cannot plan from.
   *
   * The union keeps both halves honest: taxonomy topics appear with a zero
   * question count and say so, and anything in the pool the taxonomy does
   * not name — the "— general" buckets especially — still appears, grouped
   * explicitly rather than dropped.
   */
  const fromTaxonomy = new Map<string, { label: string; subject: Subject; topic: string | null }>();
  for (const subject of examSections(exam).filter((x) => cfg.subjects.includes(x))) {
    for (const category of LEARNING_CATEGORIES[subject] ?? []) {
      for (const topic of category.topics) {
        fromTaxonomy.set(conceptIdFor(subject, topic), { label: topic, subject, topic });
      }
    }
  }
  const everyConcept = new Map<string, { label: string; subject: Subject; topic: string | null }>();
  for (const [id, meta] of fromTaxonomy) everyConcept.set(id, meta);
  for (const [id, concept] of pool.concepts) {
    everyConcept.set(id, {
      label: concept.label || conceptLabel(id, concept.subject),
      subject: concept.subject,
      topic: concept.topic,
    });
  }

  for (const [conceptId, concept] of everyConcept) {
    const entries = pool.byConcept.get(conceptId) ?? [];
    const row = byConcept.get(conceptId);

    const evidence: Evidence = {
      attempts: row?.totalAttempts ?? 0,
      lastAttemptedAt: row?.lastAttemptedAt ?? null,
      questionsSeen: entries.filter((e) => seen.has(e.id)).length,
      questionsAvailable: entries.length,
    };

    const standing = standingOf({
      masteryScore: row?.masteryScore ?? 0,
      evidence,
      nextRevisionAt: row?.nextRevisionAt ?? null,
      now,
    });

    const byDifficulty: Record<Difficulty, number> = { EASY: 0, MEDIUM: 0, HARD: 0 };
    for (const e of entries) byDifficulty[e.difficulty]++;

    nodes.push({
      conceptId,
      label: concept.label,
      subject: concept.subject,
      topic: concept.topic,
      masteryScore: row?.masteryScore ?? 0,
      level: masteryLevel(row?.masteryScore ?? 0),
      attempts: evidence.attempts,
      accuracy: row && row.totalAttempts > 0
        ? Math.round((row.correctAttempts / row.totalAttempts) * 100)
        : null,
      avgTimeSeconds: row?.avgTimeSeconds ?? 0,
      lastAttemptedAt: evidence.lastAttemptedAt,
      nextRevisionAt: row?.nextRevisionAt ?? null,
      questionsAvailable: evidence.questionsAvailable,
      questionsSeen: evidence.questionsSeen,
      byDifficulty,
      ...standing,
      nextStep: nextStepFor(standing, evidence.questionsAvailable),
    });
  }

  // Grouped by section, and within a section weakest first — the map should
  // open on what needs doing, not alphabetically.
  const ORDER = ["NOT_ASSESSED", "LEARNING", "DEVELOPING", "PROFICIENT", "MASTERED"];
  const sections = examSections(exam)
    .filter((subject) => cfg.subjects.includes(subject))
    .map((subject) => {
      const mine = nodes.filter((n) => n.subject === subject);
      mine.sort(
        (a, b) =>
          Number(b.revisionDue) - Number(a.revisionDue) ||
          ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
          a.masteryScore - b.masteryScore ||
          a.label.localeCompare(b.label),
      );
      const assessed = mine.filter((n) => n.attempts > 0);

      /**
       * The middle tier of the tree: curriculum grouping, nothing more.
       *
       * These are not prerequisites and the client must not draw them as
       * such. Order within a category is the syllabus's, not a sequence to
       * work through, and nothing is gated behind anything.
       *
       * Concepts the curriculum does not name — the "— general" bucket of
       * untagged questions, and anything left from an older taxonomy — go
       * into one explicit group at the end rather than disappearing.
       */
      const specs = LEARNING_CATEGORIES[subject] ?? [];
      const placed = new Set<string>();
      const categories = specs.map((spec) => {
        const ids = spec.topics.map((t) => conceptIdFor(subject, t));
        const concepts = ids
          .map((id) => mine.find((n) => n.conceptId === id))
          .filter((n): n is Node => n !== undefined);
        for (const c of concepts) placed.add(c.conceptId);
        return {
          id: spec.id,
          label: spec.label,
          conceptIds: concepts.map((c) => c.conceptId),
          summary: summarise(concepts),
        };
      });
      const unsorted = mine.filter((n) => !placed.has(n.conceptId));
      if (unsorted.length > 0) {
        categories.push({
          id: `${subject.toLowerCase()}-unsorted`,
          label: specs.length > 0 ? "Other" : "All concepts",
          conceptIds: unsorted.map((c) => c.conceptId),
          summary: summarise(unsorted),
        });
      }

      return {
        subject,
        concepts: mine,
        categories,
        // Computed from the nodes by the same function the categories use,
        // so a section and the branches inside it cannot disagree.
        summary: summarise(mine),
      };
    });

  const assessed = nodes.filter((n) => n.attempts > 0);
  res.json({
    exam,
    examLabel: examSpec(exam).label,
    confidenceRules: DEFAULT_CONFIDENCE_RULES,
    masteryLevels: MASTERY_LEVELS,
    overall: {
      concepts: nodes.length,
      assessed: assessed.length,
      mastered: nodes.filter((n) => n.state === "MASTERED").length,
      revisionDue: nodes.filter((n) => n.revisionDue).length,
      lowConfidence: nodes.filter((n) => n.lowConfidenceMastery).length,
      questionsAvailable: nodes.reduce((n, c) => n + c.questionsAvailable, 0),
      questionsSeen: nodes.reduce((n, c) => n + c.questionsSeen, 0),
      averageMastery: assessed.length
        ? Math.round(assessed.reduce((n, c) => n + c.masteryScore, 0) / assessed.length)
        : null,
    },
    sections,
  });
});

export default router;
