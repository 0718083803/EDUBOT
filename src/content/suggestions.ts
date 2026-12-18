import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { contentWords } from '../bot/search.js';
import type { DB } from '../db/index.js';
import { applyContent, parseContent } from './load.js';
import { rewordAnswer } from './reword.js';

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
    answer: opts.answer?.trim() || (opts.question ? rewordAnswer(question, s.answer) : draft.answer),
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
        const choice = (await rl.question('\n  [a] approve   [r] reject   [s] skip   [q] quit: ')).trim().toLowerCase();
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
