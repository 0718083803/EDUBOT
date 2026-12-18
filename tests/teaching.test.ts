import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { parseTeach, Teaching, TEACH_REPLIES } from '../src/bot/teaching.js';
import { loadConfig } from '../src/config.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import { addToExistingAnswer, approveSuggestion, draftFaq, existingAnswer, listSuggestions, rejectSuggestion } from '../src/content/suggestions.js';
import { purgeExpiredData } from '../src/db/retention.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { makeTestContext, TEST_PHONE, TEST_PHONE_2 } from './helpers.js';

const TESTER = TEST_PHONE;
const PARENT = TEST_PHONE_2;

function setup(teachingOn = true) {
  const dir = mkdtempSync(join(tmpdir(), 'edubot-teach-'));
  const contentFile = join(dir, 'content.json');
  copyFileSync('data/content/school-content.json', contentFile);
  const t = makeTestContext();
  applyContent(t.db, readContentFile(contentFile));
  const teaching = teachingOn ? new Teaching(new Map([[TESTER, 'Tendai']])) : undefined;
  let clock = new Date('2026-12-18T10:00:00Z');
  const deps = {
    db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest',
    phoneHashSecret: t.config.PHONE_HASH_SECRET, retentionDays: 90, clock: () => clock,
    ...(teaching ? { teaching } : {}),
  };
  let n = 0;
  const sim = t.provider as SimulatorProvider;
  const say = async (text: string, from = TESTER) => {
    await handleIncoming(deps, { id: `t${++n}`, from, timestamp: '', type: 'text', text });
    return JSON.stringify(sim.transcript(from).at(-1));
  };
  const later = (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); };
  return { t, say, later, contentFile };
}

const QUESTION = 'Does the school have a football team?';
const ANSWER = 'Yes, there is a boys football team that trains on Wednesdays.';

describe('parseTeach', () => {
  it.each([
    ['teach: Yes we do', 'Yes we do'],
    ['Teach - Yes', 'Yes'],
    ['TEACH:   two\nlines ', 'two\nlines'],
    ['teach:', ''],
  ])('%j → %j', (input, expected) => expect(parseTeach(input)).toBe(expected));
  it.each(['teacher fees', 'who teaches form 1', 'teach me maths', 'hi'])('%j is not a command', (input) =>
    expect(parseTeach(input)).toBeNull());
});

