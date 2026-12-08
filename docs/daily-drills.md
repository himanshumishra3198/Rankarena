# Daily Drills

A personalised practice session, one per candidate per examination per day.

Unlike a contest or a mock test — the same paper for everybody, marked against
one key and ranked — a drill is assembled from one candidate's own record: what
they have been getting wrong, what they are due to revise, and what they have
not met yet. Nothing in it touches a rating or a leaderboard, and that
separation is deliberate: the questions differ per person and per difficulty,
so a number derived from them would not be comparable between two people.

---

## 1. Where things live

```
backend/src/lib/drills/
  day.ts        the IST day, as a string, and arithmetic over it
  random.ts     a seeded PRNG, so a drill is varied *and* reproducible
  concepts.ts   what a drill trains, and how a question resolves to one
  config.ts     every tunable the engine reads, with defaults
  pool.ts       the eligible-question index, cached in Redis
  mastery.ts    what one answer does to what a candidate knows  (pure)
  priority.ts   which concepts today's drill should train          (pure)
  select.ts     choosing the questions                             (pure)
  snapshot.ts   a question frozen as it was asked
  generate.ts   orchestration, persistence, concurrency
  attempt.ts    submitting an answer, atomically
  stats.ts      streaks and milestones                             (pure)

backend/src/routes/drills.ts        the candidate-facing API
backend/src/routes/adminDrills.ts   settings, coverage, engagement

frontend/src/lib/drills.ts                     shared types and labels
frontend/src/components/dashboard/DailyDrill.tsx   the dashboard card
frontend/src/pages/DrillRoom.tsx               solving, one question at a time
frontend/src/pages/DrillResult.tsx             summary and review
frontend/src/pages/Drills.tsx                  progress, mastery, history
frontend/src/pages/DrillConcept.tsx            one concept's evidence

admin/src/pages/Drills.tsx          the engine's controls
```

The four files marked *pure* take every input as an argument — the pool, the
mastery, the clock, the randomness — and touch neither the database nor the
clock of their own accord. That is what makes a thirty-day adaptation test
possible at all.

---

## 2. What a "concept" is

Mastery is measured per concept, and a concept is **the finest label the
question bank actually carries**:

```
SUBTOPIC tag   ->   questions.topic   ->   section
```

The brief asked whether a new concept-level tag was needed. It is not. The
schema already has two levels of label, and `concepts.ts` reads both, falling
through them. `conceptGranularity` (admin-configurable, default `TOPIC`)
decides how far down it looks.

It defaults to `TOPIC` because no question in the bank carries a `SUBTOPIC`
tag yet — the tag rows exist, nothing is attached — and a mastery row per
subtopic would otherwise be a mastery row per question. The day the bank is
tagged, an admin flips one setting: a concept id is a slug *path*, not a
foreign key, so nothing migrates.

```
QUANT/percentage                              topic level
QUANT/profit-loss-and-discount/successive     subtopic level
GK                                            untagged fallback
```

Slugged through the same `slugify()` the tag system uses, so "Time & Work" and
"Time and Work" are one concept rather than two. The exam is **not** part of
the id — it is a column everywhere a concept is stored, so the two exams'
progress stays separable by query.

---

## 3. What is eligible

Three filters, and the first is not negotiable.

1. **`ONLY_SAFE_TO_REVEAL`.** A drill hands over the answer key and the written
   solution the instant a question is submitted, so it is subject to exactly
   the same archive rule as the practice problemset: a question is drillable
   once a paper it was written for has *finished*, and not before. Without
   this, a drill would hand out the key to a contest nobody has sat yet.
2. **MCQ only** — the four single-choice formats plus multiple-select. `TITA`
   is excluded: it has no options, so "highlight the correct option" has
   nothing to highlight.
3. **`questions.drill_enabled`** — the admin's exclusion switch, on the
   question form. An exclusion *only*: it cannot release a question the archive
   rule withholds.

Plus the exam, applied in the where-clause and never weighed afterwards. A CAT
candidate's pool contains no SSC question; there is no ranking in which one
could win.

> **Consequence worth knowing.** On a platform where no contest has ended and
> no mock is published, there are no drillable questions at all. The dashboard
> says so, with the reason. Publishing a mock test is the quickest way to
> release a batch, and `/admin/drills/coverage` shows the gap and what causes
> it.

