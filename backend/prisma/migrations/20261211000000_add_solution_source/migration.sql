-- Where a question's solution came from.
--
-- Roughly half the released bank had no explanation at all, which makes the
-- question worthless as practice: a drill reveals the answer after the
-- candidate commits, and "the answer is B" teaches nobody anything.
--
-- Filling that gap means writing solutions, and a written solution is only
-- trustworthy if you can tell who wrote it. An explanation a person authored
-- and one a model produced are not the same evidence, and a platform that
-- blurs them cannot review the second kind or withdraw it.
--
-- Additive. Existing solutions keep their text and are stamped IMPORTED,
-- which is the honest description of an explanation that arrived with the
-- question rather than being written here.

--   IMPORTED   came with the question
--   ADMIN      a person wrote or edited it in the panel
--   GENERATED  written by the solve-and-verify pipeline: the model solved the
--              question without being shown the key, and the solution was
--              only kept because its answer matched the stored one
CREATE TYPE "SolutionSource" AS ENUM ('IMPORTED', 'ADMIN', 'GENERATED');

ALTER TABLE "questions"
  ADD COLUMN "solution_source" "SolutionSource" NOT NULL DEFAULT 'IMPORTED';

-- "which solutions still need a human to look at them" — the admin review
-- queue's filter.
CREATE INDEX "questions_solution_source_idx" ON "questions"("solution_source");
