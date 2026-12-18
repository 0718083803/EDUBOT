import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { createProvider } from '../src/whatsapp/index.js';
import { MetaCloudProvider } from '../src/whatsapp/metaCloud.js';
import type { WhatsAppProvider } from '../src/whatsapp/provider.js';
import { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { TEST_PHONE } from './helpers.js';

const raw = (obj: unknown) => ({ rawBody: Buffer.from(JSON.stringify(obj)), headers: {} });

describe('provider selection', () => {
  it('creates the provider named in config', () => {
    expect(createProvider(loadConfig({ WHATSAPP_PROVIDER: 'simulator' }))).toBeInstanceOf(SimulatorProvider);
    expect(createProvider(loadConfig({ WHATSAPP_PROVIDER: 'meta' }))).toBeInstanceOf(MetaCloudProvider);
  });
});

describe('SimulatorProvider implements WhatsAppProvider', () => {
  const provider: WhatsAppProvider = new SimulatorProvider();

  it('send() records the message and returns a message id', async () => {
    const sim = new SimulatorProvider();
    const { messageId } = await sim.send({ to: TEST_PHONE, type: 'text', text: 'hi' });
    expect(messageId).toMatch(/^sim-out-/);
    expect(sim.transcript(TEST_PHONE)).toHaveLength(1);
    sim.clear(TEST_PHONE);
    expect(sim.transcript(TEST_PHONE)).toHaveLength(0);
  });

  it('parseWebhook() maps text and interactive replies to IncomingMessage', () => {
    const parsed = provider.parseWebhook(
      raw({ messages: [{ from: TEST_PHONE, text: 'Hello' }, { from: '+263 77 000 0002', replyId: 'menu.fees', replyTitle: 'Fees' }] }),
    );
    expect(parsed.statuses).toEqual([]);
    expect(parsed.messages[0]).toMatchObject({ from: TEST_PHONE, type: 'text', text: 'Hello' });
    expect(parsed.messages[1]).toMatchObject({ from: '+263770000002', type: 'interactive', replyId: 'menu.fees' });
    expect(parsed.messages[0]?.id).not.toBe(parsed.messages[1]?.id);
  });

  it.each([
    ['not json', '{'],
    ['no messages', JSON.stringify({ messages: [] })],
    ['bad phone', JSON.stringify({ messages: [{ from: '0770000001', text: 'x' }] })],
    ['text and replyId', JSON.stringify({ messages: [{ from: TEST_PHONE, text: 'x', replyId: 'y' }] })],
  ])('parseWebhook() rejects invalid input: %s', (_label, body) => {
    expect(() => provider.parseWebhook({ rawBody: Buffer.from(body), headers: {} })).toThrow(AppError);
  });

  it('caps transcripts per phone', async () => {
    const sim = new SimulatorProvider();
    for (let i = 0; i < 210; i++) await sim.send({ to: TEST_PHONE, type: 'text', text: String(i) });
    expect(sim.transcript(TEST_PHONE)).toHaveLength(200);
  });
});