---

## 4. The pool index

A drill needs fifteen questions across several concepts at three difficulties,
excluding everything the candidate met recently — per candidate, every morning.
Done as queries that is a dozen round trips with `ORDER BY random()` in several
of them.

So the eligible pool is read once per examination, reduced to six fields per
question, and cached in Redis (10 min TTL) for every candidate to share.
Selection then happens in memory against a seeded shuffle: no random ordering
in SQL, no N+1, and one further query at the end for the full text of the
fifteen questions actually chosen.

The cache key carries a version counter. `bustDrillPool()` increments it and is
called from every admin path that changes what is eligible — writing a
question, attaching one to a paper, publishing a mock, ending a contest — and
from `settleContest`, which is how a contest ending releases its questions
automatically. Every Redis interaction is wrapped: a drill still generates with
the cache cold, missing or broken, because Postgres is the source of truth.

---

## 5. The adaptive engine

### Mastery (`mastery.ts`)

`masteryScore` is 0–100 per concept. Three rules shape it:

| Rule | Why |
|---|---|
| One attempt is capped (`maxDeltaPerAttempt`), and the score cannot pass `ceilingBase + ceilingPerAttempt × attempts` | "Mastered" is unreachable without a real record. Five answers are needed before 100 is even possible. |
| A correct answer well over the concept's own pace earns half credit | Being right slowly is not the same as being right — it holds the level rather than advancing it. |
| A skip costs less than a wrong answer, is counted separately, and breaks a correct run without starting an incorrect one | Skipping is not evidence of a gap; demoting difficulty for somebody short of time would be wrong. |

And one non-rule: **a missed day does nothing at all.** Mastery moves on
evidence, never on the calendar. Nothing sweeps at midnight; `applyAttempt` is
the only entry point.

Difficulty is *derived*, never stored-and-nudged: two bands cut from the
configured thresholds, then streaks move the result one step.

### Spaced repetition

Intervals `[1, 3, 7, 14, 30]` by stage; the last repeats for ever rather than
being a cliff.

The ladder advances only when the concept was **due**. This is load-bearing: a
drill routinely asks two or three questions on one concept, and advancing per
*question* would triple the interval in a single morning — three right answers
on a Tuesday and the concept would not reappear for a month, having been
revised once. Answering early leaves the schedule exactly where it was, which
is what every spaced-repetition scheme does with a card reviewed ahead of time.

A wrong answer or a skip drops a stage and pulls the concept back to tomorrow,
so it is both due sooner and ranked higher as a weakness.

### Priority (`priority.ts`)

```
priority =   w.weakness         × how far below mastery
           + w.revision         × days overdue, saturating at a fortnight
           + w.recentFailure    × consecutive misses, recency-decayed
           + w.learningProgress × mid-climb and going well
           + w.exploration      × never met, or not met in a long time
           - w.recentExposure   × share of the recent few drills
```

Every term is normalised to 0–1 before its weight applies. That is the only
reason the weights are comparable to each other and tunable by someone not
holding the code in their head.

`recentExposure` is the term that stops the engine serving somebody their worst
topic every morning until they give up.

Personalisation ramps from 0 to 1 over a candidate's first few drills rather
than switching, so the drill does not lurch the morning after the third
session. Below `diagnosticConcepts` attempted concepts, the whole drill is a
diagnostic: spread as wide as it has questions for, which is both the fairest
first session and the fastest way to get a record to work with.

### Selection (`select.ts`)

1. Every concept the pool can serve becomes a candidate.
2. Each is scored and bucketed — weak / due / unexplored / ready-for-harder.
3. Slots are allocated per bucket from the configured distribution, rescaled to
   the question count.
4. Buckets are filled **round-robin across their concepts**, so six weakness
   slots become two or three concepts rather than six questions on one.
5. Slots a bucket could not fill are redistributed in a fixed order, then
   filled from the wider pool, and only as a last resort by relaxing the
   cooldown.
6. The result is shuffled — a session opening with six questions on the
   candidate's worst topic is six chances to give up before reaching anything
   they can do.

