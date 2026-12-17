import { describe, expect, it } from 'vitest';
import { SAMPLE_FOOTER } from '../src/bot/messages.js';
import { validateOutgoing } from '../src/whatsapp/limits.js';
import { botContext, crawl, sampleContent, sampleDb } from './bot-helpers.js';

describe('conversation crawler', () => {
  it('visits every screen; all replies valid; no dead ends; SAMPLE footer everywhere', () => {
    const ctx = botContext(sampleDb());
    const { seen, allReplies, screens, deadEnds, staleTaps } = crawl(ctx);
    expect(staleTaps).toEqual([]);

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
