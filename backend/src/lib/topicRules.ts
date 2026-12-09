import { TOPICS_BY_SUBJECT, type Subject } from "./topics";

/**
 * Working out what a question is about from how it is worded.
 *
 * ── Why this exists ────────────────────────────────────────────────────
 *
 * `questions.topic` is the label everything adaptive reads: the drill
 * engine's concepts, mastery, the coverage report, and anything built on
 * them later. Almost the whole bank was imported without one, which leaves
 * those features reading four section-sized buckets instead of a syllabus —
 * "more percentage practice" quietly meaning "more Quant".
 *
 * Tagging a thousand questions by hand is the obvious fix and a bad use of a
 * week. SSC stems are formulaic to the point of being templates — "Select the
 * most appropriate synonym of the given word", "In a certain code language" —
 * so most of them can be read off the wording with confidence.
 *
 * ── What this is careful about ─────────────────────────────────────────
 *
 * It labels only what it is sure of. Every rule carries a confidence, a
 * question matching nothing returns null, and the caller writes only HIGH
 * matches by default. Being wrong here is worse than being absent: an absent
 * topic reads as untagged and gets reviewed, while a wrong one silently
 * trains the wrong concept and corrupts a mastery score that is expensive to
 * rebuild.
 *
 * It also does not touch difficulty. Nothing in a question's text measures
 * how hard it is — see `calibrateDifficulty` in the script for the honest
 * version, which reads how candidates actually performed.
 *
 * Pure and exported so the rules can be tested against real stems rather
 * than eyeballed in a migration.
 */

export type Confidence = "HIGH" | "MEDIUM";

export interface Classification {
  topic: string;
  confidence: Confidence;
  /** Which rule fired, so a surprising label can be traced back. */
  rule: string;
}

export interface Classifiable {
  subject: Subject;
  text: string;
  questionType?: string | null;
  /** A question hanging off a shared passage or data table. */
  hasPassage?: boolean;
}

/** One rule: a pattern, the topic it implies, and how sure that makes us. */
interface Rule {
  topic: string;
  confidence: Confidence;
  /** Named so a classification can say which rule produced it. */
  name: string;
  test: RegExp;
}

/** Strips markup and normalises whitespace, so patterns match the prose. */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

// ── English ───────────────────────────────────────────────────────────────
//
// Almost entirely template stems, which is why this section is the most
// reliable of the four.
const ENGLISH_RULES: Rule[] = [
  { topic: "Synonyms & Antonyms", confidence: "HIGH", name: "en/synonym", test: /\bsynonym\b/i },
  { topic: "Synonyms & Antonyms", confidence: "HIGH", name: "en/antonym", test: /\bantonym|opposite (in )?meaning|similar in meaning|means the same as the given word/i },
  { topic: "Spelling Correction", confidence: "HIGH", name: "en/spelling", test: /\b(in)?correctly spel|spel\w* (in)?correctly|misspel|spelling/i },
  { topic: "Idioms & Phrases", confidence: "HIGH", name: "en/idiom", test: /\bidiom|\bphrasal verb\b|\bproverb\b/i },
  {
    topic: "One Word Substitution",
    confidence: "HIGH",
    name: "en/one-word",
    test: /one-?\s*word substitut|single word.{0,30}substitut|substitut.{0,30}(for the )?given (group of words|phrase)\b|means the same as the group of words/i,
  },
  {
    topic: "Spotting Errors",
    confidence: "HIGH",
    name: "en/error",
    test: /\b(segment|part|portion).{0,60}(grammatical )?error|identify the (segment|part).{0,40}error|error.{0,30}\bsegment\b/i,
  },
  {
    topic: "Para Jumbles",
    confidence: "HIGH",
    name: "en/jumble",
    test: /jumbl|rearrange the (following )?(parts|sentences)|correct (order|sequence) of the (sentences|parts)/i,
  },
  {
    topic: "Sentence Improvement",
    confidence: "HIGH",
    name: "en/improvement",
    test: /substitute the (underlined|bracketed)|improve(ment of)? the (underlined|bold|given) (segment|part|sentence)|no (improvement|substitution) (is )?(required|needed)|word segment for the underlined/i,
  },
  {
    topic: "Active & Passive Voice",
    confidence: "HIGH",
    name: "en/voice",
    // "active voice", "voice (active/passive) form" and "correct passive
    // form" are one question type worded three ways.
    test: /\b(active|passive) voice\b|voice \(active\/passive\)|correct (active|passive) form/i,
  },
  {
    topic: "Direct & Indirect Speech",
    confidence: "HIGH",
    name: "en/speech",
    test: /\b(direct|indirect|reported) speech\b|narration|correct (direct|indirect) form/i,
  },
  {
    topic: "Cloze Test",
    confidence: "HIGH",
    name: "en/cloze",
    test: /cloze|\bpassage.{0,40}blanks? numbered|fill in the blanks? in the (given )?passage/i,
  },
  // Deliberately last of the English rules: "fill in the blank" also appears
  // inside cloze and one-word stems, so the more specific ones must win.
  {
    topic: "Fill in the Blanks",
    confidence: "HIGH",
    name: "en/blank",
    test: /fill in the blank|to fill in the blank|complete the (given )?sentence/i,
  },
];