Two invariants hold whatever the inputs: **no question twice in one drill**,
and **no question from another examination** (the pool never contains one).

Caps: at most `subjectCap()` questions from one section, so a four-section exam
never produces a single-section drill; at most two from one shared passage, so
a drill is not one comprehension answered fifteen times.

**Difficulty ladder.** For a weakness slot, the fallback is only ever
*easier*. A concept somebody is failing has a thin pool at its own level once
the cooldown has taken last week's questions, and a nearest-first fallback
would hand them a *harder* question on the topic they cannot do. So the slot
goes unfilled and is redistributed instead — and the thin concept shows up as
`CRITICAL` in the coverage report, which is where that problem is actually
fixed.

### The two cooldowns

| Verdict | Withheld for |
|---|---|
| Correct | `cooldownDays` (14) |
| Wrong, skipped, or never reached | `wrongCooldownDays` (3) |

Two windows, not one. The cooldown exists to stop a drill feeling repetitive
and to stop a candidate memorising a rotation; neither applies to a question
they could not do. Revisiting a question you got wrong is the most useful thing
a practice session does — and with a single window the engine *cannot*
reinforce a weak topic: a topic with fourteen foundational questions and a
fortnight's cooldown can only offer one a day, however badly it is needed.

### Determinism

The PRNG is seeded from `(userId, exam, day)`. So a drill is varied between
people and between mornings, and reproducible for a test — which is the whole
basis of `drills-simulation.test.ts`.

---

## 6. Lifecycle

```
NOT_STARTED ──start/answer──> IN_PROGRESS ──last answer──> COMPLETED
      │                             │
      └────── day rolls over ───────┴──────> EXPIRED
```

**Generated lazily.** Nothing runs at midnight: a platform with a hundred
thousand accounts would spend the small hours building drills for the ninety
thousand who will not open the app. The first request that needs a drill builds
it; every request after reads it.

**Exactly once**, guaranteed twice over:

- a short Redis lock, so two tabs opening together do not both do the work —
  for tidiness, not correctness;
- the unique index on `(user_id, exam, drill_date)`, which *is* the
  correctness. Whoever loses the race catches `P2002` and reads the winner's
  drill. There is no path by which a candidate holds two drills for one day, so
  no path by which regenerating farms mastery or a streak.

**Expiry** is applied on read, the same way contests are settled: there is no
scheduler in this deployment, so a status only a cron could set would never be
set. A past day's drill becomes `EXPIRED`, keeps every answer already given,
stays reviewable, and accepts no new answer (409). Today gets a drill of its
own.

**Dates.** `drill_date` is a `YYYY-MM-DD` string in `Asia/Kolkata`. The day is
the identity — "the drill for the 4th" — and a string makes the unique index
mean exactly that, with no timezone to misread at either end. UTC midnight is
5:30am in India, halfway through the early-morning study slot.

---

## 7. Snapshots

The platform has no question versioning: `questions` is edited in place, and a
report resolved by fixing an answer key rewrites the key for every attempt ever
marked against it. For a contest that is fine — the contest is over and its
score is stored. A drill keeps a question-by-question review for ever, so the
same edit would silently change what a candidate was shown last month, and
could flip a question they got right into one they got wrong.

So **every drill question carries a copy**: stem, options, key, solution,
passage and every translation, as they stood at generation. The snapshot is
what the drill serves, what the answer is marked against, and what the review
reads. The live question is consulted for nothing after generation — it exists
on the row only so the cooldown knows what the candidate has seen, and the
foreign key is `ON DELETE SET NULL` so deleting a question leaves the drill's
history whole.

`snapshot.v` is the snapshot's own shape version. These rows are permanent, so
a reader must cope with every version ever written.

---

## 8. Security

