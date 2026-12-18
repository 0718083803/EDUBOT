import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadBotContext } from '../bot/content.js';
import { contentWords, searchFaqs } from '../bot/search.js';
import type { DB } from '../db/index.js';
import { applyContent, parseContent } from './load.js';
import { rewordAnswer, tidy } from './reword.js';

/**
 * The school's approval step for tester suggestions ("teach: ..."): `npm run suggestions`.
 * Approving copies the suggestion into the content file as a normal FAQ (full validation),
 * publishes it to the bot's database (live straight away) and deletes the suggestion.
 * Rejecting deletes it. Nothing a tester sends reaches parents without this step.
 */

export interface Suggestion {
  id: number;
  question: string;
  answer: string;
  tester: string;
  created_at: string;
}

export function listSuggestions(db: DB): Suggestion[] {
  return db.prepare('SELECT id, question, answer, tester, created_at FROM teaching_suggestions ORDER BY id').all() as Suggestion[];
}

function getSuggestion(db: DB, id: number): Suggestion {
  const row = db.prepare('SELECT id, question, answer, tester, created_at FROM teaching_suggestions WHERE id = ?').get(id);
  if (!row) throw new Error(`There is no suggestion number ${id}.`);
  return row as Suggestion;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Shortens text to `max` characters at a word boundary. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : text.slice(0, max)).trim();
}

/** Suggested FAQ fields for a suggestion; the school can change any of them. */
export function draftFaq(s: Suggestion) {
  const question = s.question.replace(/\s+/g, ' ').trim().replace(/[?.!\s]*$/, '');
  const words = [...new Set(contentWords(question))].filter((w) => w.length >= 2);
  const fullQuestion = shorten(capitalise(question), 119) + '?';
  return {
    title: shorten(capitalise(question), 24),
    question: fullQuestion,
    /** The tester's answer in EDUBOT's own words (same meaning); see reword.ts. */
    answer: rewordAnswer(fullQuestion, s.answer),
    keywords: words.slice(0, 8),
  };
}

/** The answer the bot ALREADY gives to this question, if any (avoids duplicate answers). */
export function existingAnswer(db: DB, question: string): { slug: string; title: string; answer: string } | null {
  const ctx = loadBotContext(db, { schoolName: 'EDUBOT', retentionDays: 90 });
  const result = searchFaqs(question, ctx);
  return result.outcome === 'answer' ? { slug: result.faq.slug, title: result.faq.title, answer: result.faq.answer } : null;
}

/**
 * Adds the suggestion to an EXISTING answer as a new paragraph (e.g. the school hours added to
 * "Term dates & hours"), instead of creating a second answer to the same question.
 */
