import type { BotContext, Faq } from './content.js';
import { contentWords } from './search.js';

/**
 * Price lists inside answers, read from the answer text itself. Pure and deterministic, no AI.
 * Lets the bot answer about ONE item or ONE group ("how much is a blazer", "boys items only",
 * "transport to Budiriro") instead of repeating the whole answer, including as a follow-up to the
 * previous answer.
 *
 * Two list formats are recognised (both already used in school-content.json):
 *   bullet lines   "• 4: Budiriro 1, 2, 3 — $50"           group = the heading line above ("…:")
 *   inline lists   "Boys' items: Blazer $35, Shirt x2 $24, …" (3+ comma-separated priced parts)
 * Only priced items count, and an answer needs 3+ of them to be treated as a list.
 * Nothing is invented: the reply is made only of lines copied from the answer.
 */

export interface ListItem {
  group: string; // "Boys' items", "Transport route price list (routes 1-8)", or ''
  text: string; // "Blazer $35", "4: Budiriro 1, 2, 3 — $50"
  words: Set<string>; // content words of the item's label (price and numbers removed)
  number?: string; // "4" for "4: Budiriro …" (a numbered list such as transport routes)
}

const PRICE = /\$\s?\d/;
const BULLET = /^\s*[•·\-*]\s*(.+)$/;
const INLINE = /^\s*([^:•$]{2,48}):\s*(.+)$/;

/** Words that ask HOW MUCH / for a LIST, not WHICH item: ignored when matching items. */
const ASKING = new Set(
  contentWords('item items list lists only all price prices cost costs much each full whole every complete show send just one what about and also please the').concat(['fee']),
);
/** Words asking for the whole list. */
const ALL_WORDS = new Set(['all', 'every', 'full', 'whole', 'complete', 'entire']);

const labelWords = (text: string) =>
  new Set(contentWords(text.replace(/\$\s?[\d.,/ $]+/g, ' ').replace(/\bx\d+\b/gi, ' ')).filter((w) => !/^\d+$/.test(w)));
const leadingNumber = (text: string) => /^(\d{1,3})\s*:/.exec(text)?.[1];

/** The priced items of an answer, in order. Fewer than 3 → not a list (empty). */
export function listItems(answer: string): ListItem[] {
  const items: ListItem[] = [];
  let heading = '';
  for (const line of answer.split('\n')) {
    const bullet = BULLET.exec(line);
    if (bullet) {
      const text = bullet[1]!.trim();
      const number = leadingNumber(text);
      if (PRICE.test(text)) items.push({ group: heading, text, words: labelWords(text.replace(/^\d+\s*:/, ' ')), ...(number ? { number } : {}) });
      continue;
    }
    const inline = INLINE.exec(line);
    if (inline) {
      const parts = inline[2]!.split(/,\s+(?=[A-Za-z])/).map((p) => p.replace(/\.\s*$/, '').trim());
      if (parts.length >= 3 && parts.every((p) => PRICE.test(p))) {
        const group = inline[1]!.trim();
        for (const p of parts) items.push({ group, text: p, words: labelWords(p) });
        continue;
      }
    }
    if (/:\s*$/.test(line.trim()) && !PRICE.test(line)) heading = line.trim().replace(/:\s*$/, '');
  }
  return items.length >= 3 ? items : [];
}

/** True when the question asks for the whole list ("all routes", "full price list"). */
export function asksForAll(question: string): boolean {
  return contentWords(question).some((w) => ALL_WORDS.has(w)) || /\b(all|every|full|whole|complete|entire)\b/i.test(question);
}

export interface Narrowed {
  faq: Faq;
  items: ListItem[];
  /** 'item': matched item names; 'group': matched only a group ("boys"). */
  by: 'item' | 'group';
}

/**
 * The part of an FAQ's list the question is about, or null (no list, nothing specific asked, the
 * whole list asked for, or every item matched anyway).
 */
