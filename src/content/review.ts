import { contentWords } from '../bot/search.js';
import type { ContentFile } from './schema.js';

/**
 * Keywords whose words never appear in their own answer, question or title. Often fine (another
 * word for the same thing: "headmaster" for principal), but sometimes a keyword promises
 * something the answer doesn't say: "clubs" on the sport answer sent "Do you have clubs?" to an
 * answer that says nothing about clubs. Shown by `npm run content:check` for a human to review.
 */
export function looseKeywords(content: ContentFile): Array<{ slug: string; keywords: string[] }> {
  const out: Array<{ slug: string; keywords: string[] }> = [];
  for (const c of content.categories) {
    for (const f of c.faqs) {
      const said = new Set(contentWords(`${f.title} ${f.question} ${f.answer}`));
      const loose = f.keywords.filter((k) => {
        const words = contentWords(k);
        return words.length > 0 && words.every((w) => !said.has(w));
      });
      if (loose.length) out.push({ slug: f.slug, keywords: loose });
    }
  }
  return out;
}

export function formatLooseKeywords(list: ReturnType<typeof looseKeywords>): string {
  if (list.length === 0) return '';
  return [
    '',
    'Keywords not mentioned in their own answer. Check each one: is it just another word for the',
    'same thing (fine), or does it promise something the answer does not say (remove it)?',
    ...list.map((l) => `  ${l.slug}: ${l.keywords.join(', ')}`),
  ].join('\n');
}
