import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger, REDACTED } from '../src/logger.js';
import type { WhatsAppProvider } from '../src/whatsapp/provider.js';
import { CapturedOutput, makeTestContext, TEST_PHONE } from './helpers.js';

/**
 * Redaction is verified on the ACTUAL serialized output that pino writes to its
 * destination stream — not on a helper function in isolation.
 */

const PHONE_DIGITS = '263770000001';
const SECRET_TEXT = 'my child Tendai owes fees';
const TOKEN = 'EAAG1234567890abcdefghijklmnopqrstuv';
const CODE = '482913';

function assertClean(output: string) {
  expect(output).not.toContain(PHONE_DIGITS);
  expect(output).not.toContain('+263 77 000 0001');
  expect(output).not.toContain(SECRET_TEXT);
  expect(output).not.toContain(TOKEN);
  expect(output).not.toContain(CODE);
  expect(output).not.toContain('hunter2');
}

describe('log output redaction', () => {
  it('redacts sensitive keys at any depth in the written output', () => {
    const out = new CapturedOutput();
    const log = createLogger('debug', out);
    log.info(
      {
        phone: TEST_PHONE,
        message: { from: TEST_PHONE, text: SECRET_TEXT, nested: { accessToken: TOKEN, code: CODE } },
        headers: { authorization: `Bearer ${TOKEN}` },
        password: 'hunter2',
        recipients: [{ to: TEST_PHONE }],
      },
      'incoming',
    );
    assertClean(out.text);
    const rec = out.records[0]!;
    expect(rec.phone).toBe(REDACTED);
    expect((rec.message as Record<string, unknown>).text).toBe(REDACTED);
    expect(rec.msg).toBe('incoming'); // ordinary text survives
  });

  it('redacts phone numbers, tokens and codes embedded in free text and the message itself', () => {
    const out = new CapturedOutput();
    const log = createLogger('debug', out);
    log.warn(`lookup failed for ${TEST_PHONE} using Bearer ${TOKEN}`);
    log.warn({ detail: `guardian +263 77 000 0001 entered code ${CODE}`, waId: PHONE_DIGITS }, 'verify failed');
    log.error({ err: new Error(`send to ${TEST_PHONE} failed, token ${TOKEN}`) }, 'send failed');
    assertClean(out.text);
    expect(out.text).toContain(REDACTED);
  });

  it('keeps useful non-sensitive data (dates, ports, counts)', () => {
    const out = new CapturedOutput();
    createLogger('info', out).info({ port: 3000, date: '2026-12-17', count: 42 }, 'server started on 3000');
    const rec = out.records[0]!;
    expect(rec).toMatchObject({ port: 3000, date: '2026-12-17', count: 42, msg: 'server started on 3000' });
  });

  it('end-to-end: a full simulator conversation writes no phone numbers or message text to the log', async () => {
    const { app, output } = makeTestContext({ LOG_LEVEL: 'trace' });
    await request(app).post('/sim/send').send({ from: TEST_PHONE, text: SECRET_TEXT }).expect(200);
    await request(app).post('/sim/send').send({ id: 'same', from: TEST_PHONE, text: SECRET_TEXT }).expect(200);
    await request(app).post('/sim/send').send({ id: 'same', from: TEST_PHONE, text: SECRET_TEXT }).expect(200); // duplicate → logged
    await request(app).post('/sim/send').send({ from: '0770000001', text: SECRET_TEXT }).expect(400); // rejected → logged
    expect(output.lines.length).toBeGreaterThan(0);
    assertClean(output.text);
  });

  it('end-to-end: a Phase 2 conversation with typed questions logs no phone numbers or message text', async () => {
    const { applyContent } = await import('../src/content/load.js');
    const { sampleContent } = await import('./bot-helpers.js');
    const { app, db, output } = makeTestContext({ LOG_LEVEL: 'trace' });
    applyContent(db, sampleContent());
    for (const text of ['hi', SECRET_TEXT, 'how much are school fees', 'school fees', 'contact', 'stop', 'zzzz']) {
      await request(app).post('/sim/send').send({ from: TEST_PHONE, text }).expect(200);
    }
    await request(app).post('/sim/send').send({ from: TEST_PHONE, unsupported: 'image' }).expect(200);
    expect(output.records.some((r) => r.msg === 'message routed')).toBe(true);
    assertClean(output.text);
    expect(output.text).not.toContain('how much are school fees');
  });

  it('end-to-end: provider failures carrying secrets are logged redacted', async () => {
    const failing: WhatsAppProvider = {
      name: 'simulator',
      send: async () => {
        throw new Error(`Meta rejected ${TEST_PHONE}: token ${TOKEN} invalid; text="${SECRET_TEXT}"`);
      },
      parseWebhook: () => ({
        messages: [{ id: 'f-1', from: TEST_PHONE, timestamp: new Date().toISOString(), type: 'text', text: SECRET_TEXT }],
        statuses: [],
      }),
      verifySubscription: () => ({ status: 200, body: 'ok' }),
    };
    const { app, output } = makeTestContext({}, { provider: failing });
    await request(app).post('/webhook').set('Content-Type', 'application/json').send('{}').expect(200);
    await new Promise((r) => setTimeout(r, 50)); // processing happens after the ack
    expect(output.records.some((r) => r.msg === 'failed to handle incoming message')).toBe(true);
    assertClean(output.text);
  });
});