describe('tester teaching', () => {
  it('a tester teaches after an unanswered question: saved for approval, with the name only', async () => {
    const { t, say } = setup();
    expect(await say(QUESTION)).toContain("don't currently have confirmed information");
    expect(await say(`teach: ${ANSWER}`)).toContain('sent your answer to the school for approval');
    const rows = listSuggestions(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ question: QUESTION, answer: ANSWER, tester: 'Tendai' });
    expect(JSON.stringify(rows)).not.toContain(TESTER.slice(1));
  });

  it('a suggestion is NEVER used before approval, not even for the tester', async () => {
    const { say } = setup();
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    expect(await say(QUESTION)).not.toContain('Wednesdays');
    expect(await say(QUESTION, PARENT)).not.toContain('Wednesdays');
  });

  it('a parent (not a tester) cannot teach', async () => {
    const { t, say } = setup();
    await say(QUESTION, PARENT);
    expect(await say(`teach: ${ANSWER}`, PARENT)).not.toContain('approval');
    expect(listSuggestions(t.db)).toEqual([]);
  });

  it('with teaching switched off, nobody can teach', async () => {
    const { t, say } = setup(false);
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    expect(listSuggestions(t.db)).toEqual([]);
  });

  it('can teach after an answer that admits a gap ("daily hours are not yet available")', async () => {
    const { t, say } = setup();
    expect(await say('what time does school start')).toContain('not yet available');
    expect(await say('teach: school begins at 7:15am, lessons start at 7:30am and school closes at 4:20pm')).toContain('approval');
    expect(listSuggestions(t.db)[0]).toMatchObject({ question: 'what time does school start' });
  });

  it('remembers the question, not a reply like "1", "thanks" or "hi"', async () => {
    const { t, say } = setup();
    await say('what time does school start');
    await say('hi');
    await say('teach: 7:15am');
    expect(listSuggestions(t.db)[0]!.question).toBe('what time does school start');
  });

  it('needs a recent question first (30 minutes)', async () => {
    const { t, say, later } = setup();
    expect(await say(`teach: ${ANSWER}`)).toContain('first ask the question');
    await say(QUESTION);
    later(31);
    expect(await say(`teach: ${ANSWER}`)).toContain('first ask the question');
    expect(listSuggestions(t.db)).toEqual([]);
  });

  it('rejects an empty or too-long answer', async () => {
    const { t, say } = setup();
    await say(QUESTION);
    expect(await say('teach:')).toContain('write the answer after');
    expect(await say(`teach: ${'x'.repeat(900)}`)).toContain('too long');
    expect(listSuggestions(t.db)).toEqual([]);
  });

  it('removes numbers from the stored question; never logs question or answer', async () => {
    const { t, say } = setup();
    await say('is the football coach on 0771234567 the right person?');
    await say('teach: Zebra answer text');
    expect(listSuggestions(t.db)[0]!.question).not.toContain('0771234567');
    expect(t.output.text).not.toContain('Zebra');
    expect(t.output.text).not.toContain('football');
  });

  it('undecided suggestions are deleted after 60 days', async () => {
    const { t, say } = setup();
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    expect(purgeExpiredData(t.db, 90, new Date('2027-02-01T00:00:00Z')).suggestions).toBe(0);
    expect(purgeExpiredData(t.db, 90, new Date('2027-02-17T11:00:00Z')).suggestions).toBe(1);
  });
});

describe('TESTER_NUMBERS=all (testing period: everyone may suggest)', () => {
  it('anyone can suggest; labelled by a short code, never the number; still needs approval', async () => {
    const { t } = setup(false);
    const teaching = new Teaching('all', 'test-secret-1234567890');
    const deps = { db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: 'x'.repeat(20), retentionDays: 90, teaching };
    let n = 0;
    const say = (text: string, from: string) => handleIncoming(deps, { id: `a${++n}`, from, timestamp: '', type: 'text', text });
    for (const from of [TESTER, PARENT]) {
      await say(QUESTION, from);
      await say(`teach: ${ANSWER}`, from);
    }
    const rows = listSuggestions(t.db);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tester).toMatch(/^Tester [0-9a-f]{4}$/);
    expect(rows[0]!.tester).not.toBe(rows[1]!.tester);
    expect(JSON.stringify(rows)).not.toMatch(/26377\d+/);
    await say(QUESTION, PARENT);
    expect(JSON.stringify((t.provider as SimulatorProvider).transcript(PARENT).at(-1))).not.toContain('Wednesdays');
  });

  it('is read from the setting', () => {
    expect(loadConfig({ NODE_ENV: 'test', TESTER_NUMBERS: 'ALL' }).TESTER_NUMBERS).toBe('all');
  });
});

