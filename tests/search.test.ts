import { beforeAll, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { contentWords, editDistance, normalizeText, searchFaqs } from '../src/bot/search.js';
import { botContext, sampleDb } from './bot-helpers.js';

let ctx: BotContext;
beforeAll(() => {
  ctx = botContext(sampleDb());
});

const slugOf = (q: string) => {
  const r = searchFaqs(q, ctx);
  return r.outcome === 'answer' ? r.faq.slug : r.outcome;
};
const suggestions = (q: string) => {
  const r = searchFaqs(q, ctx);
  return r.outcome === 'clarify' ? r.faqs.map((f) => f.slug) : [];
};

describe('text normalisation', () => {
  it('lower-cases, strips punctuation/accents and drops stopwords', () => {
    expect(normalizeText('  Hélló!!  WHAT’s up? ')).toBe('hello whats up');
    expect(contentWords('How much are the school fees?')).toEqual(['fee']);
    expect(contentWords('Buses and uniforms')).toEqual(['transport', 'uniform']); // bus → transport (synonym)
    expect(contentWords('How much is Form One?')).toEqual(['form', '1', 'fee']); // "how much" counts as fee
    expect(contentWords('When does term start?')).toEqual(['term', 'open']); // start → open (synonym)
  });

  it('edit distance handles substitutions and transpositions', () => {
    expect(editDistance('uniform', 'unifrom')).toBe(1);
    expect(editDistance('uniform', 'uniforn')).toBe(1);
    expect(editDistance('uniform', 'unfirom')).toBe(2);
  });
});

describe('direct answers for clear questions', () => {
  it.each([
    ['How much are the school fees?', 'fees-amount'],
    ['how much is tuition', 'fees-amount'],
    ['When are fees due?', 'fees-due'],
    ['when do I pay fees', 'fees-due'],
    ['Where do I pay school fees?', 'fees-pay'],
    ['how can i pay fees', 'fees-pay'],
    ['bank details', 'fees-pay'],
    ['Can I pay in instalments?', 'fees-plans'],
    ['fee balance', 'fees-receipts'],
    ['When does term start?', 'terms-dates'],
    ['What time does school start?', 'day-times'],
    ['uniform shop', 'uniform-shop'],
    ['bus', 'day-transport'],
    ['my child is sick', 'day-absence'],
    ['how do I apply', 'admissions-apply'],
  ])('%s → %s', (q, slug) => {
    expect(slugOf(q)).toBe(slug);
  });
});

describe('overlapping questions never get a guessed answer', () => {
  it('bare "school fees" asks which fee question was meant (clarify)', () => {
    expect(slugOf('school fees')).toBe('clarify');
    expect(suggestions('school fees')).toEqual(expect.arrayContaining(['fees-amount', 'fees-due', 'fees-pay']));
  });

  it('"pay fees" (amount? when? how?) asks rather than guesses', () => {
    expect(slugOf('pay fees')).toBe('clarify');
    expect(suggestions('pay fees')).toEqual(expect.arrayContaining(['fees-pay', 'fees-due']));
  });

  it('"when does school start" could mean term dates or daily hours', () => {
    expect(slugOf('when does school start')).toBe('clarify');
    expect(suggestions('when does school start')).toEqual(expect.arrayContaining(['terms-dates', 'day-times']));
  });

  it('each fee question keeps to its own answer', () => {
    const answers = new Set(['How much are fees', 'When are fees due', 'Where do I pay fees'].map(slugOf));
    expect(answers).toEqual(new Set(['fees-amount', 'fees-due', 'fees-pay']));
  });
});

describe('typos and short words', () => {
  it('a typo in a long word suggests, but never answers directly', () => {
    expect(slugOf('unifrom')).toBe('clarify');
    expect(suggestions('unifrom')).toContain('uniform-list');
  });

  it.each(['bun', 'buy', 'bud', 'fee5', 'tem'])('short word "%s" does not typo-match anything into an answer', (q) => {
    const r = searchFaqs(q, ctx);
    if (r.outcome === 'answer') expect(r.faq.slug).not.toBe('day-transport');
    expect(r.outcome).not.toBe('answer');
  });

  it('unrelated questions find nothing', () => {
    expect(slugOf("what's the weather today")).toBe('none');
    expect(slugOf('asdfgh qwerty')).toBe('none');
    expect(slugOf('')).toBe('none');
  });
});
