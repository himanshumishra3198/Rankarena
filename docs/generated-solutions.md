# Generated solutions

About half the released question bank arrived with no explanation. A drill
reveals the solution once a candidate has committed to an answer, so a
question without one tells them they were wrong and moves on — which is the
one thing practice is supposed to avoid.

This is the pipeline that fills that gap, and the reason its output can be
trusted at all.

## The problem with generating explanations

A model shown "the answer is B" will reliably produce a confident paragraph
ending in B, whether or not the reasoning holds. The paragraph reads exactly
the same when the working is sound and when it is invented, which makes it
worthless as practice material and actively harmful as exam preparation: a
candidate who learns a bogus method carries it into the hall.

So the key is withheld.

## Solve blind, then check

```
exportUnsolved.ts  →  questions with no solution, and no answer key
                      ↓
                   solved by hand
                      ↓
importSolutions.ts →  answer compared to the stored key
                      ↓
                   written only on a match
```

`exportUnsolved.ts` selects `text`, the four options, subject and topic — and
deliberately not `correctOption`, `answerConfig` or `solution`. Each entry
coming back names the option its explanation argues for. `importSolutions.ts`
compares that against the key nobody writing it could see, and writes the
solution only where the two agree.

The check is what makes the output usable. It does not prove the prose is
good, only that the conclusion was reached independently and landed in the
right place — which is a far stronger claim than any amount of fluent
explanation on its own.

## What the mismatches are for

A disagreement is never written, and it is not automatically a bad solution.
It is one of two things, and both want a human:

- **the reasoning is wrong** — discarded, which is what happens
- **the question is mis-keyed** — and this is the only sweep on the platform
  that would ever surface it

The first batch of 39 produced 38 matches and one disagreement, and the
disagreement was the second kind. A pipes-and-cisterns question stored `B`
(9 hours); the only option satisfying the stem is `D` (15 hours), and `B`
would require the third pipe to fill the tank in zero hours. Candidates
answering that question correctly were being marked wrong.

Mismatches are therefore printed in full rather than counted.

## What is excluded, and why

- **Anything with an image.** Not just `imageUrl` — this bank embeds pictures
  straight into the stem and into individual options. A dice-net question
  whose figure is an inline `<img>` cannot be solved from text at all, and
  the option case is worse: if the right answer *is* the picture, a solution
  reasoned from the three readable options will argue confidently for the
  wrong letter.
- **Questions with no single-choice key**, since there is nothing to check
  against.
- **Questions that already have a solution.** Never overwritten.

Of 545 released questions lacking an explanation, 506 are text-only and
therefore solvable this way.

## Unsolvable questions

An entry may come back with `answer: null` and an `issue` describing why. The
import reports these and writes nothing. They are real: one question in the
first batch asks for a time in years, rounded to two decimal places, and
offers four rupee amounts — its options belong to a different question
entirely.

## Provenance

`questions.solution_source` records who wrote each explanation:

| Source | Meaning |
|---|---|
| `IMPORTED` | Came with the question |
| `ADMIN` | A person wrote it, or corrected a generated one |
| `GENERATED` | Written by this pipeline and answer-checked |

Editing a solution on the admin question form moves it to `ADMIN`. That is
how a generated solution graduates: somebody reads it, fixes a line, saves,
and it leaves the review queue because it now has a person behind it. Posting
the identical text back is not an edit and does not claim it.

The admin panel's **Solutions** tab shows the split and lists the generated
ones for review, so the batch could be judged — or withdrawn wholesale — on
evidence rather than on faith.

## Rendering safety

These solutions arrive from a file rather than from the admin's own keyboard,
and they are rendered as HTML. `sanitizeSolution` strips them to a short tag
allowlist (`p`, `br`, `b`, `i`, `ul`, `ol`, `li`, `sup`, `sub`, `code`, and
their emphatic twins) with **no attributes at all**. Attribute-free is
deliberate rather than lazy: none of these solutions needs one, and allowing
even `class` means maintaining a judgement about which values are safe. An
empty allowance needs no such judgement.

## Running it

```
npx ts-node src/scripts/exportUnsolved.ts out.json --limit 40 [--subject QUANT]
npx ts-node src/scripts/importSolutions.ts solved.json            # dry run
npx ts-node src/scripts/importSolutions.ts solved.json --apply
npx ts-node src/scripts/importSolutions.ts --undo <record.json>
```

Dry run is the default, and `--apply` writes an undo record naming every row
it touched.

## Limitations

- **Hindi.** 540 of these questions have a Hindi translation, and none of the
  generated solutions is translated. A Hindi reader falls back to the English
  solution, which is usable but not equal treatment.
- **The check proves the answer, not the explanation.** A solution could reach
  the right option by a route a teacher would not endorse. That is what the
  review list is for.
- **Images are untouched.** 39 released questions carry their working or their
  options as pictures and are outside this pipeline entirely.
