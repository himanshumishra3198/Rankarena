# Intelligent Upsolving

After a contest or mock test, the questions a candidate got wrong become a
short recovery session: retry the original, read the explanation, then solve
an unseen question on the same concept.

It is the roadmap's first P0, and it only became buildable once the bank was
tagged. Its promise is "a variant testing the same concept", and with 14 of
1,046 questions carrying a topic that meant "a random question from the same
section". With 754 tagged — of which 749 sit in a concept that holds at least
one other question — the variant is real.

## The rule the feature rests on

A **retry** is your own question handed back after you have been shown the
answer. A **transfer** is a question on the same concept that you have never
met. They are not the same evidence, and only the transfer moves mastery.

The reason matters more than the rule. If a retry counted, a candidate could
raise their mastery by being shown an answer and repeating it — and they
could do it most easily on the concepts they understand least, which is
exactly where the number needs to mean something.

So `applyAttempt` is simply not called for a retry, `masteryDelta` is zero by
construction, and the room says so in words rather than leaving a correct
answer to produce a silently unchanged score:

> This is the question you already sat, so it does not change your mastery.
> The next question will.

The result page keeps the two apart for the same reason. The headline counts
transfers only; retries are reported in a deliberately quieter card as
"recorded, but not counted".

## Which mistakes get recovered

`lib/recovery/opportunities.ts`, pure and testable without a paper.

| Reason | Meaning |
|---|---|
| `INCORRECT` | Answered and got it wrong |
| `SKIPPED` | Left blank |
| `SLOW_CORRECT` | Right, but slow enough to cost marks elsewhere |
| `REPEATED` | The same concept missed more than once on one paper |

Ranked by **what the paper actually cost**, because that is what the
candidate lost and a session is short enough that its opening question is the
one most people will do:

- A wrong answer under negative marking swings `marks + negativeMarks` — it
  forfeited the mark *and* paid the penalty.
- A skip forfeits the mark alone.
- A slow correct answer costs nothing directly, so it ranks below every real
  loss however weak the concept looks.

Mastery only breaks ties. Between two questions worth the same, the concept
they understand least comes first — but a concept with no mastery row is
*not* treated as weak, since no evidence is not evidence of weakness.

Two caps keep a session balanced: at most three opportunities from one
concept, and the "slow" test needs both a floor of 45 seconds and 1.5× the
paper's own median, so a fast paper does not report pacing problems that are
really noise.

A repeated misconception is met with a variant **one band easier**. Handing
somebody who has just failed twice a harder question teaches nothing. A skip
keeps the variant at the same level — running out of time says nothing about
difficulty.

## When a session may exist

Two gates, and the second is not implied by the first:

- the attempt is submitted and the paper has finished (contest `ENDED`, mock
  published);
- each individual question passes `ONLY_SAFE_TO_REVEAL`.

A question can sit in a contest that has ended *and* in a mock that has not
been published. A session reveals answer keys and explanations, so that
combination is exactly how a leak would happen.

## What "unseen" means

Every question on every paper the candidate has sat, every drill question
they have been served, and every recovery item they have been given.

The obvious implementation reads the keys of each attempt's `answers` map,
and it is wrong: a skipped question never appears there. The transfer
variant offered for a skip would then be the very question that was skipped.
A test pins this.

Among the unseen candidates, one with a written explanation is preferred at
every band before an unexplained one is considered at any — reading the
explanation is half the session. Preference, not requirement: an unexplained
variant still measures transfer, and measuring beats not asking.

## What happens when there is no variant

The opportunity is recorded in the session's `plan` as uncovered, with the
reason, and shown to the candidate. It is not filled with a question from
another concept. Offering an unrelated question and calling it a variant is
the fiction the whole feature exists to avoid.

## What it does not touch

Nothing here writes to a contest, a mock, a score, a rank or a rating. Those
are settled when the paper is marked. Recovery records only what was learned
afterwards, and a test asserts the source attempt comes out byte-identical.

## Shape

```
backend/src/lib/recovery/
  opportunities.ts   which mistakes are worth recovering, and in what order (pure)
  generate.ts        building a session from a finished paper
  attempt.ts         answering one item; the retry/transfer split lives here

backend/src/routes/recovery.ts    the candidate-facing API

frontend/src/lib/recovery.ts              shared types and copy
frontend/src/components/RecoveryCta.tsx   the offer on a result page
frontend/src/pages/RecoveryRoom.tsx       retry, explanation, transfer
frontend/src/pages/RecoveryResult.tsx     what the session demonstrated
```

```http
GET  /recovery/for?sourceType=&sourceId=      does a session exist, or could one
POST /recovery/sessions                       {sourceType, sourceId}; idempotent
GET  /recovery/:sessionId?language=
POST /recovery/:sessionId/start
POST /recovery/:sessionId/items/:itemId/answer
POST /recovery/:sessionId/items/:itemId/skip
GET  /recovery/:sessionId/result
GET  /recovery/history
```

`GET /recovery/for` is read-only on purpose: opening a result page must not
leave a half-finished session behind. `POST /recovery/sessions` is idempotent
through the unique index on `(user, sourceType, sourceId)`, so a
double-tapped button cannot produce two sessions.

## Tests

```
tests/recovery-opportunities.test.ts   15 tests, no DB: the ranking rules
tests/recovery-api.test.ts             20 tests, real DB: the HTTP contract
```

The integration tests pin the things that would be invisible if they broke:
a retry moves mastery by exactly zero while a transfer moves it; the key does
not go out before the candidate commits; one answer per item however many
times it is submitted; a skipped question is never offered back as its own
variant; and somebody else's session is not-found rather than forbidden.

## Limitations

- **No feature flag.** The roadmap leans on flags throughout and the platform
  has none; `DrillConfig.enabled` is the only precedent. This ships on for
  everybody.
- **246 released questions are still untagged**, 188 of them GK. A candidate
  who gets one of those wrong sees the honest "no variant available" message
  rather than a recovery. Extending the topic classifier to GK is what closes
  that.
- **Timing is a noisy signal** and is treated as one: `SLOW_CORRECT` never
  outranks a real loss, and the thresholds are deliberately generous.
- **Nothing is translated.** The room reads the candidate's language
  preference and serves whatever translation the question has, but the
  feature's own copy is English only.
