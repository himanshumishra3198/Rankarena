import { readFileSync, writeFileSync } from "node:fs";
import prisma from "../lib/prisma";
import redis from "../lib/redis";
import { calibrateDifficulty, seedHeuristicDifficulty } from "../lib/drills/calibrateDifficulty";
import { DEFAULT_CALIBRATION } from "../lib/difficulty";
import { bustDrillPool } from "../lib/drills/pool";
import type { Difficulty } from "../generated/prisma/enums";

/**
 * Gives the question bank a difficulty spread, and keeps it honest.
 *
 *   npx ts-node src/scripts/calibrateDifficulty.ts                dry run, prints a report
 *   npx ts-node src/scripts/calibrateDifficulty.ts --apply        seeds estimates + calibrates
 *   npx ts-node src/scripts/calibrateDifficulty.ts --apply --calibrate-only
 *   npx ts-node src/scripts/calibrateDifficulty.ts --undo <file>
 *
 * Dry run is the default, as with the topic classifier: this rewrites the
 * column the drill engine's whole ladder reads from, and the right order is
 * look, agree, then write.
 *
 * Two things happen, and they are not the same kind of thing:
 *
 *   seeding      every question still marked IMPORTED gets a provisional
 *                difficulty from its topic and the shape of its stem, stamped
 *                HEURISTIC so nothing mistakes it for a measurement
 *
 *   calibration  every question with enough real attempts behind it gets the
 *                measured band — share correct among those who answered —
 *                stamped CALIBRATED
 *
 * Calibration runs on its own schedule once the server is up, so this script
 * exists for the first seeding and for forcing a pass by hand. Running it
 * twice changes nothing the second time.
 *
 * Applying writes a JSON record of every id it moved and what it moved from.
 * `--undo` puts those back, source and all.
 */

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const CALIBRATE_ONLY = args.includes("--calibrate-only");
const UNDO = args.indexOf("--undo") >= 0 ? args[args.indexOf("--undo") + 1] : null;

interface UndoRecord {
  at: string;
  rows: { id: string; difficulty: Difficulty; difficultySource: string }[];
}

async function undo(file: string) {
  const record = JSON.parse(readFileSync(file, "utf8")) as UndoRecord;
  let restored = 0;
  for (const r of record.rows) {
    await prisma.question.update({
      where: { id: r.id },
      data: { difficulty: r.difficulty, difficultySource: r.difficultySource as never },
    });
    restored++;
  }
  await bustDrillPool();
  console.log(`Restored the difficulty on ${restored} question(s).`);
}

async function main() {
  if (UNDO) return undo(UNDO);

  console.log(APPLY ? "Applying.\n" : "Dry run. Nothing will be written.\n");

  // The state before anything moves, so the report can show the shape of the
  // change rather than just the end result.
  const before = await spread();
  report("Before", before);

  // Captured before the writes, because afterwards the old values are gone.
  // Only rows this run could possibly touch: anything still on an importer's
  // default, plus everything with enough attempts to be recalibrated.
  const undoRows = APPLY
    ? await prisma.question.findMany({
        where: {
          OR: [
            CALIBRATE_ONLY ? { id: "" } : { difficultySource: "IMPORTED", difficulty: "MEDIUM" },
            { stats: { answered: { gte: DEFAULT_CALIBRATION.minAnswered } } },
          ],
        },
        select: { id: true, difficulty: true, difficultySource: true },
      })
    : [];

  if (!CALIBRATE_ONLY) {
    const seeded = await seedHeuristicDifficulty(APPLY);
    console.log("── Provisional estimates (HEURISTIC) ──────────────────────");
    console.log(`Questions still on an importer's default : ${seeded.considered}`);
  console.log(`  (MEDIUM and unjudged; a question already`);
  console.log(`   marked easy or hard was somebody's call)`);
    console.log(`Whose band would change                  : ${seeded.changed}`);
    console.log(
      `Resulting spread                         : ` +
        `${seeded.spread.EASY} easy / ${seeded.spread.MEDIUM} medium / ${seeded.spread.HARD} hard`,
    );
    const signals = Object.entries(seeded.bySignal).sort((a, b) => b[1] - a[1]);
    if (signals.length) {
      console.log("Signals that fired:");
      for (const [name, n] of signals) console.log(`  ${name.padEnd(18)} ${n}`);
    }
    console.log();
  }

  const outcome = await calibrateDifficulty({ apply: APPLY });
  console.log("── Measured difficulty (CALIBRATED) ───────────────────────");
  console.log(`Questions with at least one attempt      : ${outcome.measured}`);
  console.log(`Enough attempts to move a band           : ${outcome.changed}`);
  console.log(`Measured, and the stored band was right   : ${outcome.confirmed}`);
  console.log(`Measured but too near a boundary to move : ${outcome.withheld}`);
  console.log(`Measured but left alone (an admin's call): ${outcome.adminOverrides}`);
  console.log(`  (a band needs ${DEFAULT_CALIBRATION.minAnswered} answered attempts behind it)`);

  if (outcome.changes.length) {
    console.log("\nWhat the attempts moved:");
    for (const c of outcome.changes.slice(0, 20)) {
      console.log(`  ${c.from.padEnd(6)} → ${c.to.padEnd(6)}  ${String(c.rate).padStart(3)}% correct over ${c.answered}`);
    }
    if (outcome.changes.length > 20) console.log(`  … and ${outcome.changes.length - 20} more`);
  }

  if (outcome.disagreements.length) {
    console.log("\nWhere the data disagrees with an admin (left as the admin set it):");
    for (const d of outcome.disagreements.slice(0, 20)) {
      console.log(`  stored ${d.admin.padEnd(6)} / data says ${d.suggested.padEnd(6)}  ${d.rate}% over ${d.answered}`);
    }
  }
  console.log();

  if (APPLY) {
    const file = `difficulty-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const record: UndoRecord = { at: new Date().toISOString(), rows: undoRows as UndoRecord["rows"] };
    writeFileSync(file, JSON.stringify(record, null, 2));
    console.log(`Undo record written to ${file}`);
    report("After", await spread());
  } else {
    console.log("Re-run with --apply to write it.");
  }
}

async function spread() {
  const [bands, sources] = await Promise.all([
    prisma.question.groupBy({ by: ["difficulty"], _count: { _all: true } }),
    prisma.question.groupBy({ by: ["difficultySource"], _count: { _all: true } }),
  ]);
  return {
    bands: Object.fromEntries(bands.map((b) => [b.difficulty, b._count._all])) as Record<string, number>,
    sources: Object.fromEntries(sources.map((s) => [s.difficultySource, s._count._all])) as Record<string, number>,
  };
}

function report(label: string, s: Awaited<ReturnType<typeof spread>>) {
  const b = s.bands;
  const o = s.sources;
  console.log(`── ${label} ───────────────────────────────────────────────`);
  console.log(`Bands   : ${b.EASY ?? 0} easy / ${b.MEDIUM ?? 0} medium / ${b.HARD ?? 0} hard`);
  console.log(
    `Sources : ${o.IMPORTED ?? 0} imported / ${o.HEURISTIC ?? 0} estimated / ` +
      `${o.CALIBRATED ?? 0} measured / ${o.ADMIN ?? 0} set by hand`,
  );
  console.log();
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
