import type { BotContext, Faq } from './content.js';

/**
 * Keyword search over FAQs. Pure, deterministic and explainable — no AI.
 *
 * Both the question and the FAQ text go through the same steps:
 *   normalize → ALIASES (number words, known misspellings, spelling variants)
 *   → drop STOPWORDS → stem (plurals, -ing) → SYNONYMS (e.g. cost / price / tuition → fee)
 *
 * Scoring per FAQ:
 *   +4  each keyword PHRASE (2+ words) found in the question (or all its content words, any order)
 *   per distinct question word, its single best match:
 *     +3 keyword word · +2 FAQ title word · +1 question or topic-title word
 *     typo match (words ≥ 5 letters, edit distance 1) counts half
 *
 * Confidence levels (designed to avoid confidently wrong answers):
 *   HIGH     → answer  – top ≥ 3 (at least one real keyword hit) and > 1.5 × runner-up
 *                        (generalises Phase 2's "≥ 4 and ≥ 1.5×, or ≥ 3 and the only candidate")
 *                        and it accounts for MORE than half of the question's content words
 *   MODERATE → clarify – top ≥ 3 but another answer is too close (or coverage is too low): offer every
 *                        answer that is "too close to call" (≥ top ÷ 1.5), max 5, in content order —
 *                        kept to the best match's topic when that topic has 2+ of them
 *   LOW      → none    – anything weaker, or the best match covers half or less of the question's
 *                        content words ("how much is a loaf of bread" must not offer school fees):
 *                        the bot says honestly that it doesn't have that information
 *
 * Context (explainable, and only ever re-ranks FAQs that already match the question):
 *   topicId           – short follow-up ("and for primary?"): FAQs in the previous answer's topic get +3,
 *                       but context may only pick one of the answers the question alone would offer
 *   pickFromOptions() – a clarification is waiting: "2", "Form 1" or "primary" picks one offered answer
 */

export type SearchResult =
  | { outcome: 'answer'; faq: Faq; score: number }
  | { outcome: 'clarify'; faqs: Faq[]; score: number }
  | { outcome: 'none' };

const STOPWORDS = new Set(
  (
    'a an the is are was were be been am to of in on at for and or but my our your his her their i we you me us he she they ' +
    'do does did can could would should will shall may might must what when where which who whom how why there this that ' +
    'these those it its please hi hello hey about with from by any have has had get got tell know want need like ' +
    'school eduvest some much many more if so as just also here thanks thank ok okay too kindly pls plz again then ' +
    'provide provides offer offers give gives available ' +
    // family words say who is asking, not what about ("fees for my daughter")
    'child childs children son sons daughter daughters kid kids ' +
    // everyday filler that says nothing about the topic ("do they PARTICIPATE in sports", "fees ALL in all")
    'all participate participates participating really actually generally usually'
  ).split(' '),
);
// "much" is a stopword as a single word but still matters inside the phrase "how much".

/** A direct answer needs at least one real keyword hit (keyword word = 3)… */
export const ANSWER_MIN_SCORE = 3;
/** …and must be MORE than this many times the runner-up (an exact 1.5× tie asks instead). */
export const ANSWER_RATIO = 1.5;
/**
 * The best match must account for MORE than half of the question's content words — for a direct
 * answer AND for a clarification — so one matching keyword can't answer (or suggest answers to) a
 * different question ("pass rate for O level" ≠ "classes we offer").
 */
export const MIN_ANSWER_COVERAGE = 0.5; // must be MORE than this
/** Weakest score that still counts as related at all. */
export const CANDIDATE_MIN_SCORE = 1.5;
/** A clarification option needs at least one real keyword match. */
export const CLARIFY_MIN_SCORE = 3;
export const MAX_CLARIFY_OPTIONS = 5;
/** Follow-up bonus for answers in the previous answer's topic. */
export const TOPIC_BONUS = 3;
/** A follow-up counts as "short" when it has at most this many content words. */
export const FOLLOW_UP_MAX_WORDS = 2;
/** Minimum score for words to pick one of the offered answers of a waiting clarification. */
export const PICK_MIN_SCORE = 2;
const TYPO_MIN_LENGTH = 5;

/**
 * Word replacements applied to question AND FAQ text alike, before anything else.
 * Small and explicit on purpose: every entry is a deliberate, tested decision.
 */