// ── Reasoning ─────────────────────────────────────────────────────────────
const REASONING_RULES: Rule[] = [
  {
    topic: "Coding-Decoding",
    confidence: "HIGH",
    name: "rs/code",
    test: /in a certain code|coded as|code language|decoded? as/i,
  },
  {
    topic: "Blood Relations",
    confidence: "HIGH",
    name: "rs/blood",
    test: /\b(father|mother|brother|sister|son|daughter|husband|wife|uncle|aunt|nephew|niece|grand(father|mother|son|daughter))\b.{0,120}\b(related|relation)\b|how is .{0,40}related to|means that [A-Z] is the (brother|sister|father|mother|son|daughter|wife|husband)/i,
  },
  {
    topic: "Non-Verbal Reasoning",
    confidence: "HIGH",
    name: "rs/figure",
    test: /\bfigure\b.{0,60}\b(embedded|complete|pattern|series)|how many (triangles|squares|rectangles)|mirror image|water image|paper.{0,40}(fold|cut)|\bdice\b|option figure/i,
  },
  {
    topic: "Mathematical Operations",
    confidence: "HIGH",
    name: "rs/ops",
    // A bare "mathematical operations" is not enough: the commonest
    // classification stem in the bank is "the second number is obtained by
    // applying certain mathematical operations", which is a relationship
    // question, not an operator-substitution one.
    test: /signs?.{0,40}interchang|interchang.{0,40}signs?|which two (signs|numbers)|combination of mathematical signs|'[^']{1,4}' means '[^']{1,12}'/i,
  },
  {
    topic: "Venn Diagram",
    confidence: "HIGH",
    name: "rs/venn",
    test: /venn diagram|best represents? the relationship between the (following )?classes/i,
  },
  {
    topic: "Direction & Distance",
    confidence: "HIGH",
    name: "rs/direction",
    test: /\b(north|south|east|west)(-?(east|west))?\b.{0,80}\b(walk|turn|drive|travel|facing|direction|metres|meters|km)\b/i,
  },
  {
    topic: "Order & Ranking",
    confidence: "HIGH",
    name: "rs/rank",
    test: /\brank(ed|s)? (from|in)\b|position from the (top|bottom|left|right)|tallest|shortest.{0,40}\brow\b/i,
  },
  {
    topic: "Seating Arrangement & Puzzles",
    confidence: "HIGH",
    name: "rs/seating",
    test: /seated|sitting (in a|around)|facing the (centre|center|north|south)|\barrangement\b.{0,40}\b(row|circle|table)\b/i,
  },
  {
    topic: "Classification (Odd One Out)",
    confidence: "HIGH",
    name: "rs/odd",
    test: /odd (one out|group|number|word|letter)|does not belong|is different from the (other|rest)|not belong to the (same )?group|(three|four) are alike|alike in (a certain|some) (way|manner)|somehow identical|\buneven\b/i,
  },
  {
    topic: "Analogy",
    confidence: "HIGH",
    name: "rs/analogy",
    test: /related to the (first|second|third|fourth|fifth) (word|number|letter-cluster|term).{0,60}same way|in the same way as the (second|first)|is related to .{0,60}in the same way|related in the same way|select the set in which|following (a |the )?certain logic|word pair whose two words are related/i,
  },
  {
    topic: "Syllogism & Statement-Conclusion",
    confidence: "HIGH",
    name: "rs/statements",
    // Most of these are stored as STANDARD questions with the statements in
    // the stem, so the question type alone does not find them.
    test: /statements? (are |is )?given.{0,60}conclusions?|statements and conclusions|conclusions? numbered|assuming (that )?the (statement|information)/i,
  },
  {
    topic: "Series (Number & Alphabet)",
    confidence: "HIGH",
    name: "rs/series",
    test: /\bseries\b|replace the question mark|come(s)? next in|continue the (given )?(pattern|sequence)|letter-cluster|number.{0,30}that can replace/i,
  },
];

