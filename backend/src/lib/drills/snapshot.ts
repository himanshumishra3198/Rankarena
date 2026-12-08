import prisma from "../prisma";
import type { Difficulty, Exam, Language, QuestionType, Subject } from "../../generated/prisma/enums";
import { localizeQuestion } from "../i18n";
import { revealAnswer, stripAnswerKey, type Markable } from "../answers";

/**
 * A question, frozen as it was asked.
 *
 * ── Why ────────────────────────────────────────────────────────────────
 *
 * The brief asks that "historical drill results remain consistent even if
 * administrators modify questions later", and to reuse question versioning
 * if there is any. There is none: `questions` is edited in place, and a
 * question report resolved by fixing an answer key rewrites the key for every
 * attempt ever marked against it. For a contest that is handled by the
 * contest being over and its score already stored. A drill keeps a
 * question-by-question review for ever, so the same edit would silently
 * change what a candidate was shown last month — and could flip a question
 * they got right into one they got wrong.
 *
 * So every drill question carries a copy: the stem, the options, the key, the
 * solution, the passage and every translation, as they stood at generation.
 * The snapshot is what the drill serves, what the answer is marked against,
 * and what the review reads. The live question is consulted for exactly one
 * thing after generation — nothing. It exists on the row only so the cooldown
 * knows what the candidate has seen.
 *
 * This also settles two of the brief's edge cases outright: a question
 * modified after generation keeps its old form within drills already built,
 * and a question deleted outright leaves its drill history whole (the foreign
 * key is ON DELETE SET NULL).
 *
 * ── Versioning the snapshot itself ─────────────────────────────────────
 *
 * `v` is the snapshot's own shape version. A reader must cope with every
 * version it has ever written, because these rows are permanent; adding a
 * field means a new version number and a default for the old ones.
 */

export const SNAPSHOT_VERSION = 1;

export interface SnapshotTranslation {
  text: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  solution: string | null;
  structuredData: unknown;
}

export interface SnapshotPassage {
  id: string;
  title: string;
  content: string;
  type: "TEXT" | "TABLE";
  tableData: unknown;
  translations: Partial<Record<Language, { title: string; content: string; tableData: unknown }>>;
}

export interface DrillQuestionSnapshot {
  v: number;
  questionId: string;
  questionType: QuestionType;
  exam: Exam;
  subject: Subject;
  topic: string | null;
  difficulty: Difficulty;
  text: string;
  imageUrl: string | null;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  /** Single-choice key. Null for multiple-select, which uses answerConfig. */
  correctOption: string | null;
  answerConfig: unknown;
  solution: string | null;
  structuredData: unknown;
  passage: SnapshotPassage | null;
  translations: Partial<Record<Language, SnapshotTranslation>>;
}

/** Everything the snapshot needs, in one query, for a batch of questions. */
export async function readSnapshots(questionIds: string[]): Promise<Map<string, DrillQuestionSnapshot>> {
  if (questionIds.length === 0) return new Map();

  const rows = await prisma.question.findMany({
    where: { id: { in: questionIds } },
    select: {
      id: true,
      questionType: true,
      exam: true,
      subject: true,
      topic: true,
      difficulty: true,
      text: true,
      imageUrl: true,
      optionA: true,
      optionB: true,
      optionC: true,
      optionD: true,
      correctOption: true,
      answerConfig: true,
      solution: true,
      structuredData: true,
      // Every language, not just the one being served. The drill is frozen
      // once; a candidate who switches to Hindi mid-session must still get a
      // translated question rather than a snapshot that only speaks English.
      translations: {
        select: {
          language: true,
          text: true,
          optionA: true,
          optionB: true,
          optionC: true,
          optionD: true,
          solution: true,
          structuredData: true,
        },
      },
      passage: {
        select: {
          id: true,
          title: true,
          content: true,
          type: true,
          tableData: true,
          translations: { select: { language: true, title: true, content: true, tableData: true } },
        },
      },
    },
  });

  const out = new Map<string, DrillQuestionSnapshot>();
  for (const r of rows) {
    const translations: Partial<Record<Language, SnapshotTranslation>> = {};
    for (const t of r.translations) {
      translations[t.language] = {
        text: t.text,
        optionA: t.optionA,
        optionB: t.optionB,
        optionC: t.optionC,
        optionD: t.optionD,
        solution: t.solution,
        structuredData: t.structuredData ?? null,
      };
    }

    const passage: SnapshotPassage | null = r.passage
      ? {
          id: r.passage.id,
          title: r.passage.title,
          content: r.passage.content,
          type: r.passage.type,
          tableData: r.passage.tableData ?? null,
          translations: Object.fromEntries(
            r.passage.translations.map((pt) => [
              pt.language,
              { title: pt.title, content: pt.content, tableData: pt.tableData ?? null },
            ]),
          ),
        }
      : null;

    out.set(r.id, {
      v: SNAPSHOT_VERSION,
      questionId: r.id,
      questionType: r.questionType,
      exam: r.exam,
      subject: r.subject,
      topic: r.topic,
      difficulty: r.difficulty,
      text: r.text,
      imageUrl: r.imageUrl,
      optionA: r.optionA,
      optionB: r.optionB,
      optionC: r.optionC,
      optionD: r.optionD,
      correctOption: r.correctOption,
      answerConfig: r.answerConfig ?? null,
      solution: r.solution,
      structuredData: r.structuredData ?? null,
      passage,
      translations,
    });
  }
  return out;
}