export const ALIASES: Readonly<Record<string, string>> = {
  // number words → digits ("form one" = "form 1")
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7',
  // known misspellings of short words (automatic typo matching only covers words of 5+ letters)
  feez: 'fees', fess: 'fees', fes: 'fees', fies: 'fees', fee: 'fees',
  unifrom: 'uniform', uniforn: 'uniform', unifom: 'uniform',
  adress: 'address', addres: 'address', trasport: 'transport', tranport: 'transport',
  // campus: common misspellings and other words for it (no FAQ is about geometry compasses)
  compass: 'campus', compasses: 'campuses', campas: 'campuses', campass: 'campuses', campuss: 'campuses',
  campusses: 'campuses', campuces: 'campuses', branch: 'campus', branches: 'campuses',
  // texting shorthand (common on WhatsApp)
  hw: 'how', hv: 'have', hav: 'have', wat: 'what', wht: 'what', wot: 'what', wt: 'what', wts: 'what', whts: 'what',
  whats: 'what', watz: 'what', wats: 'what', whr: 'where', whre: 'where',
  wer: 'where', wen: 'when', wn: 'when', whn: 'when', wch: 'which', wich: 'which', whch: 'which', hu: 'who',
  u: 'you', ur: 'your', r: 'are', n: 'and', nd: 'and', dz: 'does', doz: 'does', cn: 'can', ther: 'there',
  thr: 'there', abt: 'about', pls: 'please', plz: 'please', mch: 'much', mutch: 'much', frm: 'form', fom: 'form',
  chld: 'child', yr: 'year', skul: 'school', skool: 'school', skl: 'school', schl: 'school', scul: 'school',
  shool: 'school', scool: 'school', skuls: 'schools',
  // spelling variants
  enroll: 'enrol', enrollment: 'enrolment', enrolments: 'enrolment',
};

/** Content-word synonyms (after stemming), applied to question AND FAQ text alike. */
export const SYNONYMS: Readonly<Record<string, string>> = {
  cost: 'fee', price: 'fee', pric: 'fee', charge: 'fee', tuition: 'fee', amount: 'fee',
  bus: 'transport', van: 'transport', kombi: 'transport', lift: 'transport',
  located: 'location', address: 'location', direction: 'location',
  start: 'open', begin: 'open', commence: 'open',
};

/** "how much …" asks about cost, so it also counts as the word "fee" (question and FAQ alike). */
const COST_PHRASE = / how much /;

export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/[’']/g, '') // parents' → parents
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Different names for the SAME thing, confirmed by the school (2026-12-18). Applied to question
 * and content alike, so any name finds every answer that uses another one.
 */
export const NAME_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/ (campus 1|main campus|senior campus) /g, ' senior campus '],
  [/ (campus 2|junior campus|zjc campus) /g, ' zjc campus '],
  [/ (campus 3|primary campus) /g, ' primary campus '],
];

/** normalizeText + ALIASES + NAME_ALIASES. Used for phrase matching on both sides. */
export function searchText(text: string): string {
  let t = ` ${normalizeText(text)
    .split(' ')
    .map((w) => ALIASES[w] ?? w)
    .join(' ')} `;
  for (const [pattern, name] of NAME_ALIASES) t = t.replace(pattern, name).replace(pattern, name);
  return t.trim();
}

export function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && /(ses|xes|ches|shes)$/.test(word)) return word.slice(0, -2);
  // Not after -ss, -us or -is: "campus", "status", "basis" are singular ("campuses" → "campus").
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Content words of a text: normalized, aliased, stopwords removed, stemmed, synonyms applied. */
export function contentWords(text: string): string[] {
  const t = searchText(text);
  const words = t
    .split(' ')
    .filter((w) => w && !STOPWORDS.has(w))
    .map(stem)
    .map((w) => SYNONYMS[w] ?? w);
  if (COST_PHRASE.test(` ${t} `) && !words.includes('fee')) words.push('fee');
  return words;
}

/** Optimal string alignment distance capped at 2 (we only care about ≤ 1). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

interface FaqIndex {
  faq: Faq;
  phrases: Array<{ text: string; words: string[] }>;
  keywordWords: Set<string>;
  titleWords: Set<string>;
  otherWords: Set<string>; // question + topic title
  /** Every word of every keyword, phrases included — used to pick among offered answers. */
  allKeywordWords: Set<string>;
  questionWords: Set<string>;
}

const indexCache = new WeakMap<Faq[], FaqIndex[]>();

