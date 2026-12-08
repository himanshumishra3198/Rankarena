-- Daily Drills: the personalised practice engine.
--
-- Entirely additive. Two columns are added to existing tables, both with
-- defaults that describe what is already true (every account today is an SSC
-- CGL candidate; every question is drillable until an admin says otherwise),
-- so no existing row, paper, attempt or rating is rewritten or re-scored.
--
-- Nothing here touches contests, mock tests, participations or ratings.
-- Drill progress is a separate ladder on purpose: the questions differ per
-- candidate and per difficulty, so a number derived from them is not
-- comparable between two people and must never reach a leaderboard.

-- ── Enums ────────────────────────────────────────────────────────────────

CREATE TYPE "DrillStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'EXPIRED');

-- Why the engine put a question in front of a candidate. FILLER is a slot its
-- own category could not fill from the eligible pool.
CREATE TYPE "DrillSelectionReason" AS ENUM (
  'WEAKNESS', 'REVISION', 'EXPLORATION', 'PROGRESSION', 'DIAGNOSTIC', 'FILLER'
);

-- A skip is its own verdict, not a wrong answer: it costs less mastery and is
-- counted apart in every statistic.
CREATE TYPE "DrillResult" AS ENUM ('CORRECT', 'INCORRECT', 'SKIPPED');

-- ── Existing tables ──────────────────────────────────────────────────────

-- The candidate's standing examination choice. The platform had none: an exam
-- was picked per page through ?exam= on the catalogues, which cannot answer
-- "which exam is this person's drill for" before they have asked for
-- anything. Defaulted to SSC CGL, which is what every existing account is.
ALTER TABLE "users" ADD COLUMN "preferred_exam" "Exam" NOT NULL DEFAULT 'SSC_CGL';

-- Lets an admin keep a question out of drills. An exclusion only: it cannot
-- make an unreleased question drillable, because a drill hands over the
-- answer key on submit and the archive rule still decides eligibility.
ALTER TABLE "questions" ADD COLUMN "drill_enabled" BOOLEAN NOT NULL DEFAULT true;

-- The selection engine's own filter: one exam's drillable questions, by
-- section and difficulty.
CREATE INDEX "questions_exam_subject_difficulty_drill_enabled_idx"
  ON "questions"("exam", "subject", "difficulty", "drill_enabled");

-- ── Drills ───────────────────────────────────────────────────────────────

-- One candidate's drill for one day of one examination.
--
-- "drill_date" is a YYYY-MM-DD string in Asia/Kolkata, not a timestamp. The
-- day is the identity — "the drill for the 4th" — and a string makes the
-- unique index below mean exactly that with no timezone to get wrong at
-- either end. It matches the shape the daily challenge already uses.
CREATE TABLE "daily_drills" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "exam" "Exam" NOT NULL,
    "drill_date" TEXT NOT NULL,
    "status" "DrillStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "language" "Language" NOT NULL DEFAULT 'EN',
    "total_questions" INTEGER NOT NULL,
    "algorithm_version" INTEGER NOT NULL DEFAULT 1,
    -- How the drill was put together: the slot allocation, the weights in
    -- force and the concepts it trains. Stored rather than recomputed because
    -- the engine's inputs have all moved on by the time anybody reads it back.
    "plan" JSONB,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_drills_pkey" PRIMARY KEY ("id")
);

-- What makes a drill official: one per candidate, per exam, per day. Two
-- concurrent generation requests cannot both win, so reloading, switching
-- device or restarting the app can never produce a different drill — and the
-- streak cannot be farmed by regenerating.
CREATE UNIQUE INDEX "daily_drills_user_id_exam_drill_date_key"
  ON "daily_drills"("user_id", "exam", "drill_date");

-- The history page: this candidate's drills for one exam, newest first.
CREATE INDEX "daily_drills_user_id_exam_created_at_idx"
  ON "daily_drills"("user_id", "exam", "created_at");

