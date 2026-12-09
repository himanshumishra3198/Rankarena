/**
 * The topic classifier.
 *
 * Every stem below is a real one from the question bank, trimmed. That
 * matters more than usual here: the rules exist to read *these* templates,
 * and a rule tested against prose invented to suit it proves nothing.
 *
 * The rule the whole file turns on is that being wrong is worse than being
 * absent. An unlabelled question reads as untagged and gets reviewed; a
 * mislabelled one silently trains the wrong concept and corrupts a mastery
 * score that is expensive to rebuild. So the assertions care as much about
 * what is *not* claimed as about what is.
 *
 * Pure — no database, no server. The reference below is what the other
 * database-free suites use: the tsconfig only includes `src`, so a test that
 * imports nothing pulling in the node typings has to ask for them.
 */
/// <reference types="node" />
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { classifyTopic, plainText, ruleNames } from "../src/lib/topicRules";
import { TOPICS_BY_SUBJECT, isValidTopic, type Subject } from "../src/lib/topics";

function topicOf(subject: Subject, text: string, extra: { questionType?: string; hasPassage?: boolean } = {}) {
  return classifyTopic({ subject, text, ...extra })?.topic ?? null;
}

describe("the topic classifier", () => {
  it("only ever produces topics the syllabus actually holds", () => {
    // A rule naming a topic that is not in topics.ts would write a label
    // nothing can filter on, and the admin topic picker would never offer it.
    const stems: [Subject, string][] = [
      ["ENGLISH", "Select the most appropriate synonym of the given word. Generic"],
      ["ENGLISH", "Select the INCORRECTLY spelt word."],
      ["REASONING", "In a certain code language, 'PLIERS' is coded as MMAFJO."],
      ["QUANT", "A motorboat whose speed is 20 km/h in still water takes 30 minutes more."],
      ["GK", "Which of the following Articles of the Indian Constitution mentions that..."],
    ];
    for (const [subject, text] of stems) {
      const topic = topicOf(subject, text);
      if (!topic) assert.fail(`nothing matched: ${text}`);
      assert.ok(
        TOPICS_BY_SUBJECT[subject].includes(topic),
        `"${topic}" is not a ${subject} topic`,
      );
      assert.ok(isValidTopic(subject, topic));
    }
  });

  it("never labels a CAT question", () => {
    // CAT is labelled with tags, not this column, and the admin write path
    // nulls `topic` for it. Writing one here would be invisible and wrong.
    assert.equal(topicOf("VARC" as unknown as Subject, "Select the most appropriate synonym of the given word."), null);
    assert.equal(topicOf("QA" as unknown as Subject, "A motorboat whose speed is 20 km/h in still water."), null);
    assert.equal(topicOf("DILR" as unknown as Subject, "Study the given table carefully."), null);
  });

  it("says nothing when nothing fits", () => {
    assert.equal(topicOf("REASONING", "aaa"), null);
    assert.equal(topicOf("QUANT", ""), null);
    assert.equal(topicOf("GK", "Which of the following is correct?"), null);
  });

  describe("structure beats wording", () => {
    it("reads a syllogism off its type", () => {
      // The stem of a syllogism is often empty — its statements live in
      // structuredData — so there is nothing to pattern-match on.
      assert.equal(
        topicOf("REASONING", "", { questionType: "SYLLOGISM" }),
        "Syllogism & Statement-Conclusion",
      );
    });

    it("reads comprehension off the passage, whatever the stem says", () => {
      // This stem would otherwise match the synonym rule. A question hanging
      // off a reading passage is comprehension regardless.
      assert.equal(
        topicOf("ENGLISH", "Select the most appropriate synonym of the word in bold.", { hasPassage: true }),
        "Reading Comprehension",
      );
    });

    it("tells a cloze passage apart from a comprehension one", () => {
      // Both hang off a Passage row and would otherwise be indistinguishable,
      // but they train different things.
      assert.equal(
        topicOf("ENGLISH", "Select the most appropriate option to fill in blank No. 2.", { hasPassage: true }),
        "Cloze Test",
      );
    });

    it("reads data interpretation off a table or data set", () => {
      assert.equal(topicOf("QUANT", "What is the ratio?", { questionType: "TABLE" }), "Data Interpretation");
      assert.equal(topicOf("QUANT", "What is the ratio?", { hasPassage: true }), "Data Interpretation");
    });
  });

  describe("English", () => {
    const cases: [string, string][] = [
      ["Select the most appropriate synonym of the given word. Generic", "Synonyms & Antonyms"],
      ["Select the most appropriate antonym of the given word. FLEXIBLE", "Synonyms & Antonyms"],
      ["Select the INCORRECTLY spelt word.", "Spelling Correction"],
      ["Select the most appropriate meaning of the given idiom. Bang for the buck", "Idioms & Phrases"],
      [
        "The following sentence has been split into four segments. Identify the segment that contains a grammatical error.",
        "Spotting Errors",
      ],
      [
        "Select the most appropriate option to fill in the blank. The government has warned the traders not to _____ onions.",
        "Fill in the Blanks",
      ],
      ["Select the correct passive voice of the given sentence.", "Active & Passive Voice"],
      ["Select the option that expresses the given sentence in indirect speech.", "Direct & Indirect Speech"],
      ["Select the most appropriate one word substitution for the given group of words.", "One Word Substitution"],
      [
        // "the given sentence" is improvement phrasing, not substitution.
        "Select the most appropriate option that can substitute the underlined word in the given sentence.",
        "Sentence Improvement",
      ],
      ["Rearrange the following parts to form a meaningful sentence.", "Para Jumbles"],
    ];
    for (const [text, expected] of cases) {
      it(`reads "${text.slice(0, 44)}…" as ${expected}`, () => {
        assert.equal(topicOf("ENGLISH", text), expected);
      });
    }
  });

  describe("Reasoning", () => {
    const cases: [string, string][] = [
      ["In a certain code language, 'PLIERS' is coded as MMAFJO. How will 'WRENCH' be coded?", "Coding-Decoding"],
      [
        'Pointing to a man, Rocky said, "He is the father of the daughter of my daughter-in-law." How is Rocky related to the man?',
        "Blood Relations",
      ],
      ["How many triangles are there in the given figure?", "Non-Verbal Reasoning"],
      ["Select the option figure in which the given figure is embedded.", "Non-Verbal Reasoning"],
      ["Which two signs and two numbers should be interchanged to make the equation correct?", "Mathematical Operations"],
      [
        "Select the option that is related to the third word in the same way as the second word is related to the first.",
        "Analogy",
      ],
      [
        "Select the letter-cluster from among the given options that can replace the question mark.",
        "Series (Number & Alphabet)",
      ],
      ["Select the option that does not belong to the group.", "Classification (Odd One Out)"],
    ];
    for (const [text, expected] of cases) {
      it(`reads "${text.slice(0, 44)}…" as ${expected}`, () => {
        assert.equal(topicOf("REASONING", text), expected);
      });
    }
  });

  describe("Quantitative aptitude", () => {
    const cases: [string, string][] = [
      ["0.5 is what percentage of 20?", "Percentage"],
      [
        "Rohini buys a Bluetooth headphone set for ₹1,700 and marks it at ₹2,000. Later she allows a discount.",
        "Profit, Loss & Discount",
      ],
      [
        "In what time will ₹10,000 at 4% per annum produce the same interest as ₹8,000 does in 4 years at 5% simple interest?",
        "Simple & Compound Interest",
      ],
      [
        "A person travels 120 km at 80 km/h, the next 100 km at 40 km/h, and comes back.",
        "Time, Speed & Distance",
      ],
      [
        "A motorboat whose speed is 20 km/h in still water takes 30 minutes more to go 24 km upstream.",
        "Time, Speed & Distance",
      ],
      [
        "P, Q and R can complete a piece of work in 9, 12 and 18 days respectively. Working together, how much work can they do?",
        "Time & Work, Pipes & Cisterns",
      ],
      [
        "The curved surface area of the sphere is 154 cm2. Find the volume of the sphere.",
        "Geometry & Mensuration",
      ],
      ["Which of the following can be the value of k so that 217924k is divisible by 6?", "Number System & Simplification"],
      [
        "A merchant mixes two varieties of sugar of 5 kg and 3 kg, which cost him ₹4 and ₹6 per kg.",
        "Average & Mixture",
      ],
      ["The cost of a diamond varies directly as the square of its weight.", "Ratio, Proportion & Partnership"],
      ["If the angle of elevation of the top of a tower is 30 degrees, find its height.", "Trigonometry & Height and Distance"],
    ];
    for (const [text, expected] of cases) {
      it(`reads "${text.slice(0, 44)}…" as ${expected}`, () => {
        assert.equal(topicOf("QUANT", text), expected);
      });
    }

    it("gives a profit question to profit, not percentage", () => {
      // Half of all Quant questions mention a percentage, so the generic
      // rule must come last and must not claim the specific ones.
      assert.equal(
        topicOf("QUANT", "A shopkeeper marks an article 40% above cost and gives a 20% discount. Find the profit percentage."),
        "Profit, Loss & Discount",
      );
    });

    it("gives an interest question to interest, not percentage", () => {
      assert.equal(
        topicOf("QUANT", "Find the compound interest on ₹5,000 at 10% per annum for 2 years."),
        "Simple & Compound Interest",
      );
    });
  });

  describe("General awareness", () => {
    it("is confident where the vocabulary is unambiguous", () => {
      const hit = classifyTopic({
        subject: "GK",
        text: "Which of the following Articles of the Indian Constitution mentions that the State shall...",
      });
      if (!hit) assert.fail("the polity rule did not fire");
      assert.equal(hit.topic, "Indian Polity & Constitution");
      assert.equal(hit.confidence, "HIGH");
    });

    it("is only tentative where the subject genuinely overlaps", () => {
      // A 2022 appointment is both current affairs and polity; a battle is
      // both history and static GK. These belong in the review queue, not
      // written automatically, so they are marked MEDIUM.
      for (const text of [
        "Who has been appointed as the new chairman of the Central Board of Direct Taxes in June 2022?",
        "Who among the following Rajput rulers defeated Muhammad Ghori in the First Battle of Tarain in 1191?",
        "Who is the author of the book 'From Plassey to Partition'?",
      ]) {
        const hit = classifyTopic({ subject: "GK", text });
        if (!hit) assert.fail(`nothing matched: ${text}`);
        assert.equal(hit.confidence, "MEDIUM", `"${text.slice(0, 40)}" was claimed too confidently`);
      }
    });

    it("recognises the science sections", () => {
      assert.equal(topicOf("GK", "Which types of gametes are found in Spirogyra?"), "General Science — Biology");
      assert.equal(topicOf("GK", "Which of the following is a correct order of basicity?"), "General Science — Chemistry");
      assert.equal(
        topicOf("GK", "What is the velocity of a body under uniform acceleration?"),
        "General Science — Physics",
      );
    });

    it("recognises sport", () => {
      assert.equal(
        topicOf("GK", "Ms Bhakti Pradip Kulkarni was conferred with the Arjuna Award 2022."),
        "Sports",
      );
      assert.equal(topicOf("GK", "The term 'Back-stick' is used in which of the following games/sports?"), "Sports");
    });
  });

  describe("plain text", () => {
    it("strips the markup the editor stores", () => {
      assert.equal(plainText("<p>Select the <b>synonym</b>&nbsp;of the word.</p>"), "Select the synonym of the word.");
    });

    it("normalises the quotes a question bank is full of", () => {
      assert.equal(plainText("In a certain code, ‘PLIERS’"), "In a certain code, 'PLIERS'");
    });

    it("survives empty and markup-only input", () => {
      assert.equal(plainText(""), "");
      assert.equal(plainText("<p></p>"), "");
    });
  });

  it("names every rule it can fire, for the report", () => {
    const names = ruleNames();
    assert.ok(names.length > 30);
    assert.equal(new Set(names).size, names.length, "two rules share a name");
  });
});
