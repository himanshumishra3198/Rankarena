-- A short, admin-authored note about one concept.
--
-- Shown beside the solution once a candidate has answered. Deliberately
-- starts empty: a concept with no row shows no tip, which is the honest
-- outcome. Generating one from the concept's name would be the fabricated
-- personalisation the feature is specifically not meant to do.
--
-- Keyed by language as well as concept, so a Hindi reader gets a Hindi tip or
-- none at all, never an English one under a Hindi solution.
CREATE TABLE "drill_concept_tips" (
    "id" TEXT NOT NULL,
    "exam" "Exam" NOT NULL,
    "concept_id" TEXT NOT NULL,
    "language" "Language" NOT NULL DEFAULT 'EN',
    "tip" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drill_concept_tips_pkey" PRIMARY KEY ("id")
);

-- One tip per concept per language; writing a second one replaces it.
CREATE UNIQUE INDEX "drill_concept_tips_exam_concept_id_language_key"
  ON "drill_concept_tips"("exam", "concept_id", "language");

-- "the tip for this concept", which is the only read the drill room makes.
CREATE INDEX "drill_concept_tips_exam_concept_id_idx"
  ON "drill_concept_tips"("exam", "concept_id");