function buildIndex(ctx: BotContext): FaqIndex[] {
  const cached = indexCache.get(ctx.faqs);
  if (cached) return cached;
  const catTitle = new Map(ctx.categories.map((c) => [c.id, c.title]));
  const index = ctx.faqs.map((faq) => {
    const phrases: FaqIndex['phrases'] = [];
    const keywordWords = new Set<string>();
    for (const k of faq.keywords) {
      const norm = searchText(k);
      const words = contentWords(k);
      // Count each phrase once ("campus 1" and "main campus" are now the same phrase).
      if (norm.includes(' ')) {
        if (!phrases.some((p) => p.text === norm)) phrases.push({ text: norm, words });
      }
      else words.forEach((w) => keywordWords.add(w));
    }
    return {
      faq,
      phrases,
      keywordWords,
      titleWords: new Set(contentWords(faq.title)),
      otherWords: new Set([...contentWords(faq.question), ...contentWords(catTitle.get(faq.categoryId) ?? '')]),
      allKeywordWords: new Set([...keywordWords, ...phrases.flatMap((p) => p.words)]),
      questionWords: new Set(contentWords(faq.question)),
    };
  });
  indexCache.set(ctx.faqs, index);
  return index;
}

function wordScore(word: string, set: Set<string>, weight: number): number {
  if (set.has(word)) return weight;
  if (word.length >= TYPO_MIN_LENGTH) {
    for (const w of set) if (w.length >= TYPO_MIN_LENGTH && editDistance(word, w) <= 1) return weight / 2;
  }
  return 0;
}

/** Score, plus how many distinct question words this FAQ accounts for (for the coverage rule). */
function scoreDetail(entry: FaqIndex, query: string, queryWords: string[]): { score: number; matched: number } {
  let score = 0;
  const padded = ` ${query} `;
  const qset = new Set(queryWords);
  const matched = new Set<string>();
  for (const p of entry.phrases) {
    const exact = padded.includes(` ${p.text} `);
    // Phrases with 2+ content words also match when all those words appear in any order.
    const unordered = p.words.length >= 2 && p.words.every((w) => qset.has(w));
    if (exact || unordered) {
      score += 4;
      p.words.forEach((w) => qset.has(w) && matched.add(w));
    }
  }
  for (const word of qset) {
    const best = Math.max(
      wordScore(word, entry.keywordWords, 3),
      wordScore(word, entry.titleWords, 2),
      wordScore(word, entry.otherWords, 1),
    );
    score += best;
    if (best > 0) matched.add(word);
  }
  return { score, matched: matched.size };
}

export function scoreFaq(entry: FaqIndex, query: string, queryWords: string[]): number {
  return scoreDetail(entry, query, queryWords).score;
}

export interface Scored {
  faq: Faq;
  score: number;
  /** Share of the question's content words this FAQ accounts for (0–1). */
  coverage?: number;
}

export interface SearchOptions {
  /** Topic of the previous answer. Used only for short follow-ups that aren't conclusive alone. */
  topicId?: number;
}

/** Bonus for an answer whose question is the same KIND as the parent's (who/where/when/…). */
export const INTENT_BONUS = 3;

type Intent = 'who' | 'where' | 'when' | 'cost' | 'count';

/**
 * What kind of thing a question asks for, from its question words: a person ("who"), a place
 * ("where"), a time ("when", "what time"), a price ("how much") or a number ("how many").
 * "Who is the principal of campus 1?" asks for a person, so the principal's answer fits better
 * than the campus's address, even though both match some words.
 */
export function questionIntent(text: string): Intent | null {
  const t = ` ${searchText(text)} `;
  if (/ who(se|m)? /.test(t)) return 'who';
  if (/ how much | what does .* cost | price /.test(t)) return 'cost';
  if (/ how many /.test(t)) return 'count';
  if (/ when | what time | what date | which day /.test(t)) return 'when';
  if (/ where /.test(t)) return 'where';
  return null;
}

const vocabCache = new WeakMap<Faq[], Set<string>>();

/** Every word the school's content uses (keywords, titles, questions, topic titles). */
function vocabulary(ctx: BotContext): Set<string> {
  const cached = vocabCache.get(ctx.faqs);
  if (cached) return cached;
  const vocab = new Set<string>();
  const add = (t: string) => searchText(t).split(' ').forEach((w) => w && vocab.add(w));
  for (const f of ctx.faqs) [f.title, f.question, ...f.keywords].forEach(add);
  ctx.categories.forEach((c) => add(c.title));
  vocabCache.set(ctx.faqs, vocab);
  return vocab;
}

