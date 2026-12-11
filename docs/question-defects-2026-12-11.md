# Question defects found while writing solutions

Every released question in the bank that is text-only, has a single answer
key and carries no image — 506 of them — was solved **without the key in
view**, and the answer compared afterwards. 473 matched and were written.
The 33 that did not are catalogued here.

Nothing below was written to the database; the import refuses on a
disagreement. Every item is still live and still wrong.

Three groups, needing three different fixes.

## 1. Mis-keyed questions (13)

The stored answer is not the right one. Each was verified by construction, by
exhaustive check, or by testing every option — not by argument.

| Question | Stored | Correct | Why |
|---|---|---|---|
| `05916766` | B (9 hrs) | **D (15)** | With the first pipe at 9, the third would fill the tank in 0 hours. 15/10/6 satisfies every condition: 1/15 + 1/10 = 1/6. |
| `147bff59` | D (16 cm) | **C (10)** | Medians at right angles: AG = ⅔·12 = 8, BG = ⅔·9 = 6, AB = √(64+36) = 10. A coordinate construction reproduces AD = 12, BE = 9 and AB = 10 exactly. |
| `40dca3ba` | A (922) | **C (924)** | 6408 ÷ 8 − 27 + 15 × 10 = 924. No reading of the expression yields 922. |
| `5deb94e4` | B (₹25,500) | **A (₹20,000)** | At 10% compounded, CI₄ − CI₂ = 0.2541P. P = 20,000 gives exactly ₹5,082; 25,500 gives ₹6,479.55. |
| `7fe4687d` | C (28°) | **A (56°)** | The key gives the inscribed angle, not the arc. Arc = 56° produces ∠APC = 62° as stated; 28° would give 76°. |
| `8a9d270d` | D (13:12) | **B (11:8)** | √(1.21×0.09) = 0.33 and √(0.16×0.36) = 0.24, so 33:24 = 11:8. |
| `90b53e81` | B (10.5 m²) | **D (11.52)** | Area from the diagonal is d²/2 = 4.8²/2 = 11.52. |
| `bd22bd89` | D (₹2,800) | **A (₹3,060)** | 5000 × 0.8 × 0.85 × 0.9 = 3060. A second copy of this question (`1695eb82`) offers the identical options in the identical order and is keyed A. |
| `b94b5939` | D (iv) | **B (iii)** | Only option iii makes A both K's child and female. Its duplicate `bdf5d3f7` carries the same options and is keyed B. |
| `c3b4a7ee` | B (Padma Bhushan) | **A (Padma Vibhushan)** | Hariprasad Chaurasia received the Padma Bhushan in 1992 and the Padma Vibhushan in 2000; the question asks about 2000. |
| `e9564216` | D (only I, II) | **A (all three)** | All bottles are jugs; some bottles are flasks; all flasks are bins. The bottle-flask overlap makes all three conclusions hold — confirmed true in all 269,297 models of the premises. |
| `f9c0ee5f` | D (12% loss) | **A (10% profit)** | The mixture costs ₹96/kg and sells at ₹105.60. Selling above cost cannot be a loss. |
| `fd24d778` | D (Stomach : Blindness) | **B (Iron : Anaemia)** | Calcium : Osteomalacia is nutrient to deficiency disease. The keyed pair is not a relationship at all. |

**These are the urgent ones.** A candidate reasoning correctly is marked
wrong today, and the difficulty calibration reads that failure as evidence
the question is hard.

## 2. Questions whose options belong to a different question (14)

No key change fixes these — the options themselves have to be replaced.

| Question | Problem |
|---|---|
| `0ceed1e9` | Asks for a time in years to 2 d.p.; options are ₹4500/4000/5000/4200. |
| `29387c44` | Angles in ratio 17:13:15 differ by 16°; options are 45/30/75/90. |
| `30f6d168` | Asks how LABOR is coded; options are 43/13/29/21. The code gives MZCNS. |
| `707b5e90` | Asks which digits make 72864*$ divisible by 8 and 5; options are percentages. |
| `78bd5243` | Asks how many crossings in 90 minutes; options are 200/600/400/350. |
| `78f40792` | A syllogism containing only the instruction paragraph — statements and conclusions are both missing. |
| `866c6193` | Asks the one-word substitute for "loud enough to be heard"; the options are the four for "munificent". |
| `8cdc0b14` | Right triangle with sides (x−1), (x−1), (x+3) — no option fits. Reading the second as (x+1) gives x = 7 and a hypotenuse of 10. |
| `dad9b0b0` | A letter-cluster series; the options are anagram words (TROFENU, ENUTROF…). |
| `dd67e139` | The series 16, 36, 64, ?, ? — the options are verbs (Cry, Run, Sleep, Play). |
| `ee82a709` | Asks how many of BINDER's six letters keep their position; options are 16/12/10/14. |
| `f13ebfae` | A sign-swap sum evaluating to 75; options are 9/6/8/4. |
| `f347104f` | The correct triad (22, 45, 91) is printed as **both** option A and option B. |
| `fb3ef405` | A four-letter cluster series; the options are single letters (M, T, R, F). |

Ten of these fourteen are **duplicated stems where one copy kept the right
options and the other did not**. That points at the import rather than at the
questions: somewhere a stem and an option set were paired by position and
slipped by one.

Worth knowing: a sweep for duplicate questions whose copies point at
*different answer text* found exactly one across the whole bank
(`bd22bd89` / `1695eb82`). So the mis-keys are not systematically a duplicate
problem — only the wrong-option-set defects are.

## 3. Six left unwritten on my own uncertainty

Not defects — questions where my answer disagreed with the key and the key is
probably right. Listed for completeness, since they still have no solution:
the Lata Mangeshkar Award 2020 composer duo, the 2021 World Wrestling
Championship silver medallist, what gave the cotton textile industry its
post-independence impetus, a motorboat question whose intended rounding is
unclear, which dynasty the Pushyabhutis defeated, and which states celebrate
Vishu.

## How these were found

See `docs/generated-solutions.md`. The export withholds `correctOption`, each
solution names the answer it argues for, and the import compares that to the
stored key. A disagreement is reported rather than written — which is the
only reason any of this surfaced, since nothing else on the platform
re-derives an answer.
