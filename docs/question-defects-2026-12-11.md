# Question defects found while writing solutions

Solving 274 released questions *without* the answer key in view turned up
fifteen that are wrong in the bank itself. Nothing here was written to the
database — the import refuses to write on a disagreement — so every item
below is still live and still wrong for candidates.

Two kinds, and they need different fixes.

## Mis-keyed questions (7)

The stored answer is not the right one. Each was verified by construction or
by testing every option, not by argument.

| Question | Stored | Correct | Why |
|---|---|---|---|
| `05916766` | B (9 hrs) | **D (15)** | Pipes: with first = 9, the second is 4 and the third is 0 hours. 15/10/6 satisfies every condition: 1/15 + 1/10 = 1/6. |
| `147bff59` | D (16 cm) | **C (10)** | Medians at right angles: AG = ⅔·12 = 8, BG = ⅔·9 = 6, so AB = √(64+36) = 10. A full coordinate construction gives AD = 12, BE = 9 and AB = 10 exactly. |
| `40dca3ba` | A (922) | **C (924)** | After swapping signs: 6408 ÷ 8 − 27 + 15 × 10 = 801 − 27 + 150 = 924. No reading of the expression produces 922. |
| `5deb94e4` | B (₹25,500) | **A (₹20,000)** | At 10% compounded, CI₄ − CI₂ = 0.2541P. With P = 20,000 that is exactly ₹5,082; with 25,500 it is ₹6,479.55. |
| `7fe4687d` | C (28°) | **A (56°)** | The key gives the inscribed angle, not the arc. Arc AC = 56° yields ∠APC = 62° as stated; 28° would give 76°. |
| `8a9d270d` | D (13:12) | **B (11:8)** | √(1.21×0.09) = 0.33 and √(0.16×0.36) = 0.24, so the ratio is 33:24 = 11:8. |
| `90b53e81` | B (10.5 m²) | **D (11.52)** | Area of a square from its diagonal is d²/2 = 4.8²/2 = 11.52. |

**These are the urgent ones.** A candidate who reasons correctly is currently
marked wrong, and the difficulty calibration reads that as evidence the
question is hard.

## Questions whose options belong to a different question (8)

The stem and the option set do not match. No key change will fix these —
the options have to be replaced.

| Question | Problem |
|---|---|
| `0ceed1e9` | Asks for a time in years to 2 d.p.; options are ₹4500/4000/5000/4200. A duplicate of the same stem elsewhere has the right options (35.5 / 27.33 / 42.78 / 39.67). |
| `29387c44` | Angles in ratio 17:13:15 give a difference of 16°; options are 45/30/75/90. A duplicate carries 24/20/16/12. |
| `30f6d168` | Asks how LABOR is written in a letter code; options are 43/13/29/21. The code gives MZCNS. |
| `707b5e90` | Asks which digits make 72864*$ divisible by 8 and 5; options are percentages. |
| `78bd5243` | Asks how many times two walkers cross in 90 minutes; options are 200/600/400/350. A duplicate carries 3/7/10/5. |
| `78f40792` | A syllogism question containing only the instruction paragraph — the statements and conclusions are missing entirely. |
| `866c6193` | Asks for a one-word substitute for "loud enough to be heard" (audible); the options are the four for "munificent". |
| `8cdc0b14` | Right triangle with sides (x−1), (x−1), (x+3) — no option fits. Almost certainly meant to read (x+1), which gives x = 7 and a hypotenuse of 10. |

## A pattern worth noting

Five of the eight are **duplicated stems where one copy kept the right
options and the other did not**. That points at the import rather than at
the questions: somewhere a stem and an option set were paired up by position
and slipped by one. It is worth checking whether more duplicates exist that
happen to have plausible-looking wrong options, since those would not be
caught by anything here.

## How these were found

See `docs/generated-solutions.md`. The export withholds `correctOption`, each
solution names the answer it argues for, and the import compares that to the
stored key. A disagreement is reported rather than written — which is the
only reason these surfaced at all, since nothing else on the platform
re-derives an answer.