-- One question's place in a drill, and a copy of the question as it was asked.
--
-- "snapshot" is that copy. The platform has no question versioning, so an
-- admin fixing a typo — or correcting an answer key — would otherwise rewrite
-- what a candidate was shown and marked against weeks earlier. The snapshot
-- freezes the stem, options, key, solution, passage and translations at
-- generation time and every later read and re-mark goes through it.
--
-- "question_id" survives for exposure and cooldown accounting and is set null
-- if the question is deleted outright, rather than taking the drill's history
-- with it.
CREATE TABLE "daily_drill_questions" (
    "id" TEXT NOT NULL,
    "drill_id" TEXT NOT NULL,
    "question_id" TEXT,
    "position" INTEGER NOT NULL,
    "selection_reason" "DrillSelectionReason" NOT NULL,
    -- The concept the question was chosen to train, as the engine identified
    -- it. Stored so mastery is credited to what the drill aimed at even if
    -- the question is retagged afterwards.
    "concept_id" TEXT NOT NULL,
    "difficulty_at_assignment" "Difficulty" NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "daily_drill_questions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "daily_drill_questions_drill_id_position_key"
  ON "daily_drill_questions"("drill_id", "position");
CREATE INDEX "daily_drill_questions_drill_id_idx" ON "daily_drill_questions"("drill_id");
-- "which questions has this candidate already seen", for the cooldown.
CREATE INDEX "daily_drill_questions_question_id_idx" ON "daily_drill_questions"("question_id");

-- What the candidate answered, and how it was marked.
--
-- One row per drill question, enforced by the unique key below. That is the
-- whole of the anti-replay story: an answer cannot be changed once given, a
-- retried request finds the existing row and returns it unchanged, and
-- mastery therefore moves exactly once per question however many times the
-- submit arrives.
CREATE TABLE "drill_question_attempts" (
    "id" TEXT NOT NULL,
    "drill_question_id" TEXT NOT NULL,
    -- A letter, or a list of letters for multiple-select — the same shape the
    -- contest and mock attempts store, so one marker serves all three. Null
    -- for a skip.
    "answer" JSONB,
    "result" "DrillResult" NOT NULL,
    "time_taken_seconds" INTEGER NOT NULL DEFAULT 0,
    -- What this answer actually did to the concept's mastery, as calculated at
    -- the time, so the result page shows a real figure rather than one
    -- invented for the summary.
    "mastery_delta" INTEGER NOT NULL DEFAULT 0,
    "answered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drill_question_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "drill_question_attempts_drill_question_id_key"
  ON "drill_question_attempts"("drill_question_id");

-- ── Learning state ───────────────────────────────────────────────────────

-- How well one candidate knows one concept of one examination.
--
-- A concept is the finest label the question bank actually carries: a syllabus
-- topic today, a subtopic tag where one has been attached. src/lib/drills/
-- concepts.ts owns that identity and is the only thing that mints a
-- "concept_id".
--
-- Keyed by exam as well as user, so switching preparation from SSC CGL to CAT
-- neither reads nor corrupts the other exam's progress.
--
-- "mastery_score" is 0–100 and deliberately slow to move: one attempt is
-- capped in how far it can shift the number, and the number cannot pass a
-- ceiling that rises with the attempt count, so nobody is "Mastered" off a
-- single lucky guess. It is unrelated to "user_ratings" and must not be mixed
-- with it — one is learning, the other is competition.
CREATE TABLE "user_concept_mastery" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "exam" "Exam" NOT NULL,
    "concept_id" TEXT NOT NULL,
    -- Denormalised from the questions that minted the concept, so the mastery
    -- list can be grouped, filtered and labelled without joining the bank.
    "subject" "Subject" NOT NULL,
    "topic" TEXT,
    "label" TEXT NOT NULL,
    "mastery_score" INTEGER NOT NULL DEFAULT 0,
    "current_difficulty" "Difficulty" NOT NULL DEFAULT 'EASY',
    "total_attempts" INTEGER NOT NULL DEFAULT 0,
    "correct_attempts" INTEGER NOT NULL DEFAULT 0,
    "incorrect_attempts" INTEGER NOT NULL DEFAULT 0,
    "skipped_attempts" INTEGER NOT NULL DEFAULT 0,
    "consecutive_correct" INTEGER NOT NULL DEFAULT 0,
    "consecutive_incorrect" INTEGER NOT NULL DEFAULT 0,
    -- Running mean seconds per answered question, the baseline the
    -- "right but slow" rule compares a single answer against.
    "avg_time_seconds" INTEGER NOT NULL DEFAULT 0,
    "last_attempted_at" TIMESTAMP(3),
    "last_correct_at" TIMESTAMP(3),
    -- When the concept is next due for revision. Null until it has been
    -- learned well enough to be worth revising.
    "next_revision_at" TIMESTAMP(3),
    "revision_stage" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_concept_mastery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_concept_mastery_user_id_exam_concept_id_key"
  ON "user_concept_mastery"("user_id", "exam", "concept_id");
-- "what is due for revision", the selection engine's hottest query.
CREATE INDEX "user_concept_mastery_user_id_exam_next_revision_at_idx"
  ON "user_concept_mastery"("user_id", "exam", "next_revision_at");
-- "what is weakest", and the mastery page's ordering.
CREATE INDEX "user_concept_mastery_user_id_exam_mastery_score_idx"
  ON "user_concept_mastery"("user_id", "exam", "mastery_score");

-- The counters behind the streak and the achievements.
--
-- Derived data, kept rather than recomputed: a streak is a walk over every
-- drill ever finished and the dashboard asks for it on every load. Updated
-- inside the same transaction that completes a drill, and guarded by
-- "last_completed_date" so finishing the same day twice — two tabs, a retried
-- request — cannot advance it.
CREATE TABLE "user_drill_stats" (
    "user_id" TEXT NOT NULL,
    "exam" "Exam" NOT NULL,
    "current_streak" INTEGER NOT NULL DEFAULT 0,
    "longest_streak" INTEGER NOT NULL DEFAULT 0,
    "total_drills_completed" INTEGER NOT NULL DEFAULT 0,
    "total_questions_attempted" INTEGER NOT NULL DEFAULT 0,
    "total_correct" INTEGER NOT NULL DEFAULT 0,
    "total_skipped" INTEGER NOT NULL DEFAULT 0,
    "best_accuracy" INTEGER NOT NULL DEFAULT 0,
    -- The IST day of the last completed drill, matching daily_drills.drill_date.
    "last_completed_date" TEXT,
    -- Unlocked milestones: { "<code>": "<ISO date>" }.
    "achievements" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_drill_stats_pkey" PRIMARY KEY ("user_id","exam")
);

-- ── Configuration ────────────────────────────────────────────────────────

-- The learning parameters, per examination, as data an admin can change.
--
-- Every number the engine weighs lives here rather than in the code, because
-- none of them is knowable in advance: how many questions a drill holds, how
-- hard to push a weak concept, how long before a learned one comes back. A row
-- is created on demand from the defaults in src/lib/drills/config.ts, so an
-- exam with no row behaves exactly like one with an untouched row — which is
-- why this table is deliberately left empty by the migration.
CREATE TABLE "drill_configs" (
    "exam" "Exam" NOT NULL,
    "question_count" INTEGER NOT NULL DEFAULT 15,
    -- Slots per category: { "WEAKNESS": 6, "REVISION": 3, ... }.
    "distribution" JSONB NOT NULL,
    -- Priority weights: { "weakness": 1, "revision": 1, ... }.
    "weights" JSONB NOT NULL,
    -- Days between successive revisions of a concept, by stage.
    "revision_intervals" INTEGER[],
    -- Days a question is withheld after the candidate has seen it in a drill.
    "cooldown_days" INTEGER NOT NULL DEFAULT 14,
    -- TOPIC or SUBTOPIC: how finely a concept is cut.
    "concept_granularity" TEXT NOT NULL DEFAULT 'TOPIC',
    -- Sections drills may draw from. Empty means every section of the exam.
    "subjects" "Subject"[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drill_configs_pkey" PRIMARY KEY ("exam")
);

-- ── Foreign keys ─────────────────────────────────────────────────────────

ALTER TABLE "daily_drills"
  ADD CONSTRAINT "daily_drills_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "daily_drill_questions"
  ADD CONSTRAINT "daily_drill_questions_drill_id_fkey"
  FOREIGN KEY ("drill_id") REFERENCES "daily_drills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SET NULL, not CASCADE: deleting a question must not delete the record that
-- a candidate was asked it and what they answered. The snapshot is what the
-- history reads from, so the row stays whole without the question.
ALTER TABLE "daily_drill_questions"
  ADD CONSTRAINT "daily_drill_questions_question_id_fkey"
  FOREIGN KEY ("question_id") REFERENCES "questions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "drill_question_attempts"
  ADD CONSTRAINT "drill_question_attempts_drill_question_id_fkey"
  FOREIGN KEY ("drill_question_id") REFERENCES "daily_drill_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_concept_mastery"
  ADD CONSTRAINT "user_concept_mastery_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_drill_stats"
  ADD CONSTRAINT "user_drill_stats_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