| Concern | How |
|---|---|
| The key must not go out early | `presentUnanswered()` strips `correctOption`, `answerConfig` **and `solution`** — the written solution states the answer in prose. `hasSolution` survives so the client can say one is coming. |
| Answers are marked by the server | The client's own `result`/`correct`/`masteryDelta` in the body are ignored. `evaluate()` reads the snapshot. |
| An answer is final | One `drill_question_attempts` row per drill question, by unique index. A resubmission returns the row unchanged with `duplicate: true` — mastery moves exactly once per question however many times the submit arrives. |
| Ownership | Checked in the `where`, not compared afterwards. "Not yours" answers 404, not 403: confirming a drill exists is itself information. |
| Atomicity | One transaction covers the attempt, the mastery update, the drill's status and the streak. A candidate's drill writes are serialised by `pg_advisory_xact_lock` — without it, two questions on one concept answered at the same moment would read the same mastery row and lose an update. |
| Streak farming | `last_completed_date` guards the counters: completing a day already recorded is a no-op. |
| Rate limiting | `drillLimiter`, 200 requests per 5 minutes. |

---

## 9. API

Candidate-facing, all authenticated and all scoped to the caller:

```http
GET    /drills/today?exam=&language=
GET    /drills/:drillId?language=
POST   /drills/:drillId/start?language=
POST   /drills/:drillId/questions/:questionId/answer   {answer, timeTakenSeconds}
POST   /drills/:drillId/questions/:questionId/skip     {timeTakenSeconds}
GET    /drills/:drillId/result?language=
GET    /drills/history?exam=&page=&limit=
GET    /drills/stats?exam=
GET    /drills/mastery?exam=
GET    /drills/mastery/:conceptId          (wildcard: the id is a slug path)
```

Admin:

```http
GET    /admin/drills/config
PUT    /admin/drills/config/:exam          partial; only what was sent is written
POST   /admin/drills/config/:exam/reset    deletes the row, back to defaults
GET    /admin/drills/coverage?exam=
GET    /admin/drills/metrics?exam=&days=
PATCH  /admin/drills/questions             {questionIds, drillEnabled}
GET    /admin/drills/eligible-count?exam=
```

Plus `PATCH /profile/preferences { preferredExam }` — the standing examination
choice, which drills need before the candidate has asked for anything.

---

## 10. Configuration

Every number the engine weighs lives in `drill_configs`, per examination, and
nothing is a literal in the selection code. An exam with no row behaves exactly
like one with an untouched row, which is why the migration deliberately leaves
the table empty. Defaults are in `config.ts`.

The thresholds and the mastery parameters ride in the `weights` column under a
reserved `_params` key. Not elegant, and deliberate: they are tuning constants
of exactly the same kind as the weights, and a column each would mean a
migration every time the engine grows a knob.

---

## 11. Tests

```
tests/drills-engine.test.ts       73 tests, no DB: the rules in isolation
tests/drills-api.test.ts          36 tests, real DB: the HTTP contract
tests/drills-simulation.test.ts   15 tests, no DB: thirty days of adaptation
```

The simulation drives the real selection engine and the real mastery maths over
a simulated month with a candidate who is bad at two topics and good at the
rest, and asserts the things the feature exists to do: the failed topics are
reinforced far more than the rest and within a day or two of failing, at a
falling difficulty; a learned topic's reinforcement eases off and its
difficulty rises; mastered concepts come back scheduled; the cooldown is never
broken; a week away costs practice and not progress; and a bank far too small
for a month still produces a full drill every day.

---

## 12. Known limitations

- **Thin concepts repeat.** A concept with a handful of eligible questions per
  difficulty will serve the same ones every fortnight. The coverage report
  flags these as `THIN`/`CRITICAL`; the fix is more questions, not more code.
- **Weakness slots can go unfilled** when a struggling concept has no easy
  questions left — by design, since the alternative is a harder question on the
  thing the candidate cannot do. The slot is redistributed, so the drill is
  still full, but the reinforcement is thinner than the distribution asked for.
- **The pool cache is 10 minutes stale** at worst for a release that happens
  outside the admin paths that bust it.
- **`POOL_LIMIT` is 50,000** eligible questions per exam. Beyond that the index
  truncates; the coverage report's `eligible` figure makes that visible.
- **Two "daily" cards on the dashboard.** The drill sits above the older daily
  challenge, which is one shared question for everybody with nothing recorded.
  They are different features and both work, but the dashboard would read
  better with one of them gone.
- **No drill leaderboard**, deliberately — personalised questions are not
  comparable between candidates, and ranking them would reward whoever got the
  easier set.
- **Mastery is topic-grained** until `SUBTOPIC` tags are attached to questions.
  The engine already handles subtopics; the data does not exist yet.
