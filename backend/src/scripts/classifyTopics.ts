import { writeFileSync } from "node:fs";
import prisma from "../lib/prisma";
import redis from "../lib/redis";
import { classifyTopic, plainText, type Confidence } from "../lib/topicRules";
import { TOPICS_BY_SUBJECT, type Subject } from "../lib/topics";
import { bustDrillPool } from "../lib/drills/pool";

/**
 * Labels the untagged question bank with syllabus topics.
 *
 *   npx ts-node src/scripts/classifyTopics.ts              dry run, prints a report
 *   npx ts-node src/scripts/classifyTopics.ts --apply      writes HIGH confidence only
 *   npx ts-node src/scripts/classifyTopics.ts --apply --include-medium
 *   npx ts-node src/scripts/classifyTopics.ts --undo <file>
 *
 * Dry run is the default on purpose: this rewrites the column every adaptive
 * feature reads, and the right order is look, agree, then write.
 *
 * Only ever touches SSC CGL questions whose topic is NULL. It will not
 * overwrite a label somebody chose by hand, and it leaves CAT alone — that
 * exam is labelled with tags, not this column.
 *
 * Applying writes a JSON record of every id it changed. `--undo` reads that
 * back and clears exactly those rows, which is the whole of the rollback: the
 * previous value was always NULL, because that is the only thing this script
 * will touch.
 */

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const INCLUDE_MEDIUM = args.includes("--include-medium");
const UNDO = args.indexOf("--undo") >= 0 ? args[args.indexOf("--undo") + 1] : null;
const SAMPLE = Number(args[args.indexOf("--sample") + 1]) || 2;

interface Row {
  id: string;
  subject: Subject;
  text: string;
  questionType: string;
  passageId: string | null;
}

async function undo(file: string) {
  const record = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as { ids: string[] };
  const result = await prisma.question.updateMany({
    where: { id: { in: record.ids }, exam: "SSC_CGL" },
    data: { topic: null },
  });
  await bustDrillPool();
  console.log(`Cleared the topic on ${result.count} question(s).`);
}

