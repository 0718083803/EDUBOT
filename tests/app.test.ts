import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import type { WhatsAppProvider } from '../src/whatsapp/provider.js';
import type { OutgoingMessage, ParsedWebhook, WebhookRequest } from '../src/whatsapp/types.js';
import { SimulatorProvider, type TranscriptEntry } from '../src/whatsapp/simulator.js';
import { makeTestContext, TEST_PHONE, TEST_PHONE_2, waitFor } from './helpers.js';

const outbound = (t: TranscriptEntry[]) => t.filter((e) => e.direction === 'outbound');

describe('createApp()', () => {
  it('can be created and exercised without listening on a port', async () => {
    const { app } = makeTestContext();
    expect(typeof app.listen).toBe('function');
    await request(app).get('/health').expect(200);
  });
});

describe('GET /health', () => {
  it('reports ok when the database is reachable', async () => {
    const { app } = makeTestContext();
    const res = await request(app).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', database: 'ok', provider: 'simulator' });
  });

  it('reports 503 when the database is unavailable', async () => {
    const { app, db } = makeTestContext();
    db.close();
    const res = await request(app).get('/health').expect(503);
    expect(res.body).toMatchObject({ status: 'degraded', database: 'unavailable' });
  });
});

describe('simulator round-trip through the shared pipeline', () => {
  it('POST /sim/send runs the real bot and returns the reply in the transcript', async () => {
    const { app, db } = makeTestContext();
    const res = await request(app).post('/sim/send').send({ from: TEST_PHONE, text: 'Hello' }).expect(200);

    expect(res.body).toMatchObject({ duplicate: false, replies: 1 });
    const transcript = res.body.transcript as TranscriptEntry[];
    expect(transcript[0]).toMatchObject({ direction: 'inbound', message: { type: 'text', text: 'Hello' } });
    expect(transcript[1]).toMatchObject({ direction: 'outbound', message: { to: TEST_PHONE, type: 'list' } });
    expect((transcript[1]?.message as { body: string }).body).toContain('EduVest');

    // Pipeline side effects: dedupe record + metadata-only log (hashed phone).
    expect(db.prepare('SELECT COUNT(*) AS n FROM webhook_events').get()).toEqual({ n: 1 });
    const logRows = db.prepare('SELECT phone_hash, direction FROM message_log ORDER BY id').all() as Array<{ phone_hash: string; direction: string }>;
    expect(logRows.map((r) => r.direction)).toEqual(['inbound', 'outbound']);
    expect(logRows[0]?.phone_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(logRows[0]?.phone_hash).not.toContain('263770000001');
  });

  it('accepts interactive replies and keeps conversations separate per phone', async () => {
    const { app } = makeTestContext();
    await request(app).post('/sim/send').send({ from: TEST_PHONE, replyId: 'menu.info', replyTitle: 'School info' }).expect(200);
    await request(app).post('/sim/send').send({ from: TEST_PHONE_2, text: 'Hi' }).expect(200);

    const a = await request(app).get(`/sim/conversations/${encodeURIComponent(TEST_PHONE)}`).expect(200);
    const b = await request(app).get(`/sim/conversations/${encodeURIComponent(TEST_PHONE_2)}`).expect(200);
    expect(a.body.transcript).toHaveLength(2);
    expect(a.body.transcript[0].message).toMatchObject({ type: 'interactive', replyId: 'menu.info' });
    expect(b.body.transcript).toHaveLength(2);

    await request(app).delete(`/sim/conversations/${encodeURIComponent(TEST_PHONE)}`).expect(204);
    const cleared = await request(app).get(`/sim/conversations/${encodeURIComponent(TEST_PHONE)}`).expect(200);
    expect(cleared.body.transcript).toEqual([]);
  });

  it('ignores a duplicate message id (sends no second reply)', async () => {
    const { app, provider } = makeTestContext();
    await request(app).post('/sim/send').send({ id: 'dup-1', from: TEST_PHONE, text: 'Hi' }).expect(200);
    const res = await request(app).post('/sim/send').send({ id: 'dup-1', from: TEST_PHONE, text: 'Hi' }).expect(200);
    expect(res.body).toMatchObject({ duplicate: true, replies: 0 });
    expect(outbound((provider as SimulatorProvider).transcript(TEST_PHONE))).toHaveLength(1);
  });

  it.each([
    [{ from: '0770000001', text: 'Hi' }, 'invalid_message'],
    [{ from: TEST_PHONE }, 'invalid_message'],
    [{ from: TEST_PHONE, text: '' }, 'invalid_message'],
  ])('rejects invalid simulator input %o', async (body, code) => {
    const { app } = makeTestContext();
    const res = await request(app).post('/sim/send').send(body).expect(400);
    expect(res.body.error.code).toBe(code);
  });

  it('rejects an invalid phone in the conversation URL', async () => {
    const { app } = makeTestContext();
    const res = await request(app).get('/sim/conversations/not-a-phone').expect(400);
    expect(res.body.error.code).toBe('invalid_phone');
  });

  it('serves the simulator UI', async () => {
    const { app } = makeTestContext();
    const res = await request(app).get('/simulator.html').expect(200);
    expect(res.text).toContain('EDUBOT simulator');
    await request(app).get('/simulator.js').expect(200);
    await request(app).get('/').expect(302).expect('Location', '/simulator.html');
  });
});

describe('/webhook skeleton', () => {
  it('passes the exact raw body bytes to the provider', async () => {
    let received: WebhookRequest | undefined;
    const spy: WhatsAppProvider = {
      name: 'simulator',
      send: async (_m: OutgoingMessage) => ({ messageId: 'x' }),
      parseWebhook: (req: WebhookRequest): ParsedWebhook => {
        received = req;
        return { messages: [], statuses: [] };
      },
      verifySubscription: () => ({ status: 200, body: 'ok' }),
    };
    const { app } = makeTestContext({}, { provider: spy });
    // Odd spacing/key order must survive untouched (signatures are computed over exact bytes).
    const body = '{ "b":1,   "a" : "é" }';
    await request(app).post('/webhook').set('Content-Type', 'application/json').send(body).expect(200);
    expect(Buffer.isBuffer(received?.rawBody)).toBe(true);
    expect(received?.rawBody.toString('utf8')).toBe(body);
    expect(received?.headers['content-type']).toContain('application/json');
  });

  it('acknowledges with 200 then processes through the same pipeline (simulator payload)', async () => {
    const { app, provider } = makeTestContext();
    const sim = provider as SimulatorProvider;
    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ messages: [{ id: 'wh-1', from: TEST_PHONE, text: 'Hi' }] }))
      .expect(200, { received: true });
    await waitFor(() => outbound(sim.transcript(TEST_PHONE)).length === 1);
  });

  it('rejects an empty or malformed body with a safe error', async () => {
    const { app } = makeTestContext();
    const empty = await request(app).post('/webhook').expect(400);
    expect(empty.body.error.code).toBe('empty_body');
    const bad = await request(app).post('/webhook').set('Content-Type', 'application/json').send('{oops').expect(400);
    expect(bad.body.error.code).toBe('invalid_json');
  });

  it('GET /webhook delegates the handshake to the provider', async () => {
    const { app } = makeTestContext();
    await request(app).get('/webhook').expect(200, 'simulator');
  });

  it('with the Meta stub, the webhook fails safely and simulator routes are not mounted', async () => {
    const { app } = makeTestContext({ WHATSAPP_PROVIDER: 'meta' });
    const get = await request(app).get('/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1').expect(503);
    expect(get.body.error.code).toBe('provider_not_configured');
    await request(app).post('/webhook').set('Content-Type', 'application/json').send('{"entry":[]}').expect(503);
    await request(app).post('/sim/send').send({ from: TEST_PHONE, text: 'x' }).expect(404);
    await request(app).get('/simulator.html').expect(404);
  });
});

