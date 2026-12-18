import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { MetaCloudProvider, toGraphMessage } from '../src/whatsapp/metaCloud.js';
import { makeTestContext, TEST_PHONE, waitFor } from './helpers.js';

/**
 * Meta WhatsApp Cloud API provider. Uses payload shapes from Meta's webhook documentation and a
 * FAKE Graph API (injected fetch) — no test ever contacts Meta.
 */

const SECRETS = {
  META_ACCESS_TOKEN: 'EAAtesttokentesttokentesttoken',
  META_PHONE_NUMBER_ID: '109876543210',
  META_APP_SECRET: 'test-app-secret-value',
  META_VERIFY_TOKEN: 'verify-token-0123456789',
};
const metaConfig = (extra: Record<string, string> = {}): AppConfig =>
  loadConfig({ WHATSAPP_PROVIDER: 'meta', NODE_ENV: 'test', ...SECRETS, ...extra });

const sign = (body: string, secret = SECRETS.META_APP_SECRET) =>
  'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

const WA_FROM = '263770000001'; // synthetic number, Meta format (no "+")

function webhookBody(messages: unknown[] = [], statuses: unknown[] = [], phoneNumberId = SECRETS.META_PHONE_NUMBER_ID) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '263000000000', phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: 'Test Parent' }, wa_id: WA_FROM }],
              ...(messages.length ? { messages } : {}),
              ...(statuses.length ? { statuses } : {}),
            },
          },
        ],
      },
    ],
  });
}
const textMsg = (body: string, id = 'wamid.TEXT1') => ({ from: WA_FROM, id, timestamp: '1797000000', type: 'text', text: { body } });

/** Fake Graph API: records requests and answers like Meta does. */
function fakeGraph(responses: Array<{ status: number; body: unknown }> = []) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let n = 0;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses[n++] ?? { status: 200, body: { messaging_product: 'whatsapp', messages: [{ id: `wamid.OUT${n}` }] } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}
const noSleep = async () => {};

describe('webhook handshake (GET /webhook)', () => {
  const provider = new MetaCloudProvider(metaConfig());

  it('echoes the challenge when the verify token matches', () => {
    expect(
      provider.verifySubscription({ 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.META_VERIFY_TOKEN, 'hub.challenge': '1158201444' }),
    ).toEqual({ status: 200, body: '1158201444' });
  });

  it.each([
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' }],
    [{ 'hub.mode': 'unsubscribe', 'hub.verify_token': SECRETS.META_VERIFY_TOKEN, 'hub.challenge': '1' }],
    [{ 'hub.mode': 'subscribe', 'hub.challenge': '1' }],
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.META_VERIFY_TOKEN, 'hub.challenge': '<script>' }],
  ])('refuses %o', (q) => {
    expect(provider.verifySubscription(q)).toEqual({ status: 403, body: 'Forbidden' });
  });
});

describe('webhook signature (X-Hub-Signature-256)', () => {
  const provider = new MetaCloudProvider(metaConfig());
  const body = webhookBody([textMsg('Hello')]);

  it('accepts a correctly signed payload', () => {
    const parsed = provider.parseWebhook({ rawBody: Buffer.from(body), headers: { 'x-hub-signature-256': sign(body) } });
    expect(parsed.messages).toHaveLength(1);
  });

  it.each([
    ['missing', {}],
    ['wrong secret', { 'x-hub-signature-256': sign(body, 'attacker-secret') }],
    ['malformed', { 'x-hub-signature-256': 'sha256=abc' }],
    ['sha1 instead of sha256', { 'x-hub-signature-256': 'sha1=' + 'a'.repeat(40) }],
  ])('rejects a %s signature with 401', (_label, headers) => {
    expect(() => provider.parseWebhook({ rawBody: Buffer.from(body), headers })).toThrow(
      expect.objectContaining({ status: 401, code: 'invalid_signature' }),
    );
  });

  it('rejects a payload altered after signing', () => {
    const tampered = body.replace('Hello', 'Hacked');
    expect(() => provider.parseWebhook({ rawBody: Buffer.from(tampered), headers: { 'x-hub-signature-256': sign(body) } })).toThrow(AppError);
  });
});