export function narrowList(question: string, faq: Faq): Narrowed | null {
  if (asksForAll(question)) return null;
  const items = listItems(faq.answer);
  if (!items.length) return null;
  // Numbers in a title ("Routes 9-15") are ranges, not the topic: "route 15" still asks for 15.
  const topicWords = new Set(contentWords(`${faq.title} ${faq.question}`).filter((w) => !/^\d+$/.test(w)));
  const asked = contentWords(question).filter((w) => !ASKING.has(w) && !topicWords.has(w));
  if (!asked.length) return null;

  const groups = [...new Set(items.map((i) => i.group).filter(Boolean))];
  // Group names are words ("Boys' items"); numbers in a heading ("routes 9-15") are ranges.
  const groupWords = (g: string) => contentWords(g).filter((w) => !/^\d+$/.test(w) && !ASKING.has(w));
  const groupHits = groups.filter((g) => groupWords(g).some((w) => asked.includes(w)));
  const groupWordSet = new Set(groupHits.flatMap(groupWords));
  const itemWords = asked.filter((w) => !groupWordSet.has(w));
  const matches = (i: ListItem, w: string) => i.words.has(w) || (/^\d+$/.test(w) && i.number === w);
  let chosen = itemWords.length ? items.filter((i) => itemWords.some((w) => matches(i, w))) : [];
  let by: Narrowed['by'] = 'item';
  if (chosen.length && groupHits.length) chosen = chosen.filter((i) => groupHits.includes(i.group));
  if (!chosen.length && groupHits.length && !itemWords.some((w) => items.some((i) => matches(i, w)))) {
    chosen = items.filter((i) => groupHits.includes(i.group));
    by = 'group';
  }
  if (!chosen.length || chosen.length === items.length) return null;
  // Every specific word must be accounted for (an item, a group, or the answer's own keywords), so a
  // different question that shares one word ("primary school hiring teachers") isn't answered.
  const keywordWords = new Set(contentWords(faq.keywords.join(' ')));
  const explained = (w: string) => groupWordSet.has(w) || keywordWords.has(w) || items.some((i) => matches(i, w));
  if (!asked.every(explained)) return null;
  return { faq, items: chosen, by };
}

/**
 * A specific item asked about with no other match ("price of a tie"): looks in every list. Only
 * answers when exactly one FAQ's list has it, so it never guesses between two lists.
 */
export function findInAnyList(question: string, content: BotContext): Narrowed | null {
  // Only for price questions ("how much is a tie"); "do you sell books?" must not get the report book.
  if (!contentWords(question).includes('fee')) return null;
  const hits = content.faqs
    .map((f) => narrowList(question, f))
    .filter((n): n is Narrowed => n !== null && n.by === 'item');
  return hits.length === 1 ? hits[0]! : null;
}

/** "Boys' items:\n• Blazer $35" — lines copied from the answer, grouped as they were. */
export function renderNarrowed(n: Narrowed): string {
  const lines: string[] = [`*${n.faq.title}*`];
  let group: string | null = null;
  for (const item of n.items) {
    if (item.group !== group) {
      group = item.group;
      if (group) lines.push('', `${group}:`);
    }
    lines.push(`• ${item.text}`);
  }
  lines.push('', 'Ask for the *full list* to see everything.');
  return lines.join('\n');
}

/**
 * "all routes and prices": every FAQ with a list whose title or keywords cover what was asked
 * (ignoring "all", "price", "list"…), in content order. Empty when not exactly a list request.
 */
export function allListFaqs(question: string, content: BotContext): Faq[] {
  if (!asksForAll(question)) return [];
  const asked = contentWords(question).filter((w) => !ASKING.has(w) && !ALL_WORDS.has(w));
  if (!asked.length) return [];
  return content.faqs.filter((f) => {
    if (!listItems(f.answer).length) return false;
    const words = new Set(contentWords(`${f.title} ${f.question} ${f.keywords.join(' ')}`));
    return asked.every((w) => words.has(w));
  });
}