describe('centralized error handling', () => {
  it('returns JSON 404s', async () => {
    const { app } = makeTestContext();
    const res = await request(app).get('/nope').expect(404);
    expect(res.body).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });

  it('hides internal error details from clients but logs them (redacted)', async () => {
    const leaky: WhatsAppProvider = {
      name: 'simulator',
      send: async () => ({ messageId: 'x' }),
      parseWebhook: () => {
        throw new Error('db password=hunter2 failed for +263770000001 at /srv/secret/path');
      },
      verifySubscription: () => ({ status: 200, body: 'ok' }),
    };
    const { app, output } = makeTestContext({}, { provider: leaky });
    const res = await request(app).post('/webhook').send('{}').set('Content-Type', 'application/json').expect(500);
    expect(res.body).toEqual({ error: { code: 'internal_error', message: 'Something went wrong. Please try again later.' } });
    expect(JSON.stringify(res.body)).not.toMatch(/hunter2|secret|263770000001|stack/);
    expect(output.records.some((r) => r.msg === 'request failed' && r.level === 'error')).toBe(true);
    expect(output.text).not.toContain('263770000001');
  });

  it('passes AppError status and public message through', async () => {
    const rejecting: WhatsAppProvider = {
      name: 'simulator',
      send: async () => ({ messageId: 'x' }),
      parseWebhook: () => {
        throw new AppError(401, 'bad_signature', 'Invalid signature');
      },
      verifySubscription: () => ({ status: 200, body: 'ok' }),
    };
    const { app } = makeTestContext({}, { provider: rejecting });
    const res = await request(app).post('/webhook').send('{}').set('Content-Type', 'application/json').expect(401);
    expect(res.body).toEqual({ error: { code: 'bad_signature', message: 'Invalid signature' } });
  });

  it('sets security headers', async () => {
    const { app } = makeTestContext();
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
  });
});
