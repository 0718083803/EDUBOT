import { describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { SAMPLE_FOOTER } from '../src/bot/messages.js';
import { routeMessage } from '../src/bot/router.js';
import type { LoadedSession } from '../src/bot/session.js';
import { freshState } from '../src/bot/session.js';
import { validateOutgoing } from '../src/whatsapp/limits.js';
import type { OutgoingMessage } from '../src/whatsapp/types.js';
import { botContext, sampleContent, sampleDb } from './bot-helpers.js';
import { TEST_PHONE } from './helpers.js';

/**
 * Starts at the main menu and taps EVERY option on EVERY reachable screen (breadth-first,
 * de-duplicated by screen signature). Every reply must be within WhatsApp limits, every
 * screen must lead back to the main menu, and the SAMPLE warning must be on every reply
 * exactly when sample content is loaded.
 */
function crawl(ctx: BotContext) {
  let n = 0;
  const route = (session: LoadedSession, replyId: string) =>
    routeMessage({
      message: { id: `c${n++}`, from: TEST_PHONE, timestamp: '2026-12-17T00:00:00Z', type: 'interactive', replyId },
      session,
      content: ctx,
    });

  const start = routeMessage({
    message: { id: 'start', from: TEST_PHONE, timestamp: '2026-12-17T00:00:00Z', type: 'text', text: 'hi' },
    session: { state: freshState(), isNew: true },
    content: ctx,
  });

  const seen = new Set<string>();
  const queue = [start];
  const allReplies: OutgoingMessage[] = [];
  const screens = new Set<string>();
  const deadEnds: string[] = [];

  while (queue.length) {
    const current = queue.shift()!;
    allReplies.push(...current.replies);
    screens.add(current.state.screen);
    const key = JSON.stringify([current.state.screen, current.state.categoryId, current.state.faqId, current.state.page, current.state.options]);
    if (seen.has(key)) continue;
    seen.add(key);

    if (current.state.options.length === 0) deadEnds.push(current.state.screen);
    const reachesMenu = current.state.options.some((o) => o.id === 'menu') || current.state.screen === 'menu';
    if (!reachesMenu) deadEnds.push(`${current.state.screen} (no Main menu)`);

    for (const opt of current.state.options) {
      const next = route({ state: current.state, isNew: false }, opt.id);
      expect(next.trace.outcome, `tap ${opt.id} on ${current.state.screen}`).not.toBe('menu:stale');
      queue.push(next);
    }
  }
  return { seen, allReplies, screens, deadEnds };
}

describe('conversation crawler', () => {
  it('visits every screen; all replies valid; no dead ends; SAMPLE footer everywhere', () => {
    const ctx = botContext(sampleDb());
    const { seen, allReplies, screens, deadEnds } = crawl(ctx);

    expect(seen.size).toBeGreaterThan(ctx.faqs.length); // every FAQ answer was reached
    expect([...screens]).toEqual(expect.arrayContaining(['menu', 'category', 'faq', 'contact', 'students', 'help']));
    expect(deadEnds).toEqual([]);

    for (const reply of allReplies) {
      expect(validateOutgoing(reply), JSON.stringify(reply).slice(0, 200)).toEqual([]);
      if (reply.type === 'text') expect(reply.text).toContain(SAMPLE_FOOTER);
      else expect(reply).toMatchObject({ footer: SAMPLE_FOOTER });
    }

    // Every FAQ answer screen was reached.
    const answered = new Set(allReplies.flatMap((r) => (r.type === 'buttons' ? [r.body] : [])));
    for (const faq of ctx.faqs) expect([...answered].some((b) => b.includes(faq.question))).toBe(true);
  });

  it('with official (non-sample) content, no reply carries a SAMPLE marker', () => {
    const content = sampleContent();
    // Build a clean "official" version of the sample file for this check.
    const official = JSON.parse(
      JSON.stringify(content)
        .replace(/\(sample[^)]*\)/gi, '')
        .replace(/Sample (text|process|list|policy|rules|dates|address|figures|times)[.:]?/g, '')
        .replace(/\+263 00 000 0000/g, '')
        .replace(/office@eduvest\.example/g, '')
        .replace(/https:\/\/eduvest\.example/g, '')
        .replace(/1 Sample Road, Sampletown/g, '1 School Road')
        .replace(/sample/gi, 'specimen'),
    );
    official.sample = false;
    const { allReplies, deadEnds } = crawl(botContext(sampleDb(official)));
    expect(deadEnds).toEqual([]);
    for (const reply of allReplies) {
      expect(validateOutgoing(reply)).toEqual([]);
      expect(JSON.stringify(reply)).not.toMatch(/SAMPLE/);
    }
  });
});
