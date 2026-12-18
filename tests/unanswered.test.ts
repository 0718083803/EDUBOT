import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { purgeExpiredData } from '../src/db/retention.js';
import { formatReport, recordUnanswered, redactQuestion, unansweredReport } from '../src/db/unanswered.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { makeTestContext, TEST_PHONE, TEST_PHONE_2 } from './helpers.js';

function setup() {
  const t = makeTestContext();
  applyContent(t.db, readContentFile('data/content/school-content.json'));
  const deps = { db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: t.config.PHONE_HASH_SECRET, retentionDays: 90 };
  let n = 0;
  const ask = (text: string, from = TEST_PHONE) => handleIncoming(deps, { id: `u${++n}`, from, timestamp: '', type: 'text', text });
  const rows = () => t.db.prepare('SELECT * FROM unanswered_questions ORDER BY id').all() as Array<Record<string, unknown>>;
  return { t, ask, rows };
}

describe('unanswered-questions record', () => {
  it('records a question the bot could not answer, and nothing it did answer', async () => {
    const { ask, rows } = setup();
    await ask('How much are form 1 fees?');
    await ask('Do you have a swimming pool?');
    await ask('hi');
    await ask('menu');
    expect(rows().map((r) => r['question'])).toEqual(['Do you have a swimming pool?']);
  });

  it('records only the unanswered PART of a multi-question message', async () => {
    const { ask, rows } = setup();
    await ask('do you have a swimming pool and where is the school');
    expect(rows().map((r) => r['question'])).toEqual(['do you have a swimming pool']);
  });

  it('stores no phone number (not even a hash) and nothing that links it to the sender', async () => {
    const { ask, rows } = setup();
    await ask('Do you have a swimming pool?');
    const columns = Object.keys(rows()[0]!);
    expect(columns.sort()).toEqual(['created_at', 'id', 'match_key', 'question']);
    expect(JSON.stringify(rows())).not.toContain('263770000001');
  });

  it('removes phone numbers, long numbers and emails before saving', () => {
    expect(redactQuestion('call me on +263 77 123 4567 or 0771234567 please')).not.toMatch(/\d{5,}|123 4567/);
    expect(redactQuestion('my email is parent.name@example.com')).not.toContain('@');
    expect(redactQuestion('account 12345678 and ID 63-123456A12')).not.toMatch(/12345678|123456/);
    expect(redactQuestion('Is there a Form 1 class in 2027?')).toBe('Is there a Form 1 class in 2027?');
    expect(redactQuestion('x'.repeat(500))).toHaveLength(300);
  });

  it('never writes the question to the logs', async () => {
    const { t, ask } = setup();
    await ask('Do you have a zebra crossing near Chipo school?');
    expect(t.output.text).not.toContain('zebra');
    expect(t.output.text).not.toContain('Chipo');
  });

  it('the report groups the same question asked differently, most asked first', async () => {
    const { t, ask } = setup();
    await ask('Do you have a swimming pool?');
    await ask('swimming pool??', TEST_PHONE_2);
    await ask('do you have a SWIMMING POOL');
    await ask('Who is the school chaplain?');
    const report = unansweredReport(t.db);
    expect(report[0]).toMatchObject({ count: 3, example: 'do you have a SWIMMING POOL' });
    expect(report[1]).toMatchObject({ count: 1 });
    const text = formatReport(report, 30);
    expect(text).toContain('4 in total, 2 different');
    expect(text).toContain('(3×');
    expect(formatReport([], 30)).toContain('No unanswered questions');
  });

  it('is deleted automatically after 30 days', () => {
    const { t, rows } = setup();
    recordUnanswered(t.db, ['old question about horses'], new Date('2026-10-01T00:00:00Z'));
    recordUnanswered(t.db, ['new question about horses'], new Date('2026-12-10T00:00:00Z'));
    const purged = purgeExpiredData(t.db, 90, new Date('2026-12-18T00:00:00Z'));
    expect(purged.unanswered).toBe(1);
    expect(rows().map((r) => r['question'])).toEqual(['new question about horses']);
  });

  it('skips text with nothing to learn from (filler only, or only removed numbers)', () => {
    const { t, rows } = setup();
    recordUnanswered(t.db, ['the and of', '0771234567', ''], new Date());
    expect(rows()).toEqual([]);
  });

  it('the privacy texts say so honestly', async () => {
    const { t, ask } = setup();
    await ask('privacy');
    const sim = t.provider as SimulatorProvider;
    const last = JSON.stringify(sim.transcript(TEST_PHONE).at(-1));
    expect(last).toContain("We don't store the text of messages we answer");
    expect(last).toContain('WITHOUT your number');
  });
});
