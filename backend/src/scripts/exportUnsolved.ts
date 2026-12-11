import { writeFileSync } from "node:fs";
import prisma from "../lib/prisma";
import redis from "../lib/redis";
import { ONLY_SAFE_TO_REVEAL } from "../lib/questionSafety";

/**
 * Exports released questions that have no solution — without the answer key.
 *
 *   npx ts-node src/scripts/exportUnsolved.ts out.json --limit 40 --subject QUANT
 *
 * The omission is the point. A solution is only worth writing if it is
 * reasoned out, and a model shown "the answer is B" will reliably produce a
 * paragraph ending in B whether or not the reasoning holds. Withholding the
 * key turns the import step into a real check: solve it blind, state the
 * answer, and the solution is kept only if that answer matches the one
 * nobody writing it could see.
 *
 * Questions carrying an image are skipped, and "carrying an image" is wider
 * than the `imageUrl` column. This bank embeds pictures straight into the
 * stem and into individual options — a dice-net question whose figure is an
 * inline `<img>`, a trigonometry question whose option A is a rendered
 * fraction. Both are unsolvable from the text, and the option case is the
 * dangerous one: the right answer may be the picture, so a solution reasoned
 * from the three readable options could argue confidently for the wrong
 * letter. Anything with an `<img>` anywhere is left out.
 */

const args = process.argv.slice(2);
const OUT = args.find((a) => !a.startsWith("--")) ?? "unsolved.json";
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const LIMIT = Math.min(Number(flag("limit")) || 40, 200);
const SUBJECT = flag("subject");
const TOPIC = flag("topic");

async function main() {
  const rows = await prisma.question.findMany({
    where: {
      ...ONLY_SAFE_TO_REVEAL,
      OR: [{ solution: null }, { solution: "" }],
      // A single-choice key is what makes the blind check possible.
      correctOption: { not: null },
      imageUrl: null,
      // The stem and all four options, none of which may embed a picture.
      text: { not: { contains: "<img" } },
      optionA: { not: { contains: "<img" } },
      optionB: { not: { contains: "<img" } },
      optionC: { not: { contains: "<img" } },
      optionD: { not: { contains: "<img" } },
      ...(SUBJECT ? { subject: SUBJECT as never } : {}),
      ...(TOPIC ? { topic: TOPIC } : {}),
    },
    select: {
      id: true,
      subject: true,
      topic: true,
      questionType: true,
      text: true,
      optionA: true,
      optionB: true,
      optionC: true,
      optionD: true,
      structuredData: true,
      passage: { select: { title: true, content: true, tableData: true } },
      // Deliberately absent: correctOption, answerConfig, solution.
    },
    orderBy: { id: "asc" },
    take: LIMIT,
  });

  writeFileSync(OUT, JSON.stringify(rows, null, 2));

  const remaining = await prisma.question.count({
    where: {
      ...ONLY_SAFE_TO_REVEAL,
      OR: [{ solution: null }, { solution: "" }],
      correctOption: { not: null },
      imageUrl: null,
      text: { not: { contains: "<img" } },
      optionA: { not: { contains: "<img" } },
      optionB: { not: { contains: "<img" } },
      optionC: { not: { contains: "<img" } },
      optionD: { not: { contains: "<img" } },
    },
  });
  console.log(`Wrote ${rows.length} question(s) to ${OUT}.`);
  console.log(`${remaining} released question(s) still have no solution.`);
  console.log(`\nNo answer key is in that file — solve them, then feed the`);
  console.log(`answers back through importSolutions.ts, which checks them.`);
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
