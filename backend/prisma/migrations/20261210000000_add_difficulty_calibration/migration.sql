-- Difficulty, with provenance and evidence.
--
-- `questions.difficulty` drives the daily-drill ladder — ask a weak concept
-- one step easier, a strong one one step harder — but the bank arrived with
-- essentially every question marked MEDIUM, so the ladder ran and changed
-- nothing. Two things were missing: a way to tell a guess from a measurement,
-- and somewhere to keep the measurement.
--
-- Additive. The existing column keeps every value it has; the new one
-- defaults to IMPORTED, which is the honest description of a difficulty that
-- was filled in on import rather than judged by anybody.

-- Where a question's difficulty came from.
--   IMPORTED   came with the question; not a judgement
--   HEURISTIC  estimated from the wording, pending real attempts
--   CALIBRATED measured from how candidates performed
--   ADMIN      a person chose it, and calibration will not overwrite it
CREATE TYPE "DifficultySource" AS ENUM ('IMPORTED', 'HEURISTIC', 'CALIBRATED', 'ADMIN');

ALTER TABLE "questions"
  ADD COLUMN "difficulty_source" "DifficultySource" NOT NULL DEFAULT 'IMPORTED';

-- "which questions still rest on a guess" — the calibration sweep's own
-- filter, and the admin report's headline figure.
CREATE INDEX "questions_difficulty_source_idx" ON "questions"("difficulty_source");

-- How candidates have actually performed on one question.
--
-- A separate table rather than columns on "questions": this is recomputed by
-- a sweep over every attempt on the platform, and rewriting the hot question
-- row on each pass would churn a table that is read constantly and written
-- rarely.
CREATE TABLE "question_stats" (
    "question_id" TEXT NOT NULL,
    -- Attempts where an answer was actually given: correct + wrong.
    "answered" INTEGER NOT NULL DEFAULT 0,
    "correct" INTEGER NOT NULL DEFAULT 0,
    "wrong" INTEGER NOT NULL DEFAULT 0,
    -- Counted but excluded from the band. A skipped question is often a
    -- candidate out of time rather than one who could not do it, and folding
    -- the two together would make every late-paper question look hard.
    "skipped" INTEGER NOT NULL DEFAULT 0,
    -- Share correct among answered attempts, as a whole percentage.
    "correct_rate" INTEGER,
    "avg_seconds" INTEGER NOT NULL DEFAULT 0,
    -- What the evidence implies, kept separate from questions.difficulty so
    -- that a person overriding the measurement shows up as a disagreement
    -- rather than disappearing.
    "suggested" "Difficulty",
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "question_stats_pkey" PRIMARY KEY ("question_id")
);

CREATE INDEX "question_stats_suggested_idx" ON "question_stats"("suggested");

ALTER TABLE "question_stats"
  ADD CONSTRAINT "question_stats_question_id_fkey"
  FOREIGN KEY ("question_id") REFERENCES "questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
