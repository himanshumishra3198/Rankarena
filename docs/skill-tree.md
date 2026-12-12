# Skill tree

The syllabus as a map rather than a list: every concept the question bank can
teach, including the ones a candidate has never touched, because the useful
question is "what is left" and a record of past activity cannot answer it.

Built entirely from what already exists — the concept taxonomy, the drill
engine's mastery rows and the eligible-question pool. No new tables.

## What it adds to a mastery score

The drills page already lists concepts with scores. The tree exists for the
two facts a score cannot carry.

### Confidence — how much the number rests on

The drill engine already caps mastery by evidence: one attempt ceilings at
40, four at 85, and only at five does the whole range open. So a single lucky
answer genuinely cannot mark a concept mastered — the roadmap's warning about
that is honoured by the engine, not by this feature.

What the cap does not do is say anything *out loud*. A candidate at 85 on
four attempts and one at 85 on forty see the same number everywhere else on
the platform. Here they do not:

| Confidence | Meaning |
|---|---|
| `NONE` | Never attempted |
| `LOW` | Under 5 attempts — the score is partly the engine's own ceiling |
| `MEDIUM` | Enough to be a fair reading |
| `HIGH` | 12 or more, recently enough to rely on |

Evidence goes stale. After six weeks without an attempt, confidence drops a
band — long enough not to punish a fortnight's break, short enough that a
score from last term is not reported as current. It never drops below `LOW`
while any evidence exists, because `NONE` means something different.

**A score in the mastered band with `LOW` confidence reports as `PROFICIENT`,
not `MASTERED`, and raises `lowConfidenceMastery`.** That is the roadmap's
"distinct indicator for low-confidence mastery", and it is the one rule the
whole module exists for: calling four right answers across a forty-seven
question concept "mastered" would be the tree telling a candidate something
it does not know.

### Coverage — how much of the concept they have met

Distinct released questions seen, over the concept's total. Reported beside
mastery and never folded into it, because "78 on Percentage" and "you have
seen 6 of its 19 questions" are different facts and a tree showing only the
first lets somebody believe a concept is behind them when two thirds of it is
ahead.

"Seen" means **shown, not answered** — a question skipped on a paper was
still in front of them. That definition lives in `lib/questionHistory.ts` and
is shared with Upsolving, which needs the same answer for a different reason
and must not drift from it.

A concept with no released questions reports `null` coverage rather than 0%,
since 0% would blame the candidate for a gap in the bank.

## States

`NOT_ASSESSED`, `LEARNING`, `DEVELOPING`, `PROFICIENT`, `MASTERED` — and
`revisionDue` as a **separate flag**.

The roadmap lists "revision due" alongside the other five. It is modelled as
orthogonal here because it is: a concept can come up for review at any level
of knowledge, and collapsing the two would mean a mastered concept stops
reporting that it is mastered the moment it is due. The page shows both
chips, which is the display the roadmap asks for without the loss.

## What it deliberately does not have

**Prerequisite edges.** The roadmap asks for them and says in the same breath
that they "should be defined and reviewed by subject experts". A dependency
graph drawn here would look authoritative, no teacher would have agreed to
it, and candidates would plan their revision around it. The map ships grouped
by section until somebody qualified supplies the edges.

Everything else the roadmap asks of the graph is already true: it is
exam-specific, it cannot contain a cycle because it contains no edges, and
every concept is reachable whatever the state of any other.

**Its own practice session.** "Practise this concept" deep-links into the
existing problemset (`/practice?subject=&topic=&difficulty=`), which already
filters on exactly those and already enforces the release rule. A third
session type alongside drills and recovery would have been a new table for
something two features already do.

Difficulty links are offered only for bands the concept actually holds, so no
link leads to an empty problemset.

## Shape

```
backend/src/lib/questionHistory.ts   what a candidate has met (shared with Upsolving)
backend/src/lib/skilltree/state.ts   confidence, coverage, states (pure)
backend/src/routes/skillTree.ts      GET /skill-tree?exam=

frontend/src/lib/skillTree.ts        types and copy
frontend/src/pages/SkillTree.tsx     the map and the detail panel
```

Each tile carries **two bars**: mastery above, coverage below — thinner and
paler, because it is context for the score rather than a second score.

## Tests

```
tests/skill-tree.test.ts       19 tests, no DB: confidence, coverage, states
tests/skill-tree-api.test.ts    7 tests, real DB: the map and the exam split
```

The integration tests pin the acceptance criteria: the map holds concepts
with no attempts, the two exams keep separate progress, coverage counts a
question because it was on the paper rather than because it was answered, and
the section figures are the nodes added up rather than a parallel query that
could disagree.

## Limitations

- **No prerequisite edges**, as above. The single largest gap against the
  roadmap's description, and deliberate.
- **Mastery comes only from drills and recovery.** Contest and mock answers
  do not move it, by design — those are rated and timed, and the drill
  engine's model assumes untimed practice. So a candidate who only sits
  contests sees coverage rise and mastery stay at zero.
- **Confidence thresholds are judgement, not statistics.** Five and twelve
  are defensible reading points, not derived from any model of the question
  bank. They are in `DEFAULT_CONFIDENCE_RULES` and are meant to be argued
  with.
- **Nothing is translated.** The page's own copy is English only.