// ── Quantitative aptitude ────────────────────────────────────────────────
//
// Ordered from the most distinctive vocabulary outward: a profit question
// mentioning a percentage must land on Profit & Loss, not Percentage.
const QUANT_RULES: Rule[] = [
  {
    topic: "Geometry & Mensuration",
    confidence: "HIGH",
    name: "qa/geometry-glyph",
    // Checked before everything else because these glyphs are decisive:
    // an angle sign or a triangle is geometry whatever else the stem
    // mentions, and "the length of CP" would otherwise read as cost price.
    test: /[∠∆Δ]|\bbisect|\bcongruen/i,
  },
  {
    topic: "Simple & Compound Interest",
    confidence: "HIGH",
    name: "qa/interest",
    test: /\b(simple|compound) interest\b|per annum|\bcompounded\b|\binstal(l)?ments?\b/i,
  },
  {
    topic: "Profit, Loss & Discount",
    confidence: "HIGH",
    name: "qa/profit",
    // The price abbreviations only count beside a price. Written as
    // "C\.?P\.?" the pattern collapsed to a bare capital C; written as a
    // bare \bCP\b it claimed "the length of CP" in a geometry question.
    test: /\b(cost price|selling price|marked? (it )?at|marked price|discount|profit|loss of|markup)\b|\b(CP|SP|MP)\b.{0,40}(₹|Rs\.?|rupees|price|article|sold)/i,
  },
  {
    topic: "Time, Speed & Distance",
    confidence: "HIGH",
    name: "qa/tsd",
    test: /\bkm\/h|km per hour|m\/(s|min)\b|\bupstream\b|\bdownstream\b|still water|\btrain\b.{0,60}\b(speed|cross|platform|pole)|average speed|\bboat(man)?\b|circular (track|field)|(against|along with) the current|at (a )?constant speeds?|at a speed of/i,
  },
  {
    topic: "Time & Work, Pipes & Cisterns",
    confidence: "HIGH",
    name: "qa/work",
    test: /piece of (the )?work|(complete|finish)(s|d)? (the|a|his|her) (work|project|job|task)|\bpipes?\b.{0,40}\b(fill|empty|cistern|tank)|\bcistern\b|working together|\bman-days?\b/i,
  },
  {
    topic: "Trigonometry & Height and Distance",
    confidence: "HIGH",
    name: "qa/trig",
    test: /\b(sin|cos|tan|cot|sec|cosec)\b|angle of (elevation|depression)|trigonometric/i,
  },
  {
    topic: "Geometry & Mensuration",
    confidence: "HIGH",
    name: "qa/geometry",
    // Plurals matter: "In triangles ABC and DEF" is the commonest geometry
    // stem in the bank, and a \btriangle\b anchor misses every one of them.
    // The angle and delta glyphs are the other reliable tell.
    //
    // "square" and "rectangle" are deliberately absent: "the square of its
    // weight" and "square root" are algebra and ratio questions, and adding
    // the bare nouns claimed them. "area of" catches the genuine ones.
    test: /\b(circles?|spheres?|cylinders?|cones?|triangles?|quadrilaterals?|parallelograms?|rhombus|trapezium|hemispheres?|cubes?|cuboidal?)\b|curved surface area|total surface area|\bcircumcentre|\bincentre|\bchord\b|\btangent\b|\bradius\b|\bdiagonals?\b|[∠∆Δ]|\bcongruen|\bbisector\b|\barea of\b/i,
  },
  {
    topic: "Average & Mixture",
    confidence: "HIGH",
    name: "qa/average",
    test: /\baverage\b|\bmean\b.{0,30}\bof\b|mixes? .{0,40}(varieties|quantities)|\bmixture\b|\balligation\b/i,
  },
  {
    topic: "Number System & Simplification",
    confidence: "HIGH",
    name: "qa/number",
    test: /divisible by|\bdivisibility\b|\bL\.?C\.?M\.?\b|\bH\.?C\.?F\.?\b|greatest (number|value of)|remainder|\bprime\b|simplif|value of the (following )?expression|unit digit/i,
  },
  {
    topic: "Ratio, Proportion & Partnership",
    confidence: "HIGH",
    name: "qa/ratio",
    test: /\bratio\b|\bproportion(al)?\b|varies (directly|inversely)|\bpartnership\b|divided? (it |the amount )?(in|among|between).{0,30}ratio|\b[A-Z]\s*:\s*[A-Z]\b|\s::\s/i,
  },
  {
    topic: "Algebra",
    confidence: "HIGH",
    name: "qa/algebra",
    test: /\bif x\b|\bx\s*\+\s*\d*\s*y\b|\bpolynomial\b|\bquadratic\b|\bequations?\b|\broots?\b.{0,30}equation|x\^?\s*\d|x²|infinite(ly)? (many )?solutions?|\by\s*=\s*[a-z0-9]/i,
  },
  {
    topic: "Data Interpretation",
    confidence: "HIGH",
    name: "qa/di",
    test: /\b(bar|pie|line) (graph|chart)\b|the (following )?table shows|study the (given )?(table|graph|chart)/i,
  },
  // Last: a percentage appears in half of all Quant questions, so it only
  // claims the ones nothing more specific has taken.
  {
    topic: "Percentage",
    confidence: "HIGH",
    name: "qa/percentage",
    test: /\bper ?cent(age)?\b|%/i,
  },
];