describe('school approval (npm run suggestions)', () => {
  it('approving adds a validated FAQ to the content file and the bot answers it', async () => {
    const { t, say, contentFile } = setup();
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    const [s] = listSuggestions(t.db);
    const { slug } = approveSuggestion(t.db, s!.id, { contentFile, topic: 'school-life', keywords: ['football', 'football team', 'soccer'] });
    expect(listSuggestions(t.db)).toEqual([]);
    const saved = JSON.parse(readFileSync(contentFile, 'utf8'));
    const faq = saved.categories.find((c: { slug: string }) => c.slug === 'school-life').faqs.find((f: { slug: string }) => f.slug === slug);
    expect(faq).toMatchObject({ answer: ANSWER, question: 'Does the school have a football team?' });
    expect(await say(QUESTION, PARENT)).toContain('Wednesdays');
    expect(await say('is there a football team', PARENT)).toContain('Wednesdays');
  });

  it('an invalid approval changes nothing', async () => {
    const { t, say, contentFile } = setup();
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    const [s] = listSuggestions(t.db);
    const before = readFileSync(contentFile, 'utf8');
    expect(() => approveSuggestion(t.db, s!.id, { contentFile, topic: 'no-such-topic' })).toThrow(/no topic/);
    expect(() => approveSuggestion(t.db, s!.id, { contentFile, topic: 'school-life', title: 'x'.repeat(40) })).toThrow();
    expect(readFileSync(contentFile, 'utf8')).toBe(before);
    expect(listSuggestions(t.db)).toHaveLength(1);
  });

  it('warns when the bot already answers the question (no duplicate answers)', () => {
    const { t } = setup();
    expect(existingAnswer(t.db, 'How many campuses are there')?.title).toBe('Where we are');
    expect(existingAnswer(t.db, 'Does the school have a football team?')).toBeNull();
  });

  it('can add the suggestion to the EXISTING answer instead of making a duplicate', async () => {
    const { t, say, contentFile } = setup();
    await say('what time does school start');
    await say('teach: school begins at 7:15am and closes at 4:20pm');
    const [s] = listSuggestions(t.db);
    const existing = existingAnswer(t.db, s!.question);
    expect(existing?.slug).toBe('life-term-dates');
    addToExistingAnswer(t.db, s!.id, { contentFile, faqSlug: existing!.slug });
    expect(listSuggestions(t.db)).toEqual([]);
    expect(await say('what time does school start', PARENT)).toContain('School begins at 7:15am and closes at 4:20pm.');
    expect(() => addToExistingAnswer(t.db, 1, { contentFile, faqSlug: 'life-term-dates' })).toThrow(/no suggestion/);
  });

  it('refuses an addition that would make the answer too long for WhatsApp, changing nothing', async () => {
    const { t, say, contentFile } = setup();
    await say('what time does school start');
    await say(`teach: ${'long words '.repeat(70)}`);
    const before = readFileSync(contentFile, 'utf8');
    expect(() => addToExistingAnswer(t.db, listSuggestions(t.db)[0]!.id, { contentFile, faqSlug: 'life-term-dates' })).toThrow(/880/);
    expect(readFileSync(contentFile, 'utf8')).toBe(before);
  });

  it("tidies the school's own wording too (capitals, full stop), keeping the meaning", async () => {
    const { t, say, contentFile } = setup();
    await say('are there any labs');
    await say('teach: yes both');
    const [s] = listSuggestions(t.db);
    const { slug } = approveSuggestion(t.db, s!.id, { contentFile, topic: 'school-life', answer: 'yes. there is the science lab n computer lab' });
    const faq = JSON.parse(readFileSync(contentFile, 'utf8')).categories.flatMap((c: { faqs: unknown[] }) => c.faqs)
      .find((f: { slug: string }) => f.slug === slug);
    expect(faq.answer).toBe('Yes. There is the science lab and computer lab.');
  });

  it('rejecting deletes the suggestion', async () => {
    const { t, say } = setup();
    await say(QUESTION);
    await say(`teach: ${ANSWER}`);
    rejectSuggestion(t.db, listSuggestions(t.db)[0]!.id);
    expect(listSuggestions(t.db)).toEqual([]);
    expect(() => rejectSuggestion(t.db, 999)).toThrow(/no suggestion/);
  });

  it('drafts a short title, a question and keywords that pass the content rules', () => {
    const draft = draftFaq({ id: 1, question: 'do you have a chess club for the junior learners at the school', answer: 'x', tester: 'T', created_at: '' });
    expect(draft.title.length).toBeLessThanOrEqual(24);
    expect(draft.question).toMatch(/^Do you have a chess club.*\?$/);
    expect(draft.keywords).toContain('chess');
  });
});

