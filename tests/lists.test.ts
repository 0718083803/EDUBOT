import { beforeAll, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { listItems } from '../src/bot/lists.js';
import { DEFAULT_CONTENT_FILE, readContentFile } from '../src/content/load.js';
import { validateOutgoing } from '../src/whatsapp/limits.js';
import { bodyOf, botContext, Conversation, sampleDb } from './bot-helpers.js';

/**
 * Price lists inside answers (src/bot/lists.ts), with the school's real content: one item or one
 * group when that's what was asked, follow-ups to the previous answer, and "all routes".
 * The questions are the ones a parent typed on WhatsApp (2026-12-19).
 */

let ctx: BotContext;
beforeAll(() => {
  ctx = botContext(sampleDb(readContentFile(DEFAULT_CONTENT_FILE)));
});

const reply = (c: Conversation, q: string) => {
  const out = c.say(q);
  for (const r of out.replies) expect(validateOutgoing(r)).toEqual([]);
  return out.replies.map(bodyOf).join('\n');
};
const faq = (slug: string) => ctx.faqs.find((f) => f.slug === slug)!;

describe('reading lists in answers', () => {
  it('finds the uniform items (two sets, girls, boys) and the 22 routes', () => {
    const uniform = listItems(faq('uniform-price').answer);
    expect(uniform.filter((i) => i.group === "Girls' items")).toHaveLength(13);
    expect(uniform.filter((i) => i.group === "Boys' items")).toHaveLength(13);
    const routes = ['transport-routes-1-8', 'transport-routes-9-15', 'transport-routes-16-22'].flatMap((s) => listItems(faq(s).answer));
    expect(routes).toHaveLength(22);
    expect(routes.map((r) => r.number)).toEqual(Array.from({ length: 22 }, (_, i) => String(i + 1)));
  });

  it('answers without a list are left alone', () => {
    expect(listItems(faq('life-transport').answer)).toEqual([]);
  });
});

describe('one item, not the whole list', () => {
  it('"how much a blazers" → only the blazer lines', () => {
    const r = reply(new Conversation(ctx), 'how much a blazers');
    expect(r).toContain('Blazer $35');
    expect(r).not.toMatch(/Jersey|Satchel|Skirt|Trousers/);
  });

  it('"Give me a list of boys uniform and prices" → only the boys\' items', () => {
    const r = reply(new Conversation(ctx), 'Give me a list of boys uniform and prices');
    expect(r).toContain("Boys' items:");
    expect(r).toContain('Trousers x2 $24');
    expect(r).not.toMatch(/Skirt|Girls/);
  });

  it('"price of a tie" with no other context → the tie lines', () => {
    const r = reply(new Conversation(ctx), 'price of a tie');
    expect(r).toContain('Tie $7');
    expect(r).not.toMatch(/Blazer|Jersey/);
  });

  it('"how much is transport to budiriro" → routes 4 and 5 only', () => {
    const r = reply(new Conversation(ctx), 'how much is transport to budiriro');
    expect(r).toContain('4: Budiriro 1, 2, 3 — $50');
    expect(r).toContain('5: Budiriro 4, 5, Cabs and Churu Farm — $60');
    expect(r).not.toMatch(/Fidelity|Glen Norah/);
  });

  it('"route 15" → Aspindale only', () => {
    const r = reply(new Conversation(ctx), 'how much is route 15');
    expect(r).toContain('15: Aspindale — $50');
    expect(r).not.toMatch(/Houghton|Kambuzuma/);
  });

  it('asking for the full list still gives the full answer', () => {
    const r = reply(new Conversation(ctx), 'full uniform price list');
    expect(r).toMatch(/Skirt[\s\S]*Trousers/);
  });
});

describe('follow-up questions', () => {
  it('uniform list, then "I want boys items only", then "and the girls?"', () => {
    const c = new Conversation(ctx);
    expect(reply(c, 'How much is the school uniform?')).toMatch(/Skirt[\s\S]*Trousers/);
    const boys = reply(c, 'I want boys items only');
    expect(boys).toContain('Trousers x2 $24');
    expect(boys).not.toMatch(/Skirt/);
    const girls = reply(c, 'what about girls');
    expect(girls).toContain('Skirt $22');
    expect(girls).not.toMatch(/Trousers/);
  });

  it('a new, unrelated question after a list is answered normally', () => {
    const c = new Conversation(ctx);
    reply(c, 'How much is the school uniform?');
    expect(c.say('Do you offer transport?').trace.outcome).toBe('search:answer');
  });
});

describe('the whole route list', () => {
  it('"give me all routes and prices" → all 22 routes in one reply', () => {
    const r = reply(new Conversation(ctx), 'give me all routes and prices');
    for (const line of ['1: Glen Norah A Chitubu', '8: Ushewekunze', '15: Aspindale', '22: Highfields — $45']) expect(r).toContain(line);
  });
});