// ── General awareness ────────────────────────────────────────────────────
//
// The weakest section, and marked accordingly. GK questions are genuinely
// ambiguous — a 2022 appointment is both Current Affairs and Polity — so most
// rules here are MEDIUM and land in the review queue rather than being
// written automatically.
const GK_RULES: Rule[] = [
  {
    topic: "Indian Polity & Constitution",
    confidence: "HIGH",
    name: "gk/polity",
    test: /\bArticle \d|\bconstitution\b|fundamental (rights?|duties)|directive principles|\b(lok|rajya) sabha\b|\bparliament\b|\bamendment\b|\bjudiciary\b|high court|supreme court/i,
  },
  {
    topic: "Sports",
    confidence: "HIGH",
    name: "gk/sports",
    // "games/sports" and "which of the following sports" are both common
    // stems; the bare word is a strong enough signal inside GK to take.
    test: /\bsports?\b|\b(olympic|commonwealth games|asian games|national games|world cup|trophy|tournament|championship)\b|\barjuna award\b|khel ratna|\b(cricket|hockey|football|badminton|kabaddi|wrestling|weightlifting|boxing|chess|tennis|golf)\b/i,
  },
  {
    topic: "General Science — Biology",
    confidence: "HIGH",
    name: "gk/bio",
    test: /\b(cell|gamete|chromosome|enzyme|photosynthesis|bacteri|virus|vitamin|blood|tissue|organis|species|plant|respiration|digest)\w*/i,
  },
  {
    topic: "General Science — Chemistry",
    confidence: "HIGH",
    name: "gk/chem",
    test: /\b(acid|alkali|basicity|valency|atomic (number|mass)|periodic table|compound|molecul|oxid|chemical formula|isotope)\w*/i,
  },
  {
    topic: "General Science — Physics",
    confidence: "HIGH",
    name: "gk/physics",
    test: /\b(velocity|acceleration|newton|refraction|reflection|magnet|electric current|resistance|optic|thermodynamic|momentum|gravitation)\w*/i,
  },
  {
    topic: "Indian Economy",
    confidence: "HIGH",
    name: "gk/economy",
    test: /\bunion budget\b|\bG\.?D\.?P\.?\b|\bfiscal\b|\binflation\b|\bRBI\b|reserve bank|\btax(ation)?\b|five.year plan|\bNITI Aayog\b|public sector|\bexports?\b|\bindustry ranks\b/i,
  },
  {
    topic: "Indian History",
    confidence: "MEDIUM",
    name: "gk/history",
    test: /\b(dynasty|empire|battle of|movement|satyagraha|revolt|mughal|maurya|chola|gupta|sultanate|british|freedom struggle|viceroy|independence)\b|\bin (17|18|19)\d\d\b/i,
  },
  {
    topic: "Art & Culture",
    confidence: "MEDIUM",
    name: "gk/culture",
    test: /\b(dance|festival|classical music|painting|temple|folk|heritage|monument|handicraft|raga)\b/i,
  },
  {
    topic: "Geography (India & World)",
    confidence: "MEDIUM",
    name: "gk/geo",
    test: /\b(river|mountain|plateau|desert|forest|rainfall|monsoon|latitude|longitude|port|state of|district|soil|climate|lake|glacier)\b/i,
  },
  {
    topic: "Computer & Technology",
    confidence: "MEDIUM",
    name: "gk/tech",
    test: /\b(computer|software|hardware|internet|keyboard|processor|algorithm|database|satellite|ISRO|spacecraft)\b/i,
  },
  {
    topic: "Static GK (Books, Awards, Days)",
    confidence: "MEDIUM",
    name: "gk/static",
    test: /author of the book|\bwritten by\b|\bawarded?\b|\bprize\b|observed (on|every)|\bday is celebrated\b|\bcapital of\b|\bcurrency of\b/i,
  },
  {
    topic: "Current Affairs",
    confidence: "MEDIUM",
    name: "gk/current",
    test: /\bin (20(1[89]|2\d))\b|recently|has been appointed|newly appointed|\bin june 202\d\b/i,
  },
];

