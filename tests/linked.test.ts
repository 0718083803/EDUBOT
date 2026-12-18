import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createProvider } from '../src/whatsapp/index.js';
import { LinkedDeviceProvider } from '../src/whatsapp/linked.js';
import { phoneFromJid, senderId, toIncomingLinked, toPlainText, type LinkedMessageLike } from '../src/whatsapp/linkedMapping.js';
import { TEST_PHONE } from './helpers.js';

/** Synthetic WhatsApp Web messages (no real numbers, no connection). */
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const JID = '263770000001@s.whatsapp.net';
const msg = (message: Record<string, unknown> | null, key: Partial<LinkedMessageLike['key']> = {}, ageSeconds = 5): LinkedMessageLike => ({
  key: { id: 'ABC123', remoteJid: JID, fromMe: false, ...key },
  messageTimestamp: Math.floor(NOW / 1000) - ageSeconds,
  message,
});
const map = (m: LinkedMessageLike, from: string | null = TEST_PHONE) => toIncomingLinked(m, from, NOW);

describe('linked WhatsApp: who EDUBOT answers', () => {
  it('maps a plain text and a long-form text message', () => {
    expect(map(msg({ conversation: '  How much are fees? ' }))).toEqual({
      id: 'wa-ABC123',
      from: TEST_PHONE,
      timestamp: new Date(NOW - 5000).toISOString(),
      type: 'text',
      text: 'How much are fees?',
    });
    expect(map(msg({ extendedTextMessage: { text: 'Where is the school?' } }))).toMatchObject({ type: 'text', text: 'Where is the school?' });
  });

  it.each([
    ['its own messages (staff replying by hand)', msg({ conversation: 'hi' }, { fromMe: true })],
    ['group chats', msg({ conversation: 'hi' }, { remoteJid: '1203630000000000@g.us' })],
    ['status updates', msg({ conversation: 'hi' }, { remoteJid: 'status@broadcast' })],
    ['channels', msg({ conversation: 'hi' }, { remoteJid: '1203630000000000@newsletter' })],
    ['reactions', msg({ reactionMessage: { text: '👍' } })],
    ['deletions and edits', msg({ protocolMessage: { type: 0 } })],
    ['empty text', msg({ conversation: '   ' })],
    ['messages older than 24 hours', msg({ conversation: 'hi' }, {}, 25 * 3600)],
    ['messages with no content', msg(null)],
  ])('stays silent for %s', (_label, m) => {
    expect(map(m)).toBeNull();
  });

  it('stays silent when the sender cannot be identified', () => {
    expect(map(msg({ conversation: 'hi' }), null)).toBeNull();
  });

  it('photos, voice notes and locations get the "text only" reply', () => {
    expect(map(msg({ imageMessage: { caption: 'x' } }))).toMatchObject({ type: 'unsupported', unsupportedKind: 'image' });
    expect(map(msg({ audioMessage: {} }))).toMatchObject({ unsupportedKind: 'audio' });
    expect(map(msg({ locationMessage: {} }))).toMatchObject({ unsupportedKind: 'location' });
  });
});

describe('linked WhatsApp: sender ids', () => {
  it('reads phone numbers from chat ids, including device suffixes', () => {
    expect(phoneFromJid(JID)).toBe(TEST_PHONE);
    expect(phoneFromJid('263770000001:12@s.whatsapp.net')).toBe(TEST_PHONE);
    expect(phoneFromJid('123@s.whatsapp.net')).toBeNull();
    expect(phoneFromJid('123456789012345@lid')).toBeNull();
  });

  it('uses the phone when known, else WhatsApp\'s private id, never a group', () => {
    expect(senderId('123456789012345@lid', TEST_PHONE)).toBe(TEST_PHONE);
    expect(senderId('123456789012345@lid', null)).toBe('+123456789012345');
    expect(senderId('1203630000000000@g.us', null)).toBeNull();
  });
});

describe('linked WhatsApp: replies become plain text', () => {
  it('lists options that the text does not already show', () => {
    const text = toPlainText({
      to: TEST_PHONE,
      type: 'list',
      body: 'Which of these are you asking about?\n1. Form 1 fees\n2. Primary fees',
      buttonLabel: 'Choose',
      sections: [{ title: 'Answers', rows: [{ id: 'faq:1', title: 'Form 1 fees' }, { id: 'faq:2', title: 'Primary fees' }, { id: 'menu', title: 'Main menu' }] }],
    });
    expect(text).toBe('Which of these are you asking about?\n1. Form 1 fees\n2. Primary fees');
  });

  it('shows menu topics and buttons as bullet lines', () => {
    expect(
      toPlainText({ to: TEST_PHONE, type: 'list', body: 'Topics', buttonLabel: 'Menu', sections: [{ title: 'T', rows: [{ id: 'cat:1', title: 'Fees', description: 'Costs' }] }], footer: 'F' }),
    ).toBe('Topics\n\n• Fees — Costs\n\n_F_');
    expect(toPlainText({ to: TEST_PHONE, type: 'buttons', body: 'B', buttons: [{ id: 'menu', title: 'Main menu' }] })).toBe('B\n\n• Main menu');
  });

  it('refuses templates (announcements need the official API)', () => {
    expect(() => toPlainText({ to: TEST_PHONE, type: 'template', templateName: 't', language: 'en', params: [] })).toThrow();
  });
});

