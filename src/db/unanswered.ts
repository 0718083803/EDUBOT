import { pathToFileURL } from 'node:url';
import { contentWords } from '../bot/search.js';
import { REDACTED, scrubString } from '../logger.js';
import type { DB } from './index.js';

/**
 * Record of questions EDUBOT could not answer, so the school can see which information to add.
 *
 * Privacy (approved by the school, 2026-12-18; stated on the privacy page):
 *  - only questions the bot could NOT answer are kept; answered messages are never stored
 *  - no phone number is stored with them, not even a hash, so they can't be traced to a parent
 *  - phone numbers, other long numbers and email addresses are removed before saving
 *  - deleted automatically after UNANSWERED_RETENTION_DAYS
 *  - never written to logs
 */
export const UNANSWERED_RETENTION_DAYS = 30;
const MAX_LENGTH = 300;

/** Removes anything that could identify a person or account before a question is stored. */
export function redactQuestion(text: string): string {
  return scrubString(text)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, REDACTED) // email addresses
    .replace(/\d{5,}/g, REDACTED) // ID numbers (e.g. 63-123456A12), accounts and other long numbers
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH);
}

/** Saves unanswered questions (call inside the message transaction). Skips empty or filler-only text. */
export function recordUnanswered(db: DB, questions: string[], now: Date): void {
  const insert = db.prepare('INSERT INTO unanswered_questions (question, match_key, created_at) VALUES (?, ?, ?)');
  for (const raw of questions) {
    const question = redactQuestion(raw);
    const words = contentWords(question.replaceAll(REDACTED, ' '));
    if (!question || words.length === 0) continue;
    insert.run(question, [...new Set(words)].sort().join(' '), now.toISOString());
  }
}

export interface UnansweredGroup {
  /** How many times it was asked in the period. */
  count: number;
  /** The most recent wording. */
  example: string;
  lastAsked: string;
}

/** Unanswered questions of the last `days` days, the same question grouped, most asked first. */
export function unansweredReport(db: DB, days = UNANSWERED_RETENTION_DAYS, now = new Date()): UnansweredGroup[] {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  return db
    .prepare(
      `SELECT COUNT(*) AS count, MAX(created_at) AS lastAsked,
              (SELECT u2.question FROM unanswered_questions u2 WHERE u2.match_key = u.match_key
                 ORDER BY u2.created_at DESC LIMIT 1) AS example
         FROM unanswered_questions u
        WHERE created_at >= ?
        GROUP BY match_key
        ORDER BY count DESC, lastAsked DESC`,
    )
    .all(since) as UnansweredGroup[];
}

export function formatReport(groups: UnansweredGroup[], days: number): string {
  if (groups.length === 0) return `No unanswered questions in the last ${days} days. 🎉`;
  const total = groups.reduce((n, g) => n + g.count, 0);
  const lines = groups.map(
    (g, i) => `${String(i + 1).padStart(3)}. (${g.count}×, last ${g.lastAsked.slice(0, 10)})  ${g.example}`,
  );
  return [
    `Questions EDUBOT could not answer, last ${days} days: ${total} in total, ${groups.length} different`,
    '(Most asked first. Numbers and emails were removed; no phone numbers are kept.)',
    '',
    ...lines,
    '',
    'To add answers: edit data/content/school-content.json (see docs/managing-content.md).',
  ].join('\n');
}

// CLI: npm run unanswered [days]
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('./index.js');
  const { runMigrations } = await import('./migrate.js');
  const days = Math.min(UNANSWERED_RETENTION_DAYS, Math.max(1, Number(process.argv[2] ?? UNANSWERED_RETENTION_DAYS) || 30));
  const db = openDatabase(loadConfig().DATABASE_PATH);
  try {
    runMigrations(db);
    console.log(formatReport(unansweredReport(db, days), days));
  } finally {
    db.close();
  }
}