describe('mapping Meta messages', () => {
  const provider = new MetaCloudProvider(metaConfig());
  const parse = (messages: unknown[], statuses: unknown[] = [], phoneId?: string) => {
    const body = webhookBody(messages, statuses, phoneId);
    return provider.parseWebhook({ rawBody: Buffer.from(body), headers: { 'x-hub-signature-256': sign(body) } });
  };

  it('text → text message with E.164 sender and ISO time', () => {
    expect(parse([textMsg('How much are Form 1 fees?')]).messages[0]).toEqual({
      id: 'wamid.TEXT1',
      from: TEST_PHONE,
      timestamp: new Date(1797000000 * 1000).toISOString(),
      type: 'text',
      text: 'How much are Form 1 fees?',
    });
  });

  it('button and list replies → taps', () => {
    const msgs = parse([
      { from: WA_FROM, id: 'w1', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu', title: 'Main menu' } } },
      { from: WA_FROM, id: 'w2', timestamp: '1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'faq:3', title: 'Form 1 fees', description: 'x' } } },
    ]).messages;
    expect(msgs[0]).toMatchObject({ type: 'interactive', replyId: 'menu', replyTitle: 'Main menu' });
    expect(msgs[1]).toMatchObject({ type: 'interactive', replyId: 'faq:3' });
  });

  it('photos, voice notes, locations → unsupported; reactions are ignored', () => {
    const msgs = parse([
      { from: WA_FROM, id: 'i1', timestamp: '1', type: 'image', image: { id: 'MEDIA', mime_type: 'image/jpeg' } },
      { from: WA_FROM, id: 'a1', timestamp: '1', type: 'audio', audio: { id: 'MEDIA', voice: true } },
      { from: WA_FROM, id: 'l1', timestamp: '1', type: 'location', location: { latitude: -17.8, longitude: 31 } },
      { from: WA_FROM, id: 'r1', timestamp: '1', type: 'reaction', reaction: { message_id: 'x', emoji: '👍' } },
    ]).messages;
    expect(msgs.map((m) => [m.type, m.unsupportedKind])).toEqual([
      ['unsupported', 'image'],
      ['unsupported', 'audio'],
      ['unsupported', 'location'],
    ]);
  });

  it('delivery statuses are parsed; events for another phone number are ignored', () => {
    const parsed = parse([], [{ id: 'wamid.OUT1', status: 'delivered', timestamp: '1797000000', recipient_id: WA_FROM }]);
    expect(parsed.statuses[0]).toMatchObject({ messageId: 'wamid.OUT1', status: 'delivered', recipient: TEST_PHONE });
    expect(parse([textMsg('hi')], [], '999999999').messages).toEqual([]);
  });

  it('rejects non-WhatsApp payloads and invalid JSON', () => {
    for (const body of ['{"object":"page","entry":[]}', '{not json']) {
      expect(() => provider.parseWebhook({ rawBody: Buffer.from(body), headers: { 'x-hub-signature-256': sign(body) } })).toThrow(
        expect.objectContaining({ status: 400 }),
      );
    }
  });

  it('skips malformed messages and invalid senders instead of failing the batch', () => {
    const msgs = parse([{ id: 'x' }, { ...textMsg('a'), from: '12' }, textMsg('ok', 'w-ok')]).messages;
    expect(msgs.map((m) => m.id)).toEqual(['w-ok']);
  });
});

describe('sending through the Graph API', () => {
  it('posts text with the bearer token to the configured number and version', async () => {
    const { fetchImpl, calls } = fakeGraph();
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    const result = await provider.send({ to: TEST_PHONE, type: 'text', text: 'Hello' });
    expect(result.messageId).toBe('wamid.OUT1');
    expect(calls[0]!.url).toBe(`https://graph.facebook.com/v25.0/${SECRETS.META_PHONE_NUMBER_ID}/messages`);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRETS.META_ACCESS_TOKEN}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_FROM,
      type: 'text',
      text: { body: 'Hello', preview_url: false },
    });
  });

  it('builds Meta interactive buttons and lists', () => {
    expect(toGraphMessage({ to: TEST_PHONE, type: 'buttons', body: 'B', buttons: [{ id: 'menu', title: 'Main menu' }], footer: 'F' })).toMatchObject({
      type: 'interactive',
      interactive: { type: 'button', body: { text: 'B' }, footer: { text: 'F' }, action: { buttons: [{ type: 'reply', reply: { id: 'menu', title: 'Main menu' } }] } },
    });
    expect(
      toGraphMessage({ to: TEST_PHONE, type: 'list', body: 'L', buttonLabel: 'Choose', sections: [{ title: 'S', rows: [{ id: 'faq:1', title: 'T', description: 'D' }] }] }),
    ).toMatchObject({
      interactive: { type: 'list', action: { button: 'Choose', sections: [{ title: 'S', rows: [{ id: 'faq:1', title: 'T', description: 'D' }] }] } },
    });
  });

  it('retries 429 / 5xx (Meta did not accept it), then succeeds', async () => {
    const { fetchImpl, calls } = fakeGraph([
      { status: 429, body: { error: { code: 130429 } } },
      { status: 503, body: {} },
    ]);
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    await expect(provider.send({ to: TEST_PHONE, type: 'text', text: 'x' })).resolves.toMatchObject({ messageId: 'wamid.OUT3' });
    expect(calls).toHaveLength(3);
  });

  it('does not retry a rejected message (4xx) and reports only Meta\'s numeric code', async () => {
    const { fetchImpl, calls } = fakeGraph([
      { status: 400, body: { error: { code: 131047, message: 'Re-engagement message: text Tendai secret' } } },
    ]);
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    const err = (await provider.send({ to: TEST_PHONE, type: 'text', text: 'private words' }).catch((e: unknown) => e)) as AppError;
    expect(calls).toHaveLength(1);
    expect(err).toMatchObject({ status: 502, code: 'meta_131047' });
    const everything = JSON.stringify({ message: err.message, code: err.code, stack: err.stack });
    for (const secret of ['Tendai', 'private words', SECRETS.META_ACCESS_TOKEN, SECRETS.META_APP_SECRET]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('never retries a network failure or timeout (Meta may have delivered it)', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    await expect(provider.send({ to: TEST_PHONE, type: 'text', text: 'x' })).rejects.toMatchObject({ code: 'meta_unreachable' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('is safe when not configured: 503 and no network call', async () => {
    const { fetchImpl } = fakeGraph();
    const provider = new MetaCloudProvider(loadConfig({ WHATSAPP_PROVIDER: 'meta' }), { fetch: fetchImpl });
    await expect(provider.send({ to: TEST_PHONE, type: 'text', text: 'x' })).rejects.toMatchObject({ status: 503 });
    expect(() => provider.verifySubscription({})).toThrow(expect.objectContaining({ status: 503 }));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('end to end: signed Meta webhook → real bot → fake Graph API', () => {
  it('answers a parent question and logs neither the text nor the phone number', async () => {
    const { fetchImpl, calls } = fakeGraph();
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    const t = makeTestContext({ ...SECRETS, WHATSAPP_PROVIDER: 'meta' }, { provider });

    await request(t.app)
      .get('/webhook')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.META_VERIFY_TOKEN, 'hub.challenge': '424242' })
      .expect(200, '424242');

    const body = webhookBody([textMsg('Do you offer transport for my son Tendai?')]);
    await request(t.app).post('/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
    await waitFor(() => calls.length >= 1);
    const sent = JSON.parse(String(calls.at(-1)!.init.body)) as { to: string; text?: { body: string } };
    expect(sent.to).toBe(WA_FROM);

    // Forged request: rejected, nothing processed.
    const forged = webhookBody([textMsg('fake', 'wamid.FAKE')]);
    await request(t.app).post('/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(forged, 'nope')).send(forged).expect(401);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE event_id = 'wamid.FAKE'").get()).toEqual({ n: 0 });

    // Meta redelivers the same message: answered once only.
    const before = calls.length;
    await request(t.app).post('/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.length).toBe(before);

    for (const secret of ['Tendai', 'transport for my son', '263770000001', SECRETS.META_ACCESS_TOKEN, SECRETS.META_APP_SECRET, SECRETS.META_VERIFY_TOKEN]) {
      expect(t.output.text).not.toContain(secret);
    }
  });

  it('serves the public privacy page built from real settings', async () => {
    const t = makeTestContext({ MESSAGE_LOG_RETENTION_DAYS: '60' });
    const res = await request(t.app).get('/privacy').expect(200);
    expect(res.text).toContain('We do not store the text of messages the assistant answers');
    expect(res.text).toContain("the tester's name (not their number)");
    expect(res.text).toContain('<strong>60 days</strong>');
    expect(res.text).toContain('<strong>30 minutes</strong>');
  });
});

describe('Meta failures are diagnosable from the log', () => {
  it('logs Meta\'s numeric error code (not hidden by the scrubber) but no message text', async () => {
    const { fetchImpl } = fakeGraph([{ status: 401, body: { error: { code: 190, message: 'Invalid OAuth access token for Tendai' } } }]);
    const provider = new MetaCloudProvider(metaConfig(), { fetch: fetchImpl, sleep: noSleep });
    const t = makeTestContext({ ...SECRETS, WHATSAPP_PROVIDER: 'meta' }, { provider });
    const body = webhookBody([textMsg('hello there')]);
    await request(t.app).post('/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
    await waitFor(() => t.output.text.includes('failed to handle incoming message'));
    expect(t.output.text).toContain('"errorCode":"meta_190"');
    expect(t.output.text).not.toContain('Tendai');
    expect(t.output.text).not.toContain('hello there');
  });
});
