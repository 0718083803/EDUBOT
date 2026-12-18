import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { RATE_LIMIT_NOTICE, RateLimiter } from '../src/bot/rateLimit.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { makeTestContext, TEST_PHONE, TEST_PHONE_2 } from './helpers.js';

describe('RateLimiter', () => {
  it('allows the limit, notifies once, then drops until the minute passes', () => {
    const rl = new RateLimiter(3);
    const t0 = 1_000_000;
    expect([0, 1, 2].map((i) => rl.check('a', t0 + i))).toEqual(['allow', 'allow', 'allow']);
    expect(rl.check('a', t0 + 3)).toBe('notify');
    expect(rl.check('a', t0 + 4)).toBe('drop');
    expect(rl.check('b', t0 + 5)).toBe('allow'); // other phones unaffected
    expect(rl.check('a', t0 + 61_000)).toBe('allow');
  });

  it('caps memory by evicting the least recently seen phones', () => {
    const rl = new RateLimiter(1, 60_000, 2);
    rl.check('a', 0);
    rl.check('a', 1); // a is over the limit
    rl.check('b', 2);
    rl.check('c', 3); // evicts a
    expect(rl.check('a', 4)).toBe('allow');
  });
});

describe('rate limit in the pipeline', () => {
  it('a flooding phone gets one notice, then silence; others are still answered', async () => {
    const t = makeTestContext({ RATE_LIMIT_PER_MINUTE: '3' });
    const deps = {
      db: t.db,
      provider: t.provider,
      logger: t.logger,
      schoolName: 'EduVest',
      phoneHashSecret: t.config.PHONE_HASH_SECRET,
      retentionDays: 90,
      limiter: new RateLimiter(3),
    };
    const results = [];
    for (let i = 0; i < 6; i++) {
      results.push(await handleIncoming(deps, { id: `f${i}`, from: TEST_PHONE, timestamp: '', type: 'text', text: 'hi' }));
    }
    expect(results.map((r) => r.limited ?? 'ok')).toEqual(['ok', 'ok', 'ok', 'notify', 'drop', 'drop']);
    const sim = t.provider as SimulatorProvider;
    const outbound = sim.transcript(TEST_PHONE).filter((e) => e.direction === 'outbound');
    expect(JSON.stringify(outbound.at(-1))).toContain(RATE_LIMIT_NOTICE.slice(0, 30));
    const other = await handleIncoming(deps, { id: 'o1', from: TEST_PHONE_2, timestamp: '', type: 'text', text: 'hi' });
    expect(other.limited).toBeUndefined();
    expect(t.output.text).not.toContain('263770000001');
  });
});