/**
 * Corrects misspelled words to the closest word the school's content uses, so a typo counts
 * like the real word ("primery" → "primary", "tution fees" → "tuition fees"). Conservative:
 *  - only words of 4+ letters that the content doesn't use, never stopwords or numbers
 *  - 1 letter wrong (2 for words of 8+ letters); words of 4–5 letters must keep the first letter
 *  - when two different content words are equally close, nothing is changed
 */
export function correctSpelling(text: string, ctx: BotContext): string {
  const vocab = vocabulary(ctx);
  return text
    .split(' ')
    .map((w) => {
      if (w.length < 4 || vocab.has(w) || STOPWORDS.has(w) || /\d/.test(w)) return w;
      const limit = w.length >= 8 ? 2 : 1;
      let best = '';
      let bestDistance = Infinity;
      let tie = false;
      for (const v of vocab) {
        if (v.length < 4 || Math.abs(v.length - w.length) > limit) continue;
        if (w.length <= 5 && v[0] !== w[0]) continue;
        const d = editDistance(w, v);
        if (d > limit || d > bestDistance) continue;
        if (d === bestDistance && stem(v) !== stem(best)) tie = true;
        else if (d < bestDistance) {
          best = v;
          bestDistance = d;
          tie = false;
        }
      }
      return best && !tie ? best : w;
    })
    .join(' ');
}

/** Every FAQ that relates to the query at all (score ≥ CANDIDATE_MIN_SCORE), best first. */
export function scoreAll(rawQuery: string, ctx: BotContext, topicBonusFor?: number, useIntent = false): Scored[] {
  const query = correctSpelling(searchText(rawQuery), ctx);
  const text = searchText(query);
  if (!text) return [];
  const words = contentWords(query);
  const distinct = new Set(words).size;
  const intent = useIntent ? questionIntent(query) : null;
  return buildIndex(ctx)
    .map((e) => {
      const d = scoreDetail(e, text, words);
      let score = d.score;
      if (topicBonusFor !== undefined && score > 0 && e.faq.categoryId === topicBonusFor) score += TOPIC_BONUS;
      // Only a tie-breaker between answers the words already matched: never creates a match.
      if (intent && score >= CANDIDATE_MIN_SCORE && questionIntent(e.faq.question) === intent) score += INTENT_BONUS;
      // A question made only of stopwords ("Where is the school?") can only match through an exact phrase.
      return { faq: e.faq, score, coverage: distinct ? d.matched / distinct : 1 };
    })
    .filter((s) => s.score >= CANDIDATE_MIN_SCORE)
    .sort((a, b) => b.score - a.score);
}

/**
 * decide(), with the question's kind (who/where/when/…) as a TIE-BREAKER only: when the words
 * alone leave a choice, the kind may pick one of those same options. It never adds an answer
 * the words didn't already offer, and never changes a clear answer or a "don't know".
 */
export function rank(query: string, ctx: BotContext, topicBonusFor?: number): SearchResult {
  const alone = decide(scoreAll(query, ctx, topicBonusFor), ctx);
  if (alone.outcome !== 'clarify') return alone;
  const withIntent = decide(scoreAll(query, ctx, topicBonusFor, true), ctx);
  return withIntent.outcome === 'answer' && alone.faqs.some((f) => f.id === withIntent.faq.id) ? withIntent : alone;
}

/** Applies the three confidence levels to a ranked list. */
export function decide(scored: Scored[], ctx: BotContext): SearchResult {
  const top = scored[0];
  if (!top) return { outcome: 'none' };
  const second = scored[1]?.score ?? 0;

  // Too weak, or the best match explains too little of the question → honest "don't have that".
  if (top.score < CLARIFY_MIN_SCORE || (top.coverage ?? 1) <= MIN_ANSWER_COVERAGE) return { outcome: 'none' };
  if (top.score >= ANSWER_MIN_SCORE && top.score > ANSWER_RATIO * second) {
    return { outcome: 'answer', faq: top.faq, score: top.score };
  }

  const order = new Map(ctx.faqs.map((f, i) => [f.id, i]));
  const close = scored.filter((s) => s.score >= top.score / ANSWER_RATIO).map((s) => s.faq);
  // Stay on the best match's topic when it offers a real choice ("school fees" → fee answers only,
  // not uniform prices); otherwise the question really spans topics, so offer them all.
  const sameTopic = close.filter((f) => f.categoryId === top.faq.categoryId);
  const faqs = (sameTopic.length >= 2 ? sameTopic : close)
    .slice(0, MAX_CLARIFY_OPTIONS)
    .sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { outcome: 'clarify', faqs, score: top.score };
}