const RULES: Partial<Record<Subject, Rule[]>> = {
  ENGLISH: ENGLISH_RULES,
  REASONING: REASONING_RULES,
  QUANT: QUANT_RULES,
  GK: GK_RULES,
};

/**
 * What a question is about, or null when nothing is sure enough.
 *
 * Structural signals are checked first and beat any wording: a question
 * carrying a syllogism's statements *is* a syllogism, and an English question
 * hanging off a passage *is* comprehension, whatever its stem happens to say.
 */
export function classifyTopic(q: Classifiable): Classification | null {
  const subject = q.subject;
  const topics = TOPICS_BY_SUBJECT[subject];
  // Only the four SSC sections have a syllabus list. CAT questions are
  // labelled with tags instead, and must be left alone.
  if (!topics) return null;

  if (q.questionType === "SYLLOGISM" && subject === "REASONING") {
    return { topic: "Syllogism & Statement-Conclusion", confidence: "HIGH", rule: "type/syllogism" };
  }
  if (q.questionType === "TABLE") {
    if (subject === "QUANT") return { topic: "Data Interpretation", confidence: "HIGH", rule: "type/table" };
  }
  if (q.hasPassage) {
    if (subject === "ENGLISH") {
      // Both hang off a Passage row, but they train different things: a
      // numbered blank in a passage is a cloze, not comprehension.
      const blanks = /\bblanks?\b|\bblank (no|number)\b/i.test(plainText(q.text));
      return blanks
        ? { topic: "Cloze Test", confidence: "HIGH", rule: "passage/cloze" }
        : { topic: "Reading Comprehension", confidence: "HIGH", rule: "passage/english" };
    }
    if (subject === "QUANT") {
      return { topic: "Data Interpretation", confidence: "HIGH", rule: "passage/quant" };
    }
  }

  const text = plainText(q.text);
  if (!text) return null;

  for (const rule of RULES[subject] ?? []) {
    if (rule.test.test(text)) {
      // A rule naming a topic the syllabus does not hold is a typo in this
      // file, and would be written to the database as a topic nothing can
      // filter on. Refuse rather than persist it.
      if (!topics.includes(rule.topic)) return null;
      return { topic: rule.topic, confidence: rule.confidence, rule: rule.name };
    }
  }
  return null;
}

/** Every rule name, so a report can show which fired and which never do. */
export function ruleNames(): string[] {
  return [
    "type/syllogism",
    "type/table",
    "passage/english",
    "passage/cloze",
    "passage/quant",
    ...Object.values(RULES).flatMap((rs) => (rs ?? []).map((r) => r.name)),
  ];
}
