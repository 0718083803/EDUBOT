import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { applyContent } from '../src/content/load.js';
import { handleIncoming, INVALID_REPLY_FALLBACK, type PipelineDeps } from '../src/bot/pipeline.js';
import type { Router } from '../src/bot/router.js';
import { routeMessage } from '../src/bot/router.js';
import type { SimulatorProvider, TranscriptEntry } from '../src/whatsapp/simulator.js';
import { sampleContent } from './bot-helpers.js';
import { makeTestContext, TEST_PHONE, TEST_PHONE_2, waitFor } from './helpers.js';

function ctxWithContent(env: Record<string, string> = {}) {
  const t = makeTestContext(env);
  applyContent(t.db, sampleContent());
  return t;
}

function deps(t: ReturnType<typeof makeTestContext>, extra: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    db: t.db,
    provider: t.provider,
    logger: t.logger,
    schoolName: 'EduVest',
    phoneHashSecret: t.config.PHONE_HASH_SECRET,
    retentionDays: t.config.MESSAGE_LOG_RETENTION_DAYS,
    ...extra,
  };
}

const count = (t: ReturnType<typeof makeTestContext>, table: string) =>
  (t.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const lastOut = (sim: SimulatorProvider, phone = TEST_PHONE) =>
  sim.transcript(phone).filter((e): e is Extract<TranscriptEntry, { direction: 'outbound' }> => e.direction === 'outbound').at(-1)!.message;

describe('pipeline transaction', () => {
  it('a routing failure leaves no session, dedupe or log row, and redelivery then works', async () => {
    const t = ctxWithContent();
    const failing: Router = () => {
      throw new Error('boom');
    };
    const msg = { id: 'tx-1', from: TEST_PHONE, timestamp: '2026-12-17T00:00:00Z', type: 'text' as const, text: 'hi' };
    await expect(handleIncoming(deps(t, { route: failing }), msg)).rejects.toThrow('boom');
    expect(count(t, 'sessions')).toBe(0);
    expect(count(t, 'webhook_events')).toBe(0);
    expect(count(t, 'message_log')).toBe(0);
    expect((t.provider as SimulatorProvider).transcript(TEST_PHONE)).toHaveLength(0);

    const ok = await handleIncoming(deps(t), msg); // same id redelivered
    expect(ok).toEqual({ duplicate: false, replies: 1 });
    expect(count(t, 'sessions')).toBe(1);
  });

  it('a reply that breaks WhatsApp limits is replaced with a safe fallback', async () => {
    const t = ctxWithContent();
    const broken: Router = (input) => {
      const out = routeMessage(input);
      return { ...out, replies: [{ to: input.message.from, type: 'buttons', body: 'x', buttons: [1, 2, 3, 4].map((i) => ({ id: `b${i}`, title: `B${i}` })) }] };
    };
    await handleIncoming(deps(t, { route: broken }), { id: 'v-1', from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' });
    const sent = lastOut(t.provider as SimulatorProvider);
    expect(sent.type).toBe('text');
    expect((sent as { text: string }).text).toContain(INVALID_REPLY_FALLBACK);
    expect(t.output.records.some((r) => r.msg === 'reply violated WhatsApp limits; sent fallback instead')).toBe(true);
  });

  it('a send failure happens after commit: state is saved, the error propagates', async () => {
    const t = ctxWithContent();
    const sim = t.provider as SimulatorProvider;
    sim.send = async () => {
      throw new Error('network down');
    };
    await expect(handleIncoming(deps(t), { id: 's-1', from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' })).rejects.toThrow('network down');
    expect(count(t, 'sessions')).toBe(1);
    expect(count(t, 'webhook_events')).toBe(1);
  });

  it('session expiry uses the configured timeout', async () => {
    const t = ctxWithContent();
    let now = new Date('2026-12-17T10:00:00Z');
    const d = deps(t, { clock: () => now });
    await handleIncoming(d, { id: 'e-1', from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' });
    now = new Date('2026-12-17T10:20:00Z');
    await handleIncoming(d, { id: 'e-2', from: TEST_PHONE, timestamp: '', type: 'text', text: 'menu' });
    expect(JSON.stringify(lastOut(t.provider as SimulatorProvider))).not.toContain('Welcome');
    now = new Date('2026-12-17T11:00:00Z');
    await handleIncoming(d, { id: 'e-3', from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' });
    expect(JSON.stringify(lastOut(t.provider as SimulatorProvider))).toContain('Welcome');
  });
});

describe('end-to-end parent conversation via the simulator API', () => {
  it('welcome → typed question → optional menu → topic → answer, photo, new conversation', async () => {
    const { app, provider, db } = ctxWithContent();
    const sim = provider as SimulatorProvider;
    const send = (body: object) => request(app).post('/sim/send').send({ from: TEST_PHONE, ...body }).expect(200);

    await send({ text: 'Hello' });
    let out = lastOut(sim);
    expect(out.type).toBe('text');
    expect(JSON.stringify(out)).toContain("I'm EDUBOT");

    await send({ text: 'how much are school fees' });
    expect(JSON.stringify(lastOut(sim))).toContain('How much are the school fees?');

    await send({ text: 'menu' });
    out = lastOut(sim);
    expect(out.type).toBe('list');
    const feesRow = (out as Extract<typeof out, { type: 'list' }>).sections[0]!.rows.find((r) => r.title === 'Fees & payments')!;

    await send({ replyId: feesRow.id, replyTitle: feesRow.title });
    out = lastOut(sim);
    const firstFaq = (out as Extract<typeof out, { type: 'list' }>).sections[0]!.rows[0]!;
    await send({ replyId: firstFaq.id });
    expect(lastOut(sim).type).toBe('text');

    await send({ unsupported: 'image' });
    expect(JSON.stringify(lastOut(sim))).toContain('only read text');

    const status = await request(app).get('/sim/status').expect(200);
    expect(status.body).toEqual({ contentIsSample: true });

    await request(app).delete(`/sim/conversations/${encodeURIComponent(TEST_PHONE)}`).expect(204);
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    await send({ text: 'hi' });
    expect(JSON.stringify(lastOut(sim))).toContain('Welcome');
  });

  it('the webhook path runs the same conversation logic', async () => {
    const { app, provider } = ctxWithContent();
    const sim = provider as SimulatorProvider;
    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ messages: [{ id: 'wh-a', from: TEST_PHONE_2, text: 'contact' }] }))
      .expect(200);
    await waitFor(() => sim.transcript(TEST_PHONE_2).some((e) => e.direction === 'outbound'));
    expect(JSON.stringify(lastOut(sim, TEST_PHONE_2))).toContain('SAMPLE contact details');
  });

  it('rejects simulator input with more than one kind of content', async () => {
    const { app } = ctxWithContent();
    await request(app).post('/sim/send').send({ from: TEST_PHONE, text: 'x', unsupported: 'image' }).expect(400);
  });
});
