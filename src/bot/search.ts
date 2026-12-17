import type { BotContext, Faq } from './content.js';

/**
 * Keyword search over FAQs. Pure and deterministic.
 *
 * Scoring per FAQ:
 *   +4  each keyword PHRASE (2+ words) found in the query
 *   per distinct query word, its single best match:
 *     +3 keyword word · +2 FAQ title word · +1 question or topic-title word
 *     typo match (words ≥ 5 letters, edit distance 1) counts half
 *
 * Decision (designed to avoid confidently wrong answers):
 *   answer  – top ≥ 4 and ≥ 1.5 × runner-up, OR it is the only candidate and has a full keyword hit (≥ 3)
 *   suggest – otherwise, up to 5 candidates scoring ≥ 1.5 ("Did you mean")
 *   none    – no candidates
 */

export type SearchResult =
  | { outcome: 'answer'; faq: Faq; score: number }
  | { outcome: 'suggest'; faqs: Faq[] }
  | { outcome: 'none' };

const STOPWORDS = new Set(
  (
    'a an the is are was were be been am to of in on at for and or but my our your his her their i we you me us he she they ' +
    'do does did can could would should will shall may might must what when where which who whom how why there this that ' +
    'these those it its please hi hello hey about with from by any have has had get got tell know want need like ' +
    'school eduvest some much many more if so as just also there here thanks thank ok okay'
  ).split(' '),
);
// "much" is a stopword as a single word but still matters inside the phrase "how much".

export const ANSWER_MIN_SCORE = 4;
export const ANSWER_RATIO = 1.5;
export const SINGLE_CANDIDATE_MIN = 3;
export const SUGGEST_MIN_SCORE = 1.5;
export const MAX_SUGGESTIONS = 5;
const TYPO_MIN_LENGTH = 5;

export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/[’']/g, '') // parents' → parents
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stem(word: string): string {
  if (word.length > 4 && /(ses|xes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Content words of a text: normalized, stopwords removed, simple plurals singularized. */
export function contentWords(text: string): string[] {
  return normalizeText(text)
    .split(' ')
    .filter((w) => w && !STOPWORDS.has(w))
    .map(stem);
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
      const norm = normalizeText(k);
      const words = contentWords(k);
      if (norm.includes(' ')) phrases.push({ text: norm, words });
      else words.forEach((w) => keywordWords.add(w));
    }
    return {
      faq,
      phrases,
      keywordWords,
      titleWords: new Set(contentWords(faq.title)),
      otherWords: new Set([...contentWords(faq.question), ...contentWords(catTitle.get(faq.categoryId) ?? '')]),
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

export function scoreFaq(entry: FaqIndex, normalizedQuery: string, queryWords: string[]): number {
  let score = 0;
  const padded = ` ${normalizedQuery} `;
  const qset = new Set(queryWords);
  for (const p of entry.phrases) {
    const exact = padded.includes(` ${p.text} `);
    // Phrases with 2+ content words also match when all those words appear in any order.
    const unordered = p.words.length >= 2 && p.words.every((w) => qset.has(w));
    if (exact || unordered) score += 4;
  }
  for (const word of qset) {
    score += Math.max(
      wordScore(word, entry.keywordWords, 3),
      wordScore(word, entry.titleWords, 2),
      wordScore(word, entry.otherWords, 1),
    );
  }
  return score;
}

export function searchFaqs(query: string, ctx: BotContext): SearchResult {
  const normalized = normalizeText(query);
  if (!normalized) return { outcome: 'none' };
  const words = contentWords(query);
  const scored = buildIndex(ctx)
    .map((e) => ({ faq: e.faq, score: scoreFaq(e, normalized, words) }))
    .filter((s) => s.score >= SUGGEST_MIN_SCORE)
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top) return { outcome: 'none' };
  const second = scored[1]?.score ?? 0;

  const clearWinner = top.score >= ANSWER_MIN_SCORE && top.score >= ANSWER_RATIO * second;
  const onlyCandidate = scored.length === 1 && top.score >= SINGLE_CANDIDATE_MIN;
  if (clearWinner || onlyCandidate) return { outcome: 'answer', faq: top.faq, score: top.score };

  return { outcome: 'suggest', faqs: scored.slice(0, MAX_SUGGESTIONS).map((s) => s.faq) };
}
