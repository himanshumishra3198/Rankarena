/// <reference types="node" />
/**
 * The mock-and-contest prior.
 *
 * The drill engine learns a candidate from `UserConceptMastery`, which is
 * written in exactly one place — `drills/attempt.ts` — so before this existed
 * it could only ever see drill answers. A candidate who had sat four mocks
 * and no drills was treated as a blank slate, and the homepage showed the
 * result: a practice card naming Quantitative Aptitude as a weak area beside
 * a drill announcing it was working on Reading Comprehension.
 *
 * These are the rules that fix it. No database: the ranking takes the prior
 * as an argument, which is the only reason this is assertable at all.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_DRILL_CONFIG, type DrillConfigValues } from "../src/lib/drills/config";
import {
  categorise, MIN_PRIOR_ATTEMPTS, priorWeaknessOf, scoreConcept,
  type ConceptCandidate,
} from "../src/lib/drills/priority";
import { focusFor } from "../src/lib/drills/narrate";

const cfg: DrillConfigValues = DEFAULT_DRILL_CONFIG;
const now = new Date("2026-12-13T06:00:00.000Z");

function candidate(over: Partial<ConceptCandidate> = {}): ConceptCandidate {
  return {
    conceptId: "QUANT/percentages",
    subject: "QUANT",
    topic: "Percentages",
    label: "Percentages",
    mastery: null,
    prior: null,
    available: 20,
    ...over,
  };
}

describe("the mock and contest prior", () => {
  describe("how weak the papers say a concept is", () => {
    it("says nothing when the papers are too quiet to count", () => {
      assert.equal(priorWeaknessOf(null), 0);
      assert.equal(priorWeaknessOf({ correct: 0, total: MIN_PRIOR_ATTEMPTS - 1 }), 0);
    });

    it("is the proportion wrong, once there is enough of it", () => {
      assert.equal(priorWeaknessOf({ correct: 1, total: 4 }), 0.75);
      assert.equal(priorWeaknessOf({ correct: 4, total: 4 }), 0);
    });

    it("counts a concept answered badly as weak even with no drill history", () => {
      const c = candidate({ prior: { correct: 1, total: 12 } });
      assert.equal(categorise(c, cfg, now), "WEAKNESS");
    });

    it("leaves a concept the papers found easy to exploration", () => {
      const c = candidate({ prior: { correct: 11, total: 12 } });
      assert.equal(categorise(c, cfg, now), "EXPLORATION");
    });
  });

  describe("ranking", () => {
    const opts = { cfg, now, exposure: 0, personalisation: 0 };

    it("ranks a concept the papers found hard above one they found easy", () => {
      const weak = scoreConcept(candidate({ prior: { correct: 1, total: 12 } }), opts);
      const strong = scoreConcept(
        candidate({ conceptId: "ENGLISH/rc", subject: "ENGLISH", label: "Reading Comprehension", prior: { correct: 11, total: 12 } }),
        opts,
      );
      // This is the homepage disagreement, as an assertion: with a 1-in-12
      // record on Quant and an 11-in-12 record on RC, Quant goes first.
      assert.ok(
        weak.priority > strong.priority,
        `expected the weak concept to outrank, got ${weak.priority} vs ${strong.priority}`,
      );
    });

    it("still ranks both above a concept nothing is known about, below neither", () => {
      const unknown = scoreConcept(candidate({ conceptId: "GK/x", label: "Static GK" }), opts);
      const weak = scoreConcept(candidate({ prior: { correct: 1, total: 12 } }), opts);
      assert.ok(weak.priority > unknown.priority);
    });

    it("fades as real drill evidence accumulates", () => {
      const c = candidate({ prior: { correct: 1, total: 12 } });
      const cold = scoreConcept(c, { ...opts, personalisation: 0 });
      const warm = scoreConcept(c, { ...opts, personalisation: 1 });
      assert.ok(
        cold.terms.priorWeakness === warm.terms.priorWeakness,
        "the term itself does not change — only the weight on it",
      );
      // Drill history is better evidence, so the prior's contribution shrinks.
      assert.ok(cold.priority > warm.priority);
    });

    it("spends less of a diagnostic on what the papers already measured", () => {
      // The exact complaint this was built for: Reading Comprehension at
      // 5-of-6 should not outrank an untouched concept just by being
      // familiar, and must not outrank a concept measured at 1-of-3.
      const rc = scoreConcept(
        candidate({ conceptId: "ENGLISH/rc", subject: "ENGLISH", label: "Reading Comprehension", prior: { correct: 5, total: 6 } }),
        opts,
      );
      const unseen = scoreConcept(candidate({ conceptId: "GK/x", label: "Static GK" }), opts);
      const weak = scoreConcept(candidate({ prior: { correct: 1, total: 3 } }), opts);

      assert.ok(weak.priority > rc.priority, "a measured weakness beats a measured strength");
      assert.ok(
        unseen.priority > rc.priority,
        "an unmeasured concept beats one the papers already scored 5 of 6",
      );
    });

    it("changes nothing for a candidate with no papers", () => {
      const without = scoreConcept(candidate(), opts);
      assert.equal(without.terms.priorWeakness, 0);
      assert.equal(categorise(candidate(), cfg, now), "EXPLORATION");
    });
  });

  describe("explaining itself", () => {
    it("quotes the papers when that is why the question was chosen", () => {
      const f = focusFor("WEAKNESS", "Percentages", null, cfg, now, { correct: 4, total: 12 });
      assert.ok(f.detail, "a weakness picked from papers must still say why");
      assert.match(f.detail!, /mock tests and contests/);
      assert.match(f.detail!, /33%/);
    });

    it("does not invent a reason when the papers are silent", () => {
      const f = focusFor("WEAKNESS", "Percentages", null, cfg, now, null);
      assert.equal(f.detail, null);
    });
  });
});
