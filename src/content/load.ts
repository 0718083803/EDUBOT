import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DB } from '../db/index.js';
import { setSetting } from '../db/settings.js';
import { contentFileSchema, type ContentFile } from './schema.js';

export const DEFAULT_CONTENT_FILE = 'data/content/school-content.json';

export interface ChangeCounts {
  created: number;
  updated: number;
  deactivated: number;
  unchanged: number;
}

export interface LoadResult {
  sample: boolean;
  categories: ChangeCounts;
  faqs: ChangeCounts;
  settingsChanged: number;
  /** Human-readable list of every change, e.g. "+ FAQ fees-form1 (Form 1 fees (2027))". */
  changes: string[];
  /** True when nothing at all changed. */
  noChanges: boolean;
}

export class ContentValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Content file is invalid:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ContentValidationError';
  }
}

/** Parses + validates raw JSON content. Throws ContentValidationError with field paths. */
export function parseContent(raw: unknown): ContentFile {
  const result = contentFileSchema.safeParse(raw);
  if (!result.success) {
    throw new ContentValidationError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}

export function readContentFile(path: string): ContentFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new ContentValidationError([`Could not read JSON from ${path}: ${(err as Error).message}`]);
  }
  return parseContent(raw);
}

const counts = (): ChangeCounts => ({ created: 0, updated: 0, deactivated: 0, unchanged: 0 });

/**
 * Applies content to the database in ONE transaction (all or nothing):
 *  - topics and FAQs are created/updated by slug; sort order follows file order
 *  - topics/FAQs missing from the file are deactivated, never deleted
 *  - profile settings and content_is_sample are written
 * Re-applying the same content changes nothing.
 */