describe('linked WhatsApp provider', () => {
  it('is chosen by WHATSAPP_PROVIDER=linked, also in production', () => {
    const cfg = loadConfig({ NODE_ENV: 'production', WHATSAPP_PROVIDER: 'linked', PHONE_HASH_SECRET: 'a-real-production-secret-value' });
    expect(createProvider(cfg)).toBeInstanceOf(LinkedDeviceProvider);
    expect(cfg.WA_AUTH_DIR).toBe('data/wa-auth');
  });

  it('refuses to send before WhatsApp is connected, and has no webhook', async () => {
    const p = new LinkedDeviceProvider('unused');
    await expect(p.send({ to: TEST_PHONE, type: 'text', text: 'x' })).rejects.toMatchObject({ status: 503 });
    expect(p.verifySubscription()).toEqual({ status: 404, body: 'Not found' });
    expect(() => p.parseWebhook()).toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe('linked WhatsApp messages go through the real pipeline', () => {
  it('records and answers a linked message, and ignores a true duplicate', async () => {
    const { makeTestContext } = await import('./helpers.js');
    const { handleIncoming } = await import('../src/bot/pipeline.js');
    const t = makeTestContext();
    const sent: string[] = [];
    const provider = {
      name: 'linked' as const,
      send: async (m: { type: string }) => {
        sent.push(m.type);
        return { messageId: `x${sent.length}` };
      },
      parseWebhook: () => ({ messages: [], statuses: [] }),
      verifySubscription: () => ({ status: 404, body: '' }),
    };
    const deps = { db: t.db, provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: t.config.PHONE_HASH_SECRET, retentionDays: 90 };
    const message = { id: 'wa-ABC', from: TEST_PHONE, timestamp: '', type: 'text' as const, text: 'hi' };

    expect(await handleIncoming(deps, message)).toMatchObject({ duplicate: false });
    expect(sent.length).toBeGreaterThan(0);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM message_log WHERE provider = 'linked'").get()).toMatchObject({ n: expect.any(Number) });
    expect(await handleIncoming(deps, message)).toEqual({ duplicate: true, replies: 0 });
  });

  it('a database rule violation is an error, never a silent "duplicate"', async () => {
    const { makeTestContext } = await import('./helpers.js');
    const { handleIncoming } = await import('../src/bot/pipeline.js');
    const t = makeTestContext();
    const provider = { name: 'bogus', send: async () => ({ messageId: 'x' }), parseWebhook: () => ({ messages: [], statuses: [] }), verifySubscription: () => ({ status: 404, body: '' }) };
    const deps = { db: t.db, provider: provider as never, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: t.config.PHONE_HASH_SECRET, retentionDays: 90 };
    await expect(handleIncoming(deps, { id: 'b1', from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' })).rejects.toThrow(/CHECK constraint/);
  });
});

describe('only one EDUBOT per WhatsApp link', async () => {
  const { mkdtempSync, readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { acquireLinkLock, releaseLinkLock } = await import('../src/whatsapp/linked.js');

  it('a second copy refuses to start while the first is running', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edubot-lock-'));
    acquireLinkLock(dir, process.ppid); // "another" running process holds the link
    expect(() => acquireLinkLock(dir)).toThrow(/already running/);
  });

  it('takes over a lock left behind by a copy that stopped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edubot-lock-'));
    writeFileSync(join(dir, 'edubot.lock'), '999999');
    expect(() => acquireLinkLock(dir)).not.toThrow();
    expect(readFileSync(join(dir, 'edubot.lock'), 'utf8')).toBe(String(process.pid));
    releaseLinkLock(dir);
    expect(existsSync(join(dir, 'edubot.lock'))).toBe(false);
  });

  it("never removes another copy's lock", () => {
    const dir = mkdtempSync(join(tmpdir(), 'edubot-lock-'));
    acquireLinkLock(dir, process.ppid);
    releaseLinkLock(dir);
    expect(existsSync(join(dir, 'edubot.lock'))).toBe(true);
  });
});