export function addToExistingAnswer(
  db: DB,
  id: number,
  opts: { contentFile: string; faqSlug: string; text?: string; now?: Date },
): void {
  const s = getSuggestion(db, id);
  const raw = JSON.parse(readFileSync(opts.contentFile, 'utf8')) as {
    categories: Array<{ faqs: Array<{ slug: string; answer: string }> }>;
  };
  const faq = raw.categories.flatMap((c) => c.faqs).find((f) => f.slug === opts.faqSlug);
  if (!faq) throw new Error(`There is no answer "${opts.faqSlug}".`);
  const addition = tidy(opts.text?.trim() || rewordAnswer(s.question, s.answer));
  faq.answer = `${faq.answer}\n\n${addition}`;
  if (faq.answer.length > 880) {
    throw new Error(`The answer would be ${faq.answer.length} characters (WhatsApp limit 880). Shorten it, or approve it as a new answer.`);
  }
  const content = parseContent(raw);
  const tmp = `${opts.contentFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n');
  renameSync(tmp, opts.contentFile);
  db.transaction(() => {
    applyContent(db, content, opts.now);
    db.prepare('DELETE FROM teaching_suggestions WHERE id = ?').run(id);
  })();
}

export interface ApproveOptions {
  contentFile: string;
  /** Slug of the topic the answer goes under, e.g. "school-life". */
  topic: string;
  title?: string;
  question?: string;
  answer?: string;
  keywords?: string[];
  now?: Date;
}

/** Adds the suggestion to the content file + database. Throws (changing nothing) if invalid. */
export function approveSuggestion(db: DB, id: number, opts: ApproveOptions): { slug: string } {
  const s = getSuggestion(db, id);
  const draft = draftFaq(s);
  const raw = JSON.parse(readFileSync(opts.contentFile, 'utf8')) as {
    categories: Array<{ slug: string; faqs: Array<{ slug: string }> }>;
  };
  const topic = raw.categories.find((c) => c.slug === opts.topic);
  if (!topic) throw new Error(`There is no topic "${opts.topic}". Topics: ${raw.categories.map((c) => c.slug).join(', ')}`);

  const existing = new Set(raw.categories.flatMap((c) => c.faqs.map((f) => f.slug)));
  const base = `taught-${draft.keywords.slice(0, 3).join('-').replace(/[^a-z0-9-]/g, '') || 'answer'}`.slice(0, 60);
  let slug = base;
  for (let n = 2; existing.has(slug); n++) slug = `${base}-${n}`;

  const question = opts.question?.trim() || draft.question;
  topic.faqs.push({
    slug,
    title: capitalise(opts.title?.trim() || draft.title),
    question,
    // Whatever the wording (bot's, tester's or the school's own), it gets the safe tidy-up.
    answer: tidy(opts.answer?.trim() || (opts.question ? rewordAnswer(question, s.answer) : draft.answer)),
    keywords: opts.keywords ?? draft.keywords,
  } as { slug: string });

  const content = parseContent(raw); // full validation: throws before anything is written
  const tmp = `${opts.contentFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n');
  renameSync(tmp, opts.contentFile);
  db.transaction(() => {
    applyContent(db, content, opts.now);
    db.prepare('DELETE FROM teaching_suggestions WHERE id = ?').run(id);
  })();
  return { slug };
}

export function rejectSuggestion(db: DB, id: number): void {
  getSuggestion(db, id);
  db.prepare('DELETE FROM teaching_suggestions WHERE id = ?').run(id);
}

export function formatSuggestion(s: Suggestion): string {
  return [
    `#${s.id}  from ${s.tester}, ${s.created_at.slice(0, 16).replace('T', ' ')}`,
    `  Question: ${s.question}`,
    `  Answer:   ${s.answer.replace(/\n/g, '\n            ')}`,
  ].join('\n');
}

// CLI: npm run suggestions            → go through pending suggestions one by one
//      npm run suggestions -- list    → only list them
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('../db/index.js');
  const { runMigrations } = await import('../db/migrate.js');
  const readline = await import('node:readline/promises');
  const config = loadConfig();
  const db = openDatabase(config.DATABASE_PATH);
  runMigrations(db);
  const pending = listSuggestions(db);
  try {
    if (pending.length === 0) {
      console.log('No suggestions waiting for approval.');
    } else if (process.argv[2] === 'list') {
      console.log(`${pending.length} suggestion(s) waiting for approval:\n`);
      for (const s of pending) console.log(formatSuggestion(s) + '\n');
    } else {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const topics = (JSON.parse(readFileSync(config.CONTENT_FILE, 'utf8')) as { categories: Array<{ slug: string; title: string }> })
        .categories;
      console.log(`${pending.length} suggestion(s) waiting. Only approve information the school has confirmed.\n`);
      for (const s of pending) {
        console.log(formatSuggestion(s));
        // An empty reply (e.g. a stray Enter) asks again; skipping needs an explicit "s".
        let choice = '';
        while (!['a', 'r', 's', 'q'].includes(choice)) {
          choice = (await rl.question('\n  [a] approve   [r] reject   [s] skip   [q] quit: ')).trim().toLowerCase();
        }
        if (choice === 'q') break;
        if (choice === 'r') {
          rejectSuggestion(db, s.id);
          console.log('  Rejected and deleted.\n');
          continue;
        }
        if (choice !== 'a') {
          console.log('  Skipped.\n');
          continue;
        }
        const already = existingAnswer(db, s.question);
        if (already) {
          console.log(`\n  The bot already answers this question with "${already.title}":`);
          console.log(`    ${already.answer.replace(/\n+/g, '\n    ')}`);
          console.log(`  Tester's words: ${s.answer}`);
          if (/not (yet )?(available|listed)/i.test(already.answer)) {
            console.log('  ⚠️ That answer says some information is "not yet available". If you add this, also remove');
            console.log(`     that sentence from "${already.slug}" in ${config.CONTENT_FILE} so the answer doesn't contradict itself.`);
          }
          const addition = rewordAnswer(s.question, s.answer);
          const how = (
            await rl.question(`  [e] add to that answer   [n] make a separate answer   [s] skip: `)
          ).trim().toLowerCase();
          if (how === 'e') {
            const typed = (await rl.question(`  Text to add [Enter = "${addition}", o = tester's words, or type your own]: `)).trim();
            const text = typed === '' ? addition : typed.toLowerCase() === 'o' ? s.answer : typed;
            try {
              addToExistingAnswer(db, s.id, { contentFile: config.CONTENT_FILE, faqSlug: already.slug, text });
              console.log(`  Added to "${already.title}". The bot uses it now.\n`);
            } catch (err) {
              console.log(`  Not added, nothing changed:\n  ${(err as Error).message}\n`);
            }
            continue;
          }
          if (how !== 'n') {
            console.log('  Skipped.\n');
            continue;
          }
        }
        const draft = draftFaq(s);
        topics.forEach((t, i) => console.log(`    ${i + 1}. ${t.title}`));
        const t = topics[Number(await rl.question('  Which topic does it go under? (number): ')) - 1];
        if (!t) {
          console.log('  No such topic, skipped.\n');
          continue;
        }
        const ask = async (label: string, value: string) => (await rl.question(`  ${label} [Enter = "${value}"]: `)).trim() || value;
        const title = await ask('Short title (max 24)', draft.title);
        const question = await ask('Question', draft.question);
        const reworded = rewordAnswer(question, s.answer);
        console.log(`  Tester's words: ${s.answer}`);
        console.log(`  Bot's words:    ${reworded}`);
        const typed = (await rl.question('  Answer [Enter = bot\'s words, o = tester\'s words, or type your own]: ')).trim();
        const answer = typed === '' ? reworded : typed.toLowerCase() === 'o' ? s.answer : typed;
        const keywords = (await ask('Keywords, comma-separated', draft.keywords.join(', ')))
          .split(',').map((k) => k.trim()).filter((k) => k.length >= 2);
        try {
          const { slug } = approveSuggestion(db, s.id, { contentFile: config.CONTENT_FILE, topic: t.slug, title, question, answer, keywords });
          console.log(`  Approved: added "${slug}" to ${config.CONTENT_FILE}. The bot uses it now.\n`);
        } catch (err) {
          console.log(`  Not approved, nothing changed:\n  ${(err as Error).message}\n`);
        }
      }
      rl.close();
    }
  } finally {
    db.close();
  }
}