async function main() {
  if (UNDO) {
    await undo(UNDO);
    return;
  }

  const rows = (await prisma.question.findMany({
    where: { exam: "SSC_CGL", topic: null },
    select: { id: true, subject: true, text: true, questionType: true, passageId: true },
  })) as Row[];

  console.log(`\nUntagged SSC CGL questions: ${rows.length}\n`);
  if (rows.length === 0) return;

  const byTopic = new Map<string, { rule: string; confidence: Confidence; ids: string[]; samples: string[] }>();
  const unmatched: Row[] = [];

  for (const r of rows) {
    const hit = classifyTopic({
      subject: r.subject,
      text: r.text,
      questionType: r.questionType,
      hasPassage: r.passageId !== null,
    });
    if (!hit) {
      unmatched.push(r);
      continue;
    }
    const key = `${r.subject} / ${hit.topic}`;
    const bucket = byTopic.get(key) ?? { rule: hit.rule, confidence: hit.confidence, ids: [], samples: [] };
    bucket.ids.push(r.id);
    if (bucket.samples.length < SAMPLE) bucket.samples.push(plainText(r.text).slice(0, 95));
    byTopic.set(key, bucket);
  }

  // ── The report ─────────────────────────────────────────────────────────
  const ordered = [...byTopic.entries()].sort(
    (a, b) => a[0].localeCompare(b[0]) || b[1].ids.length - a[1].ids.length,
  );

  let high = 0;
  let medium = 0;
  for (const [key, b] of ordered) {
    if (b.confidence === "HIGH") high += b.ids.length;
    else medium += b.ids.length;
    console.log(`${b.confidence === "HIGH" ? "  " : "~ "}${key.padEnd(52)} ${String(b.ids.length).padStart(4)}  [${b.rule}]`);
    for (const s of b.samples) console.log(`      · ${s}`);
  }

  const total = rows.length;
  console.log(`\n  HIGH confidence : ${high}  (${pct(high, total)})`);
  console.log(`~ MEDIUM          : ${medium}  (${pct(medium, total)})`);
  console.log(`  unmatched       : ${unmatched.length}  (${pct(unmatched.length, total)})\n`);

  // What is left over, by section — this is the queue a human still has to
  // work through, and its size is the number that decides whether this was
  // worth doing.
  const residue = new Map<string, number>();
  for (const r of unmatched) residue.set(r.subject, (residue.get(r.subject) ?? 0) + 1);
  if (unmatched.length) {
    console.log("Unmatched, by section:");
    for (const [subject, n] of [...residue].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${subject.padEnd(12)} ${String(n).padStart(4)}`);
    }
    console.log("\nA few of them:");
    for (const r of unmatched.slice(0, 8)) {
      console.log(`  ${r.subject.padEnd(10)} ${plainText(r.text).slice(0, 88)}`);
    }
    console.log();
  }

  // Coverage after, so the effect on the thing that matters is visible
  // before anything is written.
  await report(rows, byTopic, INCLUDE_MEDIUM);

  if (!APPLY) {
    console.log("Dry run. Nothing was written. Re-run with --apply to write HIGH confidence labels.\n");
    return;
  }

  // ── Writing ────────────────────────────────────────────────────────────
  const toWrite = ordered.filter(([, b]) => b.confidence === "HIGH" || INCLUDE_MEDIUM);
  const changed: string[] = [];

  for (const [key, b] of toWrite) {
    const topic = key.split(" / ")[1];
    // One statement per topic rather than per question: a thousand updates is
    // a thousand round trips, and every row in a batch gets the same value.
    const result = await prisma.question.updateMany({
      where: { id: { in: b.ids }, exam: "SSC_CGL", topic: null },
      data: { topic },
    });
    changed.push(...b.ids);
    console.log(`wrote ${String(result.count).padStart(4)}  ${key}`);
  }

  const file = `topic-classification-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify({ when: new Date().toISOString(), ids: changed }, null, 2));
  await bustDrillPool();

  console.log(`\nWrote ${changed.length} labels. Undo record: ${file}`);
  console.log(`Roll back with: npx ts-node src/scripts/classifyTopics.ts --undo ${file}\n`);
}

/** How many questions each topic would hold once this is applied. */
async function report(
  rows: Row[],
  byTopic: Map<string, { confidence: Confidence; ids: string[] }>,
  includeMedium: boolean,
) {
  const existing = await prisma.question.groupBy({
    by: ["subject", "topic"],
    where: { exam: "SSC_CGL", topic: { not: null } },
    _count: { _all: true },
  });

  const after = new Map<string, number>();
  for (const e of existing) after.set(`${e.subject} / ${e.topic}`, e._count._all);
  for (const [key, b] of byTopic) {
    if (b.confidence === "MEDIUM" && !includeMedium) continue;
    after.set(key, (after.get(key) ?? 0) + b.ids.length);
  }

  // The syllabus entries that would still hold nothing: a drill cannot train
  // a concept with no questions behind it, so these are the content gaps.
  const empty: string[] = [];
  for (const subject of Object.keys(TOPICS_BY_SUBJECT) as Subject[]) {
    for (const topic of TOPICS_BY_SUBJECT[subject]) {
      if (!after.has(`${subject} / ${topic}`)) empty.push(`${subject} / ${topic}`);
    }
  }

  const thin = [...after.entries()].filter(([, n]) => n < 6).sort((a, b) => a[1] - b[1]);

  console.log(`Concepts that would hold questions : ${after.size}`);
  console.log(`Concepts with fewer than 6         : ${thin.length}`);
  console.log(`Syllabus entries still empty       : ${empty.length}`);
  if (empty.length) console.log(`  ${empty.slice(0, 10).join("\n  ")}${empty.length > 10 ? "\n  …" : ""}`);
  console.log();
}

function pct(n: number, total: number): string {
  return `${Math.round((n / Math.max(total, 1)) * 100)}%`;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
    await redis.quit().catch(() => {});
  });
