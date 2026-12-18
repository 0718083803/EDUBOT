import { beforeAll, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { searchFaqs } from '../src/bot/search.js';
import { applyContent, DEFAULT_CONTENT_FILE, previewContent, readContentFile } from '../src/content/load.js';
import type { ContentFile } from '../src/content/schema.js';
import { openDatabase } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { validateOutgoing } from '../src/whatsapp/limits.js';
import { bodyOf, botContext, Conversation, crawl, sampleDb } from './bot-helpers.js';

/**
 * Checks the school's REAL content file (data/content/school-content.json), built from the
 * "EduVest Chatbot Knowledge Base" document. If staff edit the file and break something,
 * these tests say what.
 */

let content: ContentFile;
let ctx: BotContext;
beforeAll(() => {
  content = readContentFile(DEFAULT_CONTENT_FILE);
  ctx = botContext(sampleDb(content));
});

const slugOf = (q: string) => {
  const r = searchFaqs(q, ctx);
  return r.outcome === 'answer' ? r.faq.slug : r.outcome;
};

describe('school content file', () => {
  it('is valid, official (not sample) and loads every topic', () => {
    expect(content.sample).toBe(false);
    expect(ctx.isSample).toBe(false);
    expect(ctx.categories.map((c) => c.slug)).toEqual(['about', 'campuses', 'fees', 'enrolment', 'uniform', 'school-life']);
    expect(ctx.profile.officePhone).toContain('0773 862 048');
    expect(ctx.profile.officeEmail).toBe('eduvestlearning@gmail.com');
  });

  it('every screen is reachable, valid for WhatsApp, has no dead ends and no SAMPLE marker', () => {
    const { allReplies, deadEnds, staleTaps } = crawl(ctx);
    expect(deadEnds).toEqual([]);
    expect(staleTaps).toEqual([]);
    for (const reply of allReplies) {
      expect(validateOutgoing(reply), JSON.stringify(reply).slice(0, 160)).toEqual([]);
      expect(JSON.stringify(reply)).not.toMatch(/SAMPLE/);
    }
  });
});

describe("the knowledge base's own sample questions (section 10)", () => {
  it.each([
    ['How much is Form 1 for 2027?', 'fees-form1'],
    ['What do I need to enrol for Form 1?', 'enrol-form1'],
    ['Do you have a primary school?', 'about-primary'],
    ['Where is the school?', 'campus-all'],
    ['Is there a discount for siblings?', 'fees-discount'],
    ['Do you offer transport?', 'life-transport'],
  ])('%s → %s', (q, slug) => {
    expect(slugOf(q)).toBe(slug);
  });

  it('"How do I contact you?" opens the contact screen', () => {
    const c = new Conversation(ctx);
    c.say('How do I contact you?');
    expect(c.last.trace.screen).toBe('contact');
    expect(bodyOf(c.last.replies.at(-1))).toContain('0773 862 048');
    expect(bodyOf(c.last.replies.at(-1))).toContain('eduvestlearning@gmail.com');
  });
});

describe('other common parent questions', () => {
  it.each([
    ['primary fees', 'fees-primary'],
    ['form 3 fees', 'fees-other-forms'],
    ['a level fees', 'fees-other-forms'],
    ['how much is the uniform', 'uniform-price'],
    ['when does school open', 'life-term-dates'],
    ['ecocash', 'fees-how-to-pay'],
    ['how do i enrol', 'enrol-how'],
    ['where is the primary school', 'campus-primary'],
    ['twins', 'fees-discount'],
    ['bus', 'life-transport'],
    ['boarding', 'life-boarding'],
  ])('%s → %s', (q, slug) => {
    expect(slugOf(q)).toBe(slug);
  });

  it('bare "fees" asks which fees, rather than guessing', () => {
    expect(slugOf('fees')).toBe('clarify');
  });

  it('asking for a child\'s results gives the coming-soon notice, not a sport answer', () => {
    const c = new Conversation(ctx);
    c.say("my child's results");
    expect(c.last.trace.screen).toBe('students');
  });

  it('gaps in the knowledge base are answered honestly with the school number', () => {
    for (const slug of ['life-term-dates', 'fees-how-to-pay', 'life-boarding']) {
      const faq = ctx.faqs.find((f) => f.slug === slug)!;
      expect(faq.answer).toMatch(/not (yet )?available on WhatsApp|not yet listed/);
      expect(faq.answer).toContain('0773 862 048');
    }
  });
});

describe('content preview (npm run content:check)', () => {
  it('newsletter facts are stated exactly as printed', () => {
    const answer = (slug: string) => ctx.faqs.find((f) => f.slug === slug)!.answer;
    expect(answer('fees-other-forms')).toContain('$360 per term');
    expect(answer('fees-other-forms')).toMatch(/12 January 2027[\s\S]*3 February 2027[\s\S]*3 March 2027/);
    expect(answer('fees-other-forms')).toContain('Exam (ZIMSEC) fees are not listed on WhatsApp');
    expect(answer('fees-science-levy')).toContain('$30 per term');
    expect(answer('fees-discount')).toContain('tuition fees only');
    expect(answer('life-term-dates')).toContain('School opens on 12 January 2027');
    expect(answer('about-results')).toContain('62% at O Level and 100% at A Level');
  });

  it('no keyword sends a question to an answer that does not cover it (e.g. "clubs" → sport)', async () => {
    const { looseKeywords } = await import('../src/content/review.js');
    const sport = looseKeywords(content).find((l) => l.slug === 'life-sport');
    expect(sport?.keywords ?? []).not.toContain('clubs');
    const edited: ContentFile = JSON.parse(JSON.stringify(content));
    edited.categories[0]!.faqs[0]!.keywords.push('swimming pool');
    expect(looseKeywords(edited).find((l) => l.slug === edited.categories[0]!.faqs[0]!.slug)?.keywords).toContain('swimming pool');
  });

  it('reports exactly what would change, and changes nothing', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    applyContent(db, content);
    const edited: ContentFile = JSON.parse(JSON.stringify(content));
    edited.categories[2]!.faqs[0]!.answer = 'New Form 1 fees.';
    edited.categories[5]!.faqs.pop(); // remove the last school-life FAQ
    edited.categories[0]!.faqs.push({ slug: 'about-new', title: 'New info', question: 'New?', answer: 'Yes.', keywords: [] });

    const preview = previewContent(db, edited);
    expect(preview.changes).toEqual(
      expect.arrayContaining([
        '~ FAQ fees-form1 (Form 1 fees (2027))',
        '+ FAQ about-new (New info)',
        `- FAQ ${content.categories[5]!.faqs.at(-1)!.slug} (hidden)`,
      ]),
    );
    // Nothing was actually changed.
    expect(db.prepare("SELECT answer FROM faqs WHERE slug = 'fees-form1'").get()).toEqual({ answer: content.categories[2]!.faqs[0]!.answer });
    expect(db.prepare("SELECT COUNT(*) AS n FROM faqs WHERE slug = 'about-new'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT active FROM faqs WHERE slug = 'life-boarding'").get()).toEqual({ active: 1 });

    // Publishing then applies exactly those changes; restoring brings the hidden FAQ back.
    const applied = applyContent(db, edited);
    expect(applied.changes).toEqual(preview.changes);
    const restored = applyContent(db, content);
    expect(restored.changes).toEqual(expect.arrayContaining([`↺ FAQ ${content.categories[5]!.faqs.at(-1)!.slug} (${content.categories[5]!.faqs.at(-1)!.title}) restored`]));
  });
});