/** What `evaluate()` needs, read off the snapshot rather than the live row. */
export function markableOfSnapshot(s: DrillQuestionSnapshot): Markable {
  return {
    questionType: s.questionType,
    exam: s.exam,
    correctOption: s.correctOption,
    answerConfig: s.answerConfig,
    // A drill is not marked out of anything: there is no score, no negative
    // marking and no leaderboard. One mark apiece makes `evaluate` report
    // right or wrong, which is all a drill asks of it.
    marks: 1,
    negativeMarks: 0,
  };
}

/**
 * The snapshot as a question a candidate can read, in one language.
 *
 * Reshaped into the form `localizeQuestion` already takes, rather than a
 * second implementation of the fallback rules: a missing translation falls
 * back to English with `translated: false`, exactly as it does in a contest
 * and a mock, so the client's existing "only available in English" note works
 * here with no change.
 */
export function localizeSnapshot(s: DrillQuestionSnapshot, language: Language) {
  const t = s.translations[language];
  const pt = s.passage?.translations[language];

  const localized = localizeQuestion(
    {
      id: s.questionId,
      questionType: s.questionType,
      exam: s.exam,
      subject: s.subject,
      topic: s.topic,
      difficulty: s.difficulty,
      text: s.text,
      imageUrl: s.imageUrl,
      optionA: s.optionA,
      optionB: s.optionB,
      optionC: s.optionC,
      optionD: s.optionD,
      solution: s.solution,
      structuredData: s.structuredData,
      answerConfig: s.answerConfig,
      correctOption: s.correctOption,
      translations: t ? [t] : [],
      passage: s.passage
        ? {
            id: s.passage.id,
            title: s.passage.title,
            content: s.passage.content,
            type: s.passage.type,
            tableData: s.passage.tableData,
            translations: pt ? [pt] : [],
          }
        : null,
    },
    language,
  );

  return localized;
}

/** The languages a snapshot can actually be read in. */
export function snapshotLanguages(s: DrillQuestionSnapshot): Language[] {
  return ["EN", ...(Object.keys(s.translations) as Language[])];
}

/**
 * One question on its way to a candidate who has not answered it yet.
 *
 * Three things are withheld, not two. `stripAnswerKey` removes the key
 * itself — `correctOption`, and `answerConfig`, which for multiple-select
 * literally lists the right options. The written solution has to go as well:
 * it is prose explaining how the answer is reached and usually states it
 * outright, so shipping it with the question would hand over the answer by
 * the back door. A drill is explicit that explanations appear after the
 * candidate has committed, and this is where that is enforced.
 *
 * `hasSolution` survives, so the client can tell a candidate whether an
 * explanation is coming once they answer.
 */
export function presentUnanswered(s: DrillQuestionSnapshot, language: Language) {
  const { solution, ...rest } = stripAnswerKey(localizeSnapshot(s, language));
  void solution;
  return { ...rest, hasSolution: !!s.solution };
}

/**
 * One question on its way to a candidate who has answered it.
 *
 * The key and the written solution come with it — that is the entire point of
 * a drill, and the one thing that distinguishes it from a mock test. It is
 * only ever reached through a path that has confirmed an attempt exists.
 */
export function presentAnswered(s: DrillQuestionSnapshot, language: Language) {
  return { ...localizeSnapshot(s, language), ...revealAnswer(s) };
}

/** Narrows a stored JSON column back to a snapshot. */
export function asSnapshot(raw: unknown): DrillQuestionSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as DrillQuestionSnapshot;
  return typeof s.questionId === "string" && typeof s.questionType === "string" ? s : null;
}