export function searchFaqs(query: string, ctx: BotContext, opts: SearchOptions = {}): SearchResult {
  const alone = rank(query, ctx);
  if (alone.outcome === 'answer' || opts.topicId === undefined) return alone;
  const words = contentWords(query);
  if (words.length === 0 || words.length > FOLLOW_UP_MAX_WORDS) return alone;
  // Context only CHOOSES among the answers the question itself made plausible: after a uniform
  // answer, "how much are the fees?" must still ask which fees — never return uniform prices.
  if (alone.outcome !== 'clarify') return alone;
  const withContext = rank(query, ctx, opts.topicId);
  const allowed = withContext.outcome === 'answer' && alone.faqs.some((f) => f.id === withContext.faq.id);
  return allowed ? withContext : alone;
}

/** A message is treated as several questions only up to this many parts. */
export const MAX_QUESTIONS_PER_MESSAGE = 3;

/**
 * Splits a message into its separate questions: at "?", "!", ";", new lines, sentence ends and
 * joining words ("and", "also", "plus"). Fragments of one word that is only filler are dropped.
 */
export function splitQuestions(raw: string): string[] {
  return raw
    .split(/[?!;\n]+|\.\s+|\s+(?:and also|and|also|plus|&)\s+/i)
    .map((p) => p.trim())
    .filter((p) => contentWords(p).length > 0 || normalizeText(p).split(' ').filter(Boolean).length >= 2);
}

export interface SeveralQuestions {
  /** Confident answers, in the order asked (at most MAX_QUESTIONS_PER_MESSAGE). */
  answered: Faq[];
  /** Parts left without an answer: no match, or beyond the maximum. */
  leftOver: number;
  /** The text of the parts that had no match at all (for the unanswered-questions record). */
  unanswered: string[];
}

/**
 * "How much is Form 1? And where is the school?" → each part is searched ON ITS OWN. Returns the
 * confident answers in the order asked, and how many parts got none. Null for a single question.
 */
export function answerSeveral(raw: string, ctx: BotContext): SeveralQuestions | null {
  const parts = splitQuestions(raw);
  if (parts.length < 2 || parts.length > 2 * MAX_QUESTIONS_PER_MESSAGE) return null;
  const answered: Faq[] = [];
  const unanswered: string[] = [];
  let leftOver = 0;
  for (const part of parts) {
    const result = rank(part, ctx);
    if (result.outcome === 'none') {
      leftOver++;
      unanswered.push(part);
    }
    else if (result.outcome === 'answer' && !answered.some((f) => f.id === result.faq.id)) {
      if (answered.length < MAX_QUESTIONS_PER_MESSAGE) answered.push(result.faq);
      else leftOver++;
    }
  }
  return { answered, leftOver, unanswered };
}

/**
 * A clarification is waiting with these offered answers: does the reply pick one of them?
 * Accepts the option number ("2") or words that clearly favour one option ("Form 1", "primary").
 */
export function pickFromOptions(reply: string, ctx: BotContext, offered: number[]): Scored | null {
  const n = normalizeText(reply);
  if (/^[1-9]$/.test(n)) {
    const id = offered[Number(n) - 1];
    const faq = id === undefined ? undefined : ctx.faqs.find((f) => f.id === id);
    return faq ? { faq, score: Number.POSITIVE_INFINITY } : null;
  }
  // Only the offered answers compete, so any word that appears in one option's keywords
  // (phrases included) or title counts 2, a question word 1.
  const words = new Set(contentWords(reply));
  const ranked = buildIndex(ctx)
    .filter((e) => offered.includes(e.faq.id))
    .map((e) => {
      let score = 0;
      for (const w of words) {
        score += Math.max(wordScore(w, e.allKeywordWords, 2), wordScore(w, e.titleWords, 2), wordScore(w, e.questionWords, 1));
      }
      return { faq: e.faq, score };
    })
    .sort((a, b) => b.score - a.score);
  const top = ranked[0];
  if (!top || top.score < PICK_MIN_SCORE) return null;
  return top.score >= ANSWER_RATIO * (ranked[1]?.score ?? 0) ? top : null;
}

/** Words that make a message read as a new, complete question rather than a short reply. */
const QUESTION_WORDS = new Set('where when what how who which why do does is are can could will should'.split(' '));

export function looksLikeQuestion(text: string): boolean {
  return normalizeText(text).split(' ').some((w) => QUESTION_WORDS.has(w));
}
