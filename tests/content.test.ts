import { beforeEach, describe, expect, it } from 'vitest';
import { applyContent, ContentValidationError, parseContent } from '../src/content/load.js';
import { isPlaceholderPhone, type ContentFile } from '../src/content/schema.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { getSetting } from '../src/db/settings.js';
import { sampleContent } from './bot-helpers.js';

let db: DB;
beforeEach(() => {
  db = openDatabase(':memory:');
  runMigrations(db);
});

const clone = (c: ContentFile): ContentFile => JSON.parse(JSON.stringify(c));
const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

describe('sample content file', () => {
  it('is valid and marked as sample', () => {
    const c = sampleContent();
    expect(c.sample).toBe(true);
    expect(c.categories.length).toBeGreaterThanOrEqual(6);
    for (const cat of c.categories) expect(cat.faqs.length).toBeGreaterThanOrEqual(4);
  });
});

describe('applyContent', () => {
  it('loads everything and a second load changes nothing', () => {
    const first = applyContent(db, sampleContent());
    expect(first.categories.created).toBe(6);
    expect(first.faqs.created).toBeGreaterThan(20);
    expect(getSetting(db, 'content_is_sample')).toBe('1');
    expect(getSetting(db, 'office_phone')).toBe('+263 00 000 0000');

    const second = applyContent(db, sampleContent());
    expect(second.noChanges).toBe(true);
    expect(second.faqs.unchanged).toBe(first.faqs.created);
  });

  it('updates changed FAQs and deactivates (never deletes) removed ones', () => {
    applyContent(db, sampleContent());
    const c = clone(sampleContent());
    c.categories[0]!.faqs[0]!.answer = 'Updated answer.';
    const removed = c.categories[1]!.faqs.pop()!;
    c.categories.pop(); // remove a whole topic
    const r = applyContent(db, c);
    expect(r.faqs.updated).toBe(1);
    expect(r.categories.deactivated).toBe(1);
    expect(r.faqs.deactivated).toBeGreaterThanOrEqual(2);
    const row = db.prepare('SELECT active FROM faqs WHERE slug = ?').get(removed.slug) as { active: number };
    expect(row.active).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM faqs')).toBeGreaterThan(20); // nothing deleted

    // Putting it back reactivates it.
    const back = applyContent(db, sampleContent());
    expect(back.faqs.deactivated).toBe(0);
    expect((db.prepare('SELECT active FROM faqs WHERE slug = ?').get(removed.slug) as { active: number }).active).toBe(1);
  });

  it('is all-or-nothing: a database error leaves the content untouched', () => {
    applyContent(db, sampleContent());
    const before = count('SELECT COUNT(*) AS n FROM faqs WHERE active = 1');
    const c = clone(sampleContent());
    c.categories[0]!.faqs[0]!.answer = 'Changed';
    // Bypass schema validation to force a CHECK failure part-way through.
    c.categories[2]!.faqs[0]!.title = 'x'.repeat(30);
    expect(() => applyContent(db, c)).toThrow(/CHECK/);
    expect(count('SELECT COUNT(*) AS n FROM faqs WHERE active = 1')).toBe(before);
    expect((db.prepare("SELECT answer FROM faqs WHERE slug = 'about-school'").get() as { answer: string }).answer).not.toBe('Changed');
  });
});

describe('content validation', () => {
  const expectInvalid = (c: unknown, pattern: RegExp) => {
    try {
      parseContent(c);
      expect.fail('should be invalid');
    } catch (e) {
      expect(e).toBeInstanceOf(ContentValidationError);
      expect((e as ContentValidationError).issues.join('\n')).toMatch(pattern);
    }
  };

  it('rejects over-long titles, questions and answers with field paths', () => {
    const c = clone(sampleContent());
    c.categories[0]!.faqs[0]!.title = 'A title that is far too long for WhatsApp';
    c.categories[0]!.faqs[1]!.answer = 'x'.repeat(881);
    expectInvalid(c, /categories\.0\.faqs\.0\.title[\s\S]*categories\.0\.faqs\.1\.answer/);
  });

  it('rejects duplicate slugs', () => {
    const c = clone(sampleContent());
    c.categories[1]!.faqs[0]!.slug = c.categories[0]!.faqs[0]!.slug;
    expectInvalid(c, /Duplicate FAQ slug/);
  });

  it('sample file with a real-looking phone, email or website is rejected', () => {
    const phone = clone(sampleContent());
    phone.profile.officePhone = '+263 77 123 4567';
    expectInvalid(phone, /placeholder phone/);
    const email = clone(sampleContent());
    email.categories[0]!.faqs[0]!.answer = 'Write to head@realschool.co.zw';
    expectInvalid(email, /\.example email/);
    const web = clone(sampleContent());
    web.profile.schoolWebsite = 'https://realschool.co.zw';
    expectInvalid(web, /\.example websites/);
  });

  it('official (non-sample) file with placeholders left in is rejected', () => {
    const c = clone(sampleContent());
    c.sample = false;
    expectInvalid(c, /\.example placeholder/);
    expectInvalid(c, /placeholder phone number/);
    expectInvalid(c, /the word "sample"/);
  });

  it('dates and times are not mistaken for phone numbers', () => {
    const c = clone(sampleContent());
    c.categories[0]!.faqs[0]!.answer = 'Term opens 2027-01-12 at 07:30.';
    expect(() => parseContent(c)).not.toThrow();
  });

  it('recognises placeholder phones', () => {
    expect(isPlaceholderPhone('+263 00 000 0000')).toBe(true);
    expect(isPlaceholderPhone('+263 77 000 0001')).toBe(false);
  });

  it('database CHECKs back up the limits', () => {
    applyContent(db, sampleContent());
    expect(() => db.prepare("UPDATE faqs SET title = ? WHERE slug = 'about-school'").run('y'.repeat(25))).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE faqs SET answer = ? WHERE slug = 'about-school'").run('y'.repeat(881))).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE faq_categories SET title = ? WHERE slug = 'about'").run('y'.repeat(25))).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE faqs SET category_id = 999 WHERE slug = 'about-school'").run()).toThrow(/FOREIGN KEY/);
  });
});
