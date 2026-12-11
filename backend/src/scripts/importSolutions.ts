import { readFileSync, writeFileSync } from "node:fs";
import prisma from "../lib/prisma";
import redis from "../lib/redis";
import { sanitizeSolution, type SolvedEntry } from "../lib/solutions";

/**
 * Takes solutions written against a blind export and writes the ones that
 * check out.
 *
 *   npx ts-node src/scripts/importSolutions.ts solved.json            dry run
 *   npx ts-node src/scripts/importSolutions.ts solved.json --apply
 *   npx ts-node src/scripts/importSolutions.ts --undo <file>
 *
 * Every entry names the answer the solution argues for. That answer is
 * compared against the stored key — which whoever wrote the solution never
 * saw — and the solution is written only on a match.
 *
 * A mismatch is never written, and it is not automatically an error in the
 * solution. It is one of two things, and both want a human:
 *
 *   the reasoning is wrong    discard it, which is what happens
 *   the question is mis-keyed which is worth finding, and this is the only
 *                             sweep on the platform that would surface it
 *
 * So mismatches are reported in full rather than counted. On a bank where
 * nothing else re-derives the answers, they are the useful output.
 */

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const UNDO = args.indexOf("--undo") >= 0 ? args[args.indexOf("--undo") + 1] : null;
const FILE = args.find((a) => !a.startsWith("--") && a !== UNDO);

interface UndoRecord {
  at: string;
  rows: { id: string; solution: string | null; solutionSource: string }[];
}

async function undo(file: string) {
  const record = JSON.parse(readFileSync(file, "utf8")) as UndoRecord;
  for (const r of record.rows) {
    await prisma.question.update({
      where: { id: r.id },
      data: { solution: r.solution, solutionSource: r.solutionSource as never },
    });
  }
  console.log(`Restored ${record.rows.length} question(s).`);
}

async function main() {
  if (UNDO) return undo(UNDO);
  if (!FILE) {
    console.error("Usage: importSolutions.ts <solved.json> [--apply]");
    process.exitCode = 1;
    return;
  }

  const entries = JSON.parse(readFileSync(FILE, "utf8")) as SolvedEntry[];
  console.log(APPLY ? "Applying.\n" : "Dry run. Nothing will be written.\n");

  const questions = await prisma.question.findMany({
    where: { id: { in: entries.map((e) => e.id) } },
    select: {
      id: true, correctOption: true, solution: true, solutionSource: true,
      subject: true, topic: true, text: true,
    },
  });
  const byId = new Map(questions.map((q) => [q.id, q]));

  const matched: SolvedEntry[] = [];
  const mismatched: { entry: SolvedEntry; key: string; preview: string }[] = [];
  const flagged: { entry: SolvedEntry; preview: string }[] = [];
  const skipped: string[] = [];

  for (const e of entries) {
    const q = byId.get(e.id);
    // Could not be solved. Reported, never written.
    if (e.answer === null) {
      flagged.push({
        entry: e,
        preview: (q?.text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100),
      });
      continue;
    }
    if (!q || !q.correctOption) {
      skipped.push(`${e.id}: no such question, or it has no single-choice key`);
      continue;
    }
    // Never overwrite an explanation that already exists. A question that
    // gained one between the export and now keeps it.
    if (q.solution && q.solution.trim()) {
      skipped.push(`${e.id}: already has a solution`);
      continue;
    }
    const clean = sanitizeSolution(e.solution);
    if (!clean) {
      skipped.push(`${e.id}: empty solution`);
      continue;
    }
    if (e.answer !== q.correctOption) {
      mismatched.push({
        entry: e,
        key: q.correctOption,
        preview: q.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100),
      });
      continue;
    }
    matched.push({ ...e, solution: clean });
  }

  console.log(`Questions in the file   : ${entries.length}`);
  console.log(`Answer matched the key  : ${matched.length}`);
  console.log(`Answer disagreed        : ${mismatched.length}`);
  console.log(`Could not be solved     : ${flagged.length}`);
  console.log(`Skipped                 : ${skipped.length}`);

  if (flagged.length) {
    console.log(`\n── Unsolvable as written — these want a human ──────────────`);
    for (const f of flagged) {
      console.log(`\n  ${f.entry.id}`);
      console.log(`  ${f.preview}`);
      console.log(`  ${f.entry.issue ?? "no reason given"}`);
    }
  }

  if (mismatched.length) {
    console.log(`\n── Disagreements — not written, and worth reading ──────────`);
    for (const m of mismatched) {
      console.log(`\n  ${m.entry.id}`);
      console.log(`  ${m.preview}`);
      console.log(`  solution argues ${m.entry.answer}, key says ${m.key}`);
    }
  }
  if (skipped.length) {
    console.log(`\n── Skipped ────────────────────────────────────────────────`);
    for (const s of skipped.slice(0, 20)) console.log(`  ${s}`);
  }

  if (!APPLY) {
    console.log(`\nRe-run with --apply to write the ${matched.length} that matched.`);
    return;
  }

  const undoRows = matched.map((m) => {
    const q = byId.get(m.id)!;
    return { id: q.id, solution: q.solution, solutionSource: q.solutionSource };
  });

  for (const m of matched) {
    await prisma.question.update({
      where: { id: m.id },
      data: { solution: m.solution, solutionSource: "GENERATED" },
    });
  }

  const out = `solutions-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), rows: undoRows } as UndoRecord, null, 2));
  console.log(`\nWrote ${matched.length} solution(s). Undo record: ${out}`);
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