describe('approved answers in the bot\'s own words', async () => {
  const { rewordAnswer, tidy } = await import('../src/content/reword.js');

  it.each([
    ['Who is the principal of the main campus?', "it's Mr T.Chiwetu", 'The principal of the main campus is Mr T. Chiwetu.'],
    ['Do you have a football team?', 'yes', 'Yes, we have a football team.'],
    ['Do you have a swimming pool?', 'no', "No, we don't have a swimming pool."],
    ['Is there a school nurse?', 'yes, at the senior campus', 'Yes, there is a school nurse, at the senior campus.'],
    ['Does the school have a library?', 'yes', 'Yes, the school has a library.'],
    ['Where is the uniform shop?', 'its at the senior campus', 'The uniform shop is at the senior campus.'],
    ['Do you offer computer lessons?', 'yeah every tuesday n thursday', 'Yes, we offer computer lessons, every Tuesday and Thursday.'],
  ])('%s + %j → %j', (q, a, expected) => expect(rewordAnswer(q, a)).toBe(expected));

  it('keeps the meaning: names, numbers, dates and official wording are not changed', () => {
    expect(rewordAnswer('What is the motto?', 'In Education We Invest & In God We Trust')).toBe('In Education We Invest & In God We Trust.');
    expect(tidy('fees r $360 per term, due 12/01/27')).toBe('Fees are $360 per term, due 12/01/27.');
    expect(tidy('begins at 7:15am,lessons at 7:30, fees $1,000')).toBe('Begins at 7:15am, lessons at 7:30, fees $1,000.');
    expect(rewordAnswer('When do exams start?', 'School starts at 7am. Sport is on Friday.')).toBe('School starts at 7am. Sport is on Friday.');
    expect(rewordAnswer('Does the school have a football team?', 'Yes, there is a boys team that trains on Wednesdays.')).toBe(
      'Yes, there is a boys team that trains on Wednesdays.',
    );
  });

  it('approving uses the bot\'s words by default, the tester\'s or the school\'s own when chosen', async () => {
    const { t, say, contentFile } = setup();
    await say('Who is the sports coach?');
    await say("teach: it's Mr T.Moyo");
    const [s] = listSuggestions(t.db);
    expect(draftFaq(s!).answer).toBe('The sports coach is Mr T. Moyo.');
    const { slug } = approveSuggestion(t.db, s!.id, { contentFile, topic: 'about', title: 'sports coach' });
    const faq = JSON.parse(readFileSync(contentFile, 'utf8')).categories.flatMap((c: { faqs: unknown[] }) => c.faqs)
      .find((f: { slug: string }) => f.slug === slug);
    expect(faq).toMatchObject({ title: 'Sports coach', answer: 'The sports coach is Mr T. Moyo.' });
  });
});

describe('TESTER_NUMBERS setting', () => {
  it('reads numbers with optional names', () => {
    const cfg = loadConfig({ NODE_ENV: 'test', TEACHING_ENABLED: 'true', TESTER_NUMBERS: '+263 77 123 4567=Tendai, 263772345678' });
    expect([...(cfg.TESTER_NUMBERS as Map<string, string>)]).toEqual([['+263771234567', 'Tendai'], ['+263772345678', 'Tester 2']]);
    expect(cfg.TEACHING_ENABLED).toBe(true);
  });

  it('is off by default, and a bad number is reported without echoing it', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).TEACHING_ENABLED).toBe(false);
    expect(() => loadConfig({ NODE_ENV: 'test', TESTER_NUMBERS: '0771234567' })).toThrow(/entry 1 is not a phone number/);
    try { loadConfig({ NODE_ENV: 'test', TESTER_NUMBERS: '0771234567' }); } catch (e) { expect(String(e)).not.toContain('0771234567'); }
  });

  it('the tester is told the answer waits for approval', () => {
    expect(TEACH_REPLIES.saved).toContain("won't use it until the school approves it");
  });
});
