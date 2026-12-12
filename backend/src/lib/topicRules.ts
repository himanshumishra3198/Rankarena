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
// ── General awareness ─────────────────────────────────────────────────────
//
// ── On confidence ──────────────────────────────────────────────────────
//
// HIGH is reserved for vocabulary that names one thing and nothing else: a
// sitar, Bharatanatyam, Diwali, an Article of the Constitution, a gamete.
// Everything whose signal is genuinely shared — a date, an award, a
// movement, a river that might be history or geography — is MEDIUM, which
// keeps it out of an unreviewed `--apply` and into the review pass instead.
//
// That distinction matters more here than in the other three sections for a
// reason worth stating plainly: these patterns were written by reading the
// 188 untagged GK questions in the bank. Their accuracy on *those* is close
// to total, and their accuracy on questions nobody has looked at is unknown
// and certainly lower. Marking the arguable ones MEDIUM is how that
// uncertainty stays visible instead of being laundered into the database.
//
// The hardest of the four, and the reason is structural. English, reasoning
// and quant questions announce themselves in the stem — "select the synonym",
// "complete the series", "find the area" — so a rule can read the instruction
// and be right. A GK question is a plain question about the world, and what
// separates history from geography is the *subject matter*, not the phrasing.
//
// So these rules key off the entities a topic actually talks about: the
// instruments and dance forms of Art & Culture, the dynasties and movements
// of History, the landforms and crops of Geography. That makes order
// load-bearing in a way it is not elsewhere. A question about an award given
// to a sitar player in 2022 contains a musician, an award and a recent year,
// and would be caught by three different rules; the first one wins, so the
// most distinctive vocabulary has to be asked first.
//
// Hence the sequence below, roughly most-specific to most-general:
//
//   arts and sport        unmistakable vocabulary, and both are full of
//                         dates and awards that later rules would claim
//   polity and science    technical terms that mean one thing
//   economy, geography    domain nouns
//   history               dynasties, movements, the colonial period
//   current affairs       an explicit recent date, once everything with a
//                         subject of its own has been taken
//   static GK             the leftovers that are books, awards and days
const GK_RULES: Rule[] = [
  // ── Arts first ────────────────────────────────────────────────────────
  // Full of awards, dates and proper nouns that later rules would claim.
  {
    topic: "Art & Culture",
    confidence: "HIGH",
    name: "gk/arts-music",
    // Instruments by name: "instrument" alone also means a legal or a
    // scientific one.
    test: /\b(sitars?|sarods?|sarangis?|shehnais?|tablas?|veenas?|ghatams?|mridangams?|santoors?|bansuris?|flautists?|flutists?)\b|musical instruments?|\b(hindustani|carnatic)\b|classical music|\b(playback singers?|music[- ]composers?|musicians?|vocalists?|gharanas?|ragas?)\b|\bsangeet\b/i,
  },
  {
    topic: "Art & Culture",
    confidence: "HIGH",
    name: "gk/arts-dance",
    test: /\b(bharatanatyam|kathakali|kathak|odissi|kuchipudi|manipuri|mohiniyattam|sattriya|yakshagan\w*)\b|\b(classical|folk|tribal) danc\w*|\bdancers?\b|\bdance forms?\b|dance and music|music and danc\w*/i,
  },
  {
    topic: "Art & Culture",
    confidence: "HIGH",
    name: "gk/arts-festival",
    // Named festivals plus the generic word. "Day" is deliberately absent —
    // World Water Day and its kind are static GK, not culture.
    test: /\bfestivals?\b|\b(holi|bihu|vishu|onam|pongal|baisakhi|vaisakhi|diwali|deepavali|navratri|chhath|tschechu)\b|khalsa panth|raksha bandhan|ties of protection/i,
  },
  {
    topic: "Art & Culture",
    confidence: "MEDIUM",
    name: "gk/arts-other",
    test: /\b(sammans?|akademi|grammy|iifa)\b|\b(paintings?|sculptures?|handicrafts?|theatre)\b|\bauthored the play\b|\bliterary works?\b|shantiniketan|invited to perform|\bperform(ed)? at\b|\b(mosques?|temples?|forts?|monuments?|stupas?)\b|\btribes?\b.{0,70}\b(respect|ritual|custom|ceremon|departed)/i,
  },
  {
    topic: "Sports",
    confidence: "HIGH",
    name: "gk/sports",
    test: /\bsports?\b|\b(olympics?|commonwealth games|asian games|national games|world cup|troph(y|ies)|tournaments?|championships?)\b|\barjuna award\b|khel ratna|\b(gold|silver|bronze) medals?\b|\b(cricket|hockey|football|badminton|kabaddi|wrestling|weightlifting|boxing|chess|tennis|golf|archery)\b|associated with which of the following games/i,
  },

  // ── Two narrow rules that have to outrank their own subject matter ────
  //
  // A Nobel Prize question about chemical bonding is testing who won the
  // prize, not chemistry; an appointment with a date on it is current
  // affairs however economic the post. Both would otherwise be swallowed by
  // the domain rules below, which is why they sit here.
  {
    topic: "Static GK (Books, Awards, Days)",
    confidence: "MEDIUM",
    name: "gk/static-honour",
    // Named days go here too. "Which of the following is World Wetlands Day"
    // is a question about a date, whatever the day happens to be about —
    // otherwise the geography rule claims it for the word "wetlands".
    test: /\bnobel prize\b|\bbharat ratna\b|\bpadma (shri|bhushan|vibhushan)\b|\bworld .{0,25}day\b|\binternational .{0,25}day\b|\bdays? (is|are) (celebrated|observed)\b/i,
  },
  {
    topic: "Current Affairs",
    confidence: "MEDIUM",
    name: "gk/current-appointment",
    test: /\b(appointed|re.elected|sworn in|took (over|charge) as)\b.{0,80}\b20\d\d\b|\bin \w+ 20(1[89]|2\d)\b.{0,90}\b(appointed|elected|sworn)\b|newly appointed|has been appointed/i,
  },

  {
    topic: "Indian Polity & Constitution",
    confidence: "HIGH",
    name: "gk/polity",
    test: /\barticles? \d|\bconstitution(al)?\b|fundamental (rights?|duties)|directive principles|\b(lok|rajya) sabha\b|\bparliament\b|\bamendments?\b|\bjudiciary\b|\b(high|supreme) courts?\b|\bpresident('s)? (of india|office)\b|\bpresidents of india\b|panchayati raj|\bUPSC\b|comptroller and auditor general|audit and accounts|rights? to freedom|\bgovernors?\b|election commission|\bacts?\b.{0,40}\b(passed|enacted|gave the government|detention|repress)/i,
  },
  {
    topic: "General Science — Biology",
    confidence: "HIGH",
    name: "gk/bio",
    test: /\b(cells?|gametes?|chromosomes?|enzymes?|photosynthesis|bacteri\w*|virus(es)?|vitamins?|blood|tissues?|organisms?|species|respiration|digest\w*|hormones?|glands?|endocrine|nucleus|golgi|hydrophytes?|pneumatophores?|monoecious|dioecious|aves|mammals?|reptiles?|brain|neurons?|kidneys?|hearts?|livers?|lungs?)\b|\b(plants?|leaf|leaves|fruits?|flowers?|roots?|stems?)\b|birds? class|transmission of (disease|infection)|indirect transmission|\becosystems?\b|functional unit of nature/i,
  },
  {
    topic: "General Science — Chemistry",
    confidence: "HIGH",
    name: "gk/chem",
    test: /\b(acids?|alkalis?|basicity|valency|atomic (number|mass)|periodic table|compounds?|molecul\w*|oxides?|isotopes?|allotropes?|aldehydes?|ketones?|catalysts?|redox|nitrates?|chlorides?|sulphates?|hydrocarbons?|fullerence|fullerenes?)\b|chemical (formula|bond|reaction|dynamics)|\b(decomposition|combustion|displacement) reactions?\b|order reactions?|\bburning of\b|\bgas(es)? (is|are|plays|evolved)\b|which gas\b/i,
  },
  {
    topic: "General Science — Physics",
    confidence: "HIGH",
    name: "gk/physics",
    test: /\b(velocity|acceleration|newton|refraction|reflection|magnets?|magnetic|electric current|resistance|optics|thermodynamic\w*|momentum|gravitation\w*|electron beams?|cathode ray|phosphor|evaporat\w*|latent heat)\b|unit of (work|force|power|energy|resistance|current)|\bmotion\b|steady state of the universe/i,
  },
  {
    topic: "Computer & Technology",
    confidence: "HIGH",
    name: "gk/tech",
    test: /\b(computers?|software|hardware|internet|websites?|browsers?|keyboards?|processors?|algorithms?|databases?|cyberspace)\b|precursor of the internet/i,
  },
  {
    topic: "Indian Economy",
    confidence: "MEDIUM",
    name: "gk/economy",
    test: /\bunion budget\b|\bG\.?D\.?P\.?\b|\bfiscal\b|\binflation\b|\bRBI\b|reserve bank|\btax(ation|es)?\b|five.year plans?|\bNITI Aayog\b|public sector|\bexports?\b|national income|industrial polic\w*|\bindustry\/unit\b|circular flow|capital receipts?|fixed capital|foreign investment|\bdisinvest\w*|\bper capita\b|\bbanking\b|economic (survey|growth|reform)/i,
  },

  // ── History before geography ──────────────────────────────────────────
  //
  // The two share a vocabulary — rivers, ports, lakes, regions — and a
  // question about the Vedic Aryans' seven rivers or an inscription beside
  // a lake is history that happens to name a landform. Geography keeps
  // everything with no historical marker on it, which is most of it.
  {
    topic: "Indian History",
    confidence: "MEDIUM",
    name: "gk/history",
    test: /\b(dynast\w+|empires?|emperors?|battle of|satyagraha|revolts?|mughals?|mauryas?|cholas?|sultanate|vedic|harappan|indus valley|mahajanapadas?|shungas?|chalukyas?|pallavas?|rashtrakutas?|pratiharas?|palas\b|vijayanagara|khil[jn]i|khaljis?|ashoka|akbar|shivaji|marathas?|chandragupta|lichhavis?)\b|\b(gupta|chola|maurya|pala)\b.{0,20}\b(dynasty|empire|period|ruler|king|era)\b|\b(freedom (struggle|fighters?)|viceroys?|east india company|colonial|british (rule|india)|independence movement|national(ist)? movements?|congress session|national congress|swaraj|home rule|non.co.operation|civil disobedience|quit india|legions?)\b|\b(gandhi|nehru|ambedkar|tilak|subhas chandra bose|ram mohan roy)\b|\b(ramakrishna|vivekananda|dayanand|arya samaj|brahmo|theosophical|prarthana samaj)\b|\b(samaj|sabha|missions?|movements?|societ(y|ies))\b.{0,45}\b(founded|started|set up|led|formed|establish\w*)\b|\b(founded|started|set up|formed|establish\w*)\b.{0,45}\b(samaj|sabha|part(y|ies)|missions?|societ(y|ies)|association)\b|doctrine of lapse|drain of wealth|ryotwari|zamindari|\binscriptions?\b|\b(iron|bronze|stone) age\b|ancient india|\bBCE?\b|\bin (1[2-9]\d\d)\b/i,
  },
  {
    topic: "Geography (India & World)",
    confidence: "MEDIUM",
    name: "gk/geo",
    test: /\b(rivers?|tributar\w+|plateaus?|mountains?|hills?|peaks?|deserts?|monsoons?|latitudes?|longitudes?|straits?|gulfs?|oceans?|lakes?|glaciers?|soils?|rainfall|climate|biosphere reserves?|national parks?|wildlife sanctuar\w+|erosion|crust|mantle|basins?|deltas?|coasts?|islands?|jet streams?|cyclones?|wetlands?|winds?|zoos?|pollution)\b|\b(coal|lignite|bauxite|minerals?|iron ore)\b|western ghats|eastern ghats|ring of fire|population density|cultivated area|\bproducers? of\b|green revolution|\bports?\b|\b(mountain pass|pass in)\b|\bpopulation\b|\bcensus\b|\bmigrat\w+\b|wearing away|weathering|project tiger|\b(textile|cement|sugar|jute|steel) (industry|mill)|\bindustry\b.{0,40}\b(established|impetus|india)/i,
  },
  {
    topic: "Current Affairs",
    confidence: "MEDIUM",
    name: "gk/current",
    test: /\bin (january|february|march|april|may|june|july|august|september|october|november|december),? 20(1[89]|2\d)\b|\bas of \w+ 20\d\d\b|\b20(1[89]|2\d)\b.{0,50}\b(appointed|launched|approved|inaugurat\w+|announced|elected|introduced|passed|declared|won|ranks?)\b|\bchief ministers?\b|\bschemes?\b|\byojana\b|\bcampaigns?\b|\b(digital india|swachh bharat|ayushman|ujala|jan dhan|make in india)\b|time magazine|\bpanel set up\b|has been announced/i,
  },
  {
    topic: "Static GK (Books, Awards, Days)",
    confidence: "MEDIUM",
    name: "gk/static",
    test: /author(ed)? (of )?the book|\bwritten by\b|who has written|\bawards?\b|\bprizes?\b|observed (on|every)|\bdays? (is|are) celebrated\b|celebrated as\b|\bworld .{0,20}day\b|international .{0,20}day\b|\bcapital of\b|\bcurrency of\b|headquarters|\bfirst (ever )?(indian|female|woman|male)\b|\bnational emblem\b|\bair ?(line|way)s?\b/i,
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
