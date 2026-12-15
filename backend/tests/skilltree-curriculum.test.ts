/// <reference types="node" />
/**
 * The curriculum map's one hard rule: it names every topic in the taxonomy,
 * exactly once. A concept silently dropped from the grouping is a concept a
 * candidate can no longer find on the tree, and nothing else would fail.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { TOPICS_BY_SUBJECT } from "../src/lib/topics";
import {
  LEARNING_CATEGORIES,
  categoryOf,
  conceptIdFor,
  curriculumConceptIds,
  curriculumGaps,
} from "../src/lib/skilltree/curriculum";
import type { Subject } from "../src/generated/prisma/enums";

const SSC_SUBJECTS = ["QUANT", "REASONING", "ENGLISH", "GK"] as const;

describe("the curriculum grouping", () => {
  for (const subject of SSC_SUBJECTS) {
    describe(subject, () => {
      it("names every topic in the taxonomy, and none twice", () => {
        const { missing, duplicated } = curriculumGaps(subject as Subject);
        assert.deepEqual(missing, [], `${subject} topics missing from the map`);
        assert.deepEqual(duplicated, [], `${subject} topics grouped twice`);
      });

      it("produces one concept id per topic", () => {
        const ids = curriculumConceptIds(subject as Subject);
        assert.equal(ids.length, TOPICS_BY_SUBJECT[subject].length);
        assert.equal(new Set(ids).size, ids.length, "duplicate concept ids");
      });

      it("puts every topic in exactly one category", () => {
        for (const topic of TOPICS_BY_SUBJECT[subject]) {
          const id = conceptIdFor(subject as Subject, topic);
          const found = (LEARNING_CATEGORIES[subject as Subject] ?? [])
            .filter(c => c.topics.some(t => conceptIdFor(subject as Subject, t) === id));
          assert.equal(found.length, 1, `${topic} is in ${found.length} categories`);
        }
      });

      it("has stable, unique category ids", () => {
        const ids = (LEARNING_CATEGORIES[subject as Subject] ?? []).map(c => c.id);
        assert.ok(ids.length > 0, "a subject with no categories would render a bare branch");
        assert.equal(new Set(ids).size, ids.length);
      });
    });
  }

  it("returns null for a concept the curriculum does not name", () => {
    // The "— general" bucket: real, and grouped explicitly by the caller
    // rather than dropped.
    assert.equal(categoryOf("QUANT" as Subject, "QUANT/general"), null);
  });

  it("does not claim categories for an exam whose taxonomy is empty", () => {
    // CAT has sections but no topic list yet. Returning [] lets the tree say
    // so, instead of inventing a shape for a syllabus nobody has entered.
    assert.deepEqual(LEARNING_CATEGORIES["VARC" as Subject] ?? [], []);
  });
});
