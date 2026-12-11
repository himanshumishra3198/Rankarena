-- Intelligent Upsolving: turning a paper's mistakes into verified learning.
--
-- After a contest or mock test, the questions a candidate got wrong become a
-- short recovery session: retry the original, read the explanation, then
-- solve an unseen question on the same concept.
--
-- The retry and the unseen variant are not the same kind of evidence, and
-- that distinction is what the schema is built around. A candidate who has
-- just been shown the answer proves nothing by giving it back, so only the
-- transfer question is allowed to move mastery. `recovery_items.kind`
-- carries that, and `recovery_attempts.mastery_delta` is zero for every
-- RETRY by construction rather than by convention.
--
-- Additive. Nothing here touches contests, mock tests, scores or ratings:
-- a paper that has been marked stays marked, and recovery records only what
-- happened afterwards.

CREATE TYPE "RecoverySource" AS ENUM ('CONTEST', 'MOCK');

-- Mirrors the roadmap's table of selection reasons.
CREATE TYPE "RecoveryReason" AS ENUM ('INCORRECT', 'SKIPPED', 'SLOW_CORRECT', 'REPEATED');

CREATE TYPE "RecoveryItemKind" AS ENUM ('RETRY', 'TRANSFER');

CREATE TABLE "recovery_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "exam" "Exam" NOT NULL,
    "source_type" "RecoverySource" NOT NULL,
    "source_id" TEXT NOT NULL,
    "status" "DrillStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "language" "Language" NOT NULL DEFAULT 'EN',
    "item_count" INTEGER NOT NULL,
    -- What the paper swung against them, as calculated at generation.
    "recoverable_marks" DECIMAL(65,30) NOT NULL DEFAULT 0,
    -- The opportunities considered, those chosen, and any with no variant to
    -- offer. Stored so a past session can still be explained after mastery
    -- and the question bank have both moved on.
    "plan" JSONB,
    "algorithm_version" INTEGER NOT NULL DEFAULT 1,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_sessions_pkey" PRIMARY KEY ("id")
);

-- One recovery per source attempt. Asking twice returns what already exists
-- rather than generating a second session, which is what makes the endpoint
-- safe to call from a result page that may be refreshed.
CREATE UNIQUE INDEX "recovery_sessions_user_source_key"
  ON "recovery_sessions"("user_id", "source_type", "source_id");
CREATE INDEX "recovery_sessions_user_id_created_at_idx"
  ON "recovery_sessions"("user_id", "created_at");

CREATE TABLE "recovery_items" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "RecoveryItemKind" NOT NULL,
    "reason" "RecoveryReason" NOT NULL,
    "question_id" TEXT,
    -- For a RETRY this equals question_id; for a TRANSFER it is the mistake
    -- being recovered, which is what lets the room say what this varies.
    "origin_question_id" TEXT,
    "concept_id" TEXT NOT NULL,
    "difficulty_at_assignment" "Difficulty" NOT NULL,
    -- The question frozen as it was asked. Same reasoning as daily drills:
    -- there is no question versioning, so an edit would otherwise rewrite
    -- history for a session already sat.
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "recovery_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recovery_items_session_id_position_key"
  ON "recovery_items"("session_id", "position");
CREATE INDEX "recovery_items_session_id_idx" ON "recovery_items"("session_id");
CREATE INDEX "recovery_items_question_id_idx" ON "recovery_items"("question_id");

CREATE TABLE "recovery_attempts" (
    "id" TEXT NOT NULL,
    -- One answer per item, enforced by the unique index rather than by the
    -- handler: a double-submitted request must not count twice.
    "recovery_item_id" TEXT NOT NULL,
    "answer" JSONB,
    "result" "DrillResult" NOT NULL,
    "time_taken_seconds" INTEGER NOT NULL DEFAULT 0,
    -- Always 0 for a RETRY. Seeing the answer and giving it back is not
    -- evidence that the concept transferred.
    "mastery_delta" INTEGER NOT NULL DEFAULT 0,
    "answered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recovery_attempts_recovery_item_id_key"
  ON "recovery_attempts"("recovery_item_id");

ALTER TABLE "recovery_sessions" ADD CONSTRAINT "recovery_sessions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "recovery_items" ADD CONSTRAINT "recovery_items_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "recovery_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SetNull rather than Cascade: deleting a question from the bank must not
-- erase the record that somebody recovered it. The snapshot keeps the
-- session readable.
ALTER TABLE "recovery_items" ADD CONSTRAINT "recovery_items_question_id_fkey"
  FOREIGN KEY ("question_id") REFERENCES "questions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "recovery_attempts" ADD CONSTRAINT "recovery_attempts_recovery_item_id_fkey"
  FOREIGN KEY ("recovery_item_id") REFERENCES "recovery_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