export function applyContent(db: DB, content: ContentFile, now: Date = new Date()): LoadResult {
  const ts = now.toISOString();
  const result: LoadResult = { sample: content.sample, categories: counts(), faqs: counts(), settingsChanged: 0, changes: [], noChanges: true };

  db.transaction(() => {
    const findCat = db.prepare('SELECT id, title, description, sort_order, active FROM faq_categories WHERE slug = ?');
    const insertCat = db.prepare(
      'INSERT INTO faq_categories (slug, title, description, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
    );
    const updateCat = db.prepare(
      'UPDATE faq_categories SET title = ?, description = ?, sort_order = ?, active = 1, updated_at = ? WHERE id = ?',
    );
    const findFaq = db.prepare('SELECT id, category_id, title, question, answer, keywords, sort_order, active FROM faqs WHERE slug = ?');
    const insertFaq = db.prepare(
      `INSERT INTO faqs (slug, category_id, title, question, answer, keywords, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const updateFaq = db.prepare(
      `UPDATE faqs SET category_id = ?, title = ?, question = ?, answer = ?, keywords = ?, sort_order = ?, active = 1, updated_at = ?
       WHERE id = ?`,
    );

    const keptCats: string[] = [];
    const keptFaqs: string[] = [];

    content.categories.forEach((cat, ci) => {
      keptCats.push(cat.slug);
      const description = cat.description ?? null;
      const existing = findCat.get(cat.slug) as
        | { id: number; title: string; description: string | null; sort_order: number; active: number }
        | undefined;
      let catId: number;
      if (!existing) {
        catId = Number(insertCat.run(cat.slug, cat.title, description, ci, ts, ts).lastInsertRowid);
        result.categories.created++;
        result.changes.push(`+ topic ${cat.slug} (${cat.title})`);
      } else {
        catId = existing.id;
        const same = existing.title === cat.title && existing.description === description && existing.sort_order === ci && existing.active === 1;
        if (same) result.categories.unchanged++;
        else {
          updateCat.run(cat.title, description, ci, ts, catId);
          result.categories.updated++;
          result.changes.push(`${existing.active ? '~' : '↺'} topic ${cat.slug} (${cat.title})${existing.active ? '' : ' restored'}`);
        }
      }

      cat.faqs.forEach((faq, fi) => {
        keptFaqs.push(faq.slug);
        const keywords = faq.keywords.join(',');
        const row = findFaq.get(faq.slug) as
          | { id: number; category_id: number; title: string; question: string; answer: string; keywords: string; sort_order: number; active: number }
          | undefined;
        if (!row) {
          insertFaq.run(faq.slug, catId, faq.title, faq.question, faq.answer, keywords, fi, ts, ts);
          result.faqs.created++;
          result.changes.push(`+ FAQ ${faq.slug} (${faq.title})`);
          return;
        }
        const same =
          row.category_id === catId && row.title === faq.title && row.question === faq.question && row.answer === faq.answer &&
          row.keywords === keywords && row.sort_order === fi && row.active === 1;
        if (same) result.faqs.unchanged++;
        else {
          updateFaq.run(catId, faq.title, faq.question, faq.answer, keywords, fi, ts, row.id);
          result.faqs.updated++;
          result.changes.push(`${row.active ? '~' : '↺'} FAQ ${faq.slug} (${faq.title})${row.active ? '' : ' restored'}`);
        }
      });
    });

    for (const slug of deactivateMissing(db, 'faqs', keptFaqs, ts)) result.changes.push(`- FAQ ${slug} (hidden)`);
    for (const slug of deactivateMissing(db, 'faq_categories', keptCats, ts)) result.changes.push(`- topic ${slug} (hidden)`);
    result.faqs.deactivated = result.changes.filter((c) => c.startsWith('- FAQ')).length;
    result.categories.deactivated = result.changes.filter((c) => c.startsWith('- topic')).length;

    const settings: Array<[string, string]> = [
      ['office_phone', content.profile.officePhone],
      ['office_email', content.profile.officeEmail],
      ['office_hours', content.profile.officeHours],
      ['school_address', content.profile.schoolAddress],
      ['school_website', content.profile.schoolWebsite],
      ['content_is_sample', content.sample ? '1' : '0'],
    ];
    for (const [key, value] of settings) {
      if (setSetting(db, key, value, now)) {
        result.settingsChanged++;
        result.changes.push(`~ setting ${key}`);
      }
    }
  })();

  const c = result.categories;
  const f = result.faqs;
  result.noChanges = c.created + c.updated + c.deactivated + f.created + f.updated + f.deactivated + result.settingsChanged === 0;
  return result;
}

/** Hides (active = 0) rows whose slug is no longer in the file. Returns the hidden slugs. */
function deactivateMissing(db: DB, table: 'faqs' | 'faq_categories', keep: string[], ts: string): string[] {
  const where = keep.length ? `active = 1 AND slug NOT IN (${keep.map(() => '?').join(',')})` : 'active = 1';
  const slugs = (db.prepare(`SELECT slug FROM ${table} WHERE ${where}`).all(...keep) as Array<{ slug: string }>).map((r) => r.slug);
  if (slugs.length) db.prepare(`UPDATE ${table} SET active = 0, updated_at = ? WHERE ${where}`).run(ts, ...keep);
  return slugs;
}

const ROLLBACK = Symbol('preview-rollback');

/** Shows what applyContent WOULD change, without changing anything. */
export function previewContent(db: DB, content: ContentFile, now: Date = new Date()): LoadResult {
  let result: LoadResult | undefined;
  try {
    db.transaction(() => {
      result = applyContent(db, content, now);
      throw ROLLBACK;
    })();
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }
  return result!;
}

export function formatLoadResult(r: LoadResult): string {
  const line = (label: string, c: ChangeCounts) =>
    `${label}: ${c.created} created, ${c.updated} updated, ${c.deactivated} deactivated, ${c.unchanged} unchanged`;
  return [
    line('Topics', r.categories),
    line('FAQs  ', r.faqs),
    `Settings changed: ${r.settingsChanged}`,
    ...(r.changes.length ? ['', 'Changes:', ...r.changes.map((c) => `  ${c}`)] : []),
    r.noChanges ? 'No changes.' : '',
  ]
    .filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''))
    .join('\n');
}

const SAMPLE_BANNER = [
  '',
  '############################################################',
  '#  SAMPLE CONTENT LOADED: this is NOT official school info.  #',
  '#  Every bot reply will carry a SAMPLE warning.             #',
  '############################################################',
  '',
].join('\n');

// CLI: npm run content:load [file]      → validate and publish
//      npm run content:check [file]     → validate and preview changes; changes nothing
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('../db/index.js');
  const { runMigrations } = await import('../db/migrate.js');
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const file = resolve(args.find((a) => !a.startsWith('--')) ?? DEFAULT_CONTENT_FILE);
  try {
    const content = readContentFile(file);
    const cfg = loadConfig();
    const db = openDatabase(cfg.DATABASE_PATH);
    try {
      runMigrations(db);
      const result = check ? previewContent(db, content) : applyContent(db, content);
      console.log(check ? `PREVIEW ONLY (nothing changed): ${file}` : `Loaded ${file}`);
      console.log(formatLoadResult(result));
      if (check) {
        const { formatLooseKeywords, looseKeywords } = await import('./review.js');
        const review = formatLooseKeywords(looseKeywords(content));
        if (review) console.log(review);
      }
      if (check && !result.noChanges) console.log('\nLooks right? Publish with: npm run content:load');
      if (content.sample) console.log(SAMPLE_BANNER);
    } finally {
      db.close();
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
