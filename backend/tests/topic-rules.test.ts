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

    it("reads an instrument, a dance or a festival as culture, not as a date", () => {
      // Every one of these also carries a year, an award or a place that a
      // later rule would claim. The arts rules run first for exactly that
      // reason, and these are the real stems that forced the ordering.
      for (const text of [
        "Who among the following musicians is popular for his mastery over the musical instrument Sitar?",
        "Hindustani singer Pandit Venkatesh Kumar was honoured with 'Kalidas Samman-2022' by which state government?",
        "Mohan Veena player, Pandit Vishwa Mohan Bhatt won the ____________ Award in the year 1994.",
        "'Mati-Akhora' is associated with which of the following classical dances of India?",
        "Yakshagan is a folk dance of which of the following states?",
        "Who among the following dancers was the first one from the state of Odisha to be conferred the Padma Vibhushan Award?",
        "Which of the following festivals in Punjab is celebrated to commemorate the formation of the Khalsa Panth?",
        "Which of the following playback singers is the recipient of the Karnataka Ratna Award 2005?",
      ]) {
        assert.equal(topicOf("GK", text), "Art & Culture", text.slice(0, 48));
      }
    });

    it("gives a question about a landform in a historical setting to history", () => {
      // History and geography share a whole vocabulary. A question about the
      // seven rivers of the Vedic Aryans is history that happens to name
      // rivers, which is why history is asked first.
      assert.equal(
        topicOf("GK", "The Vedic Aryans lived in the area called Sapt-Sindhu, which means area drained by seven rivers. One of them is Jhelum. What was its ancient name?"),
        "Indian History",
      );
      assert.equal(
        topicOf("GK", "Details about Sudarshana lake is given in a rock inscription at Girnar, composed to record the achievements of the Shaka ruler ______."),
        "Indian History",
      );
      // And geography keeps everything with no historical marker on it.
      assert.equal(
        topicOf("GK", "Subansiri, Jia Bharali and Dhansiri are the major tributaries of which river?"),
        "Geography (India & World)",
      );
      assert.equal(
        topicOf("GK", "Which plateaus are very fertile because they are rich in black soil?"),
        "Geography (India & World)",
      );
    });

    it("does not read a surname as a dynasty", () => {
      // `gupta` is both a dynasty and one of the commonest Indian surnames.
      // Unqualified, it sent a question about a chess player to Indian
      // History.
      assert.equal(classifyTopic({ subject: "GK", text: "Sankalp Gupta is associated with which of the following events?" }), null);
      assert.equal(
        topicOf("GK", "Chandragupta Maurya's court was visited by which Greek ambassador?"),
        "Indian History",
      );
      assert.equal(
        topicOf("GK", "The Gupta dynasty is associated with which period of Indian history?"),
        "Indian History",
      );
    });

    it("treats a named day as a day, whatever the day is about", () => {
      // "World Wetlands Day" is a question about a date; the geography rule
      // would otherwise claim it for the word "wetlands".
      assert.equal(
        topicOf("GK", "According to Ramsar Convention, which of the following is World Wetlands Day?"),
        "Static GK (Books, Awards, Days)",
      );
      assert.equal(
        topicOf("GK", "Which of the following days is celebrated as 'World Water Day'?"),
        "Static GK (Books, Awards, Days)",
      );
    });

    it("treats a Nobel Prize question as an award question, not as science", () => {
      // What it tests is who won, not chemistry — and the chemistry rule
      // runs first, so this needs its own rule ahead of it.
      assert.equal(
        topicOf("GK", "When did Linus Carl Pauling receive the Nobel Prize in Chemistry for his research into the nature of the chemical bond?"),
        "Static GK (Books, Awards, Days)",
      );
    });

    it("matches a plural the same as a singular", () => {
      // Every one of these was missed by a pattern whose word boundary sat
      // against the plural s: `\bplayback singer\b` does not match
      // "playback singers", and `\bscheme\b` does not match "schemes".
      for (const [text, topic] of [
        ["Which of the following schemes provides risk coverage of 2 lakh?", "Current Affairs"],
        ["Who among the following freedom fighters is known as 'Deshbandhu'?", "Indian History"],
        ["The Tripartite struggle happened among the Palas, the Pratiharas and the ______.", "Indian History"],
        ["Which of the following biosphere reserves was first established by the Government of India?", "Geography (India & World)"],
      ] as [string, string][]) {
        assert.equal(topicOf("GK", text), topic, text.slice(0, 46));
      }
    });

    it("matches a mountain pass, which is not spelt like its plural", () => {
      // `passes?` reads as "passe" plus an optional s, because the base word
      // already ends in one. It matched nothing at all.
      assert.equal(
        topicOf("GK", "Name the pass in Uttarakhand which is used by pilgrims to Kailash-Mansarovar Yatra."),
        "Geography (India & World)",
      );
    });

    it("leaves a question it cannot read alone", () => {
      // Two of these are filed under GK but are not GK questions at all —
      // the bank has a handful of mis-subjected rows. Labelling them with a
      // GK topic would bury the real problem.
      for (const text of [
        "If in a circle a chord of length 14 cm is at a distance of 24 cm from its centre, then the radius is:",
        "In a team of seven members, the average age of six of the members is 42 years.",
        "Which of the following is related to neem?",
      ]) {
        assert.equal(classifyTopic({ subject: "GK", text }), null, text.slice(0, 44));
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
