import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { readContentFile, DEFAULT_CONTENT_FILE } from '../src/content/load.js';
import { bodyOf, botContext, Conversation, sampleDb } from './bot-helpers.js';

/**
 * Natural-language conversations against the school's REAL content.
 * Every conversation here is completed by TYPING only: no test in this file taps a button or
 * list row (TypedConversation refuses to), proving parents never need the menus.
 */

class TypedConversation extends Conversation {
  override tap(): never {
    throw new Error('Natural-language tests must not tap interactive options');
  }
  /** Sends a message and returns the main reply's text. */
  ask(text: string): string {
    this.say(text);
    return bodyOf(this.last.replies.at(-1));
  }
  get outcome() {
    return this.last.trace.outcome;
  }
  get faqSlug() {
    const id = this.session.state.faqId;
    return this.last.trace.screen === 'faq' ? this.ctx.faqs.find((f) => f.id === id)?.slug : undefined;
  }
}

let ctx: BotContext;
let c: TypedConversation;
beforeAll(() => {
  ctx = botContext(sampleDb(readContentFile(DEFAULT_CONTENT_FILE)));
});
beforeEach(() => {
  c = new TypedConversation(ctx);
});

const PHONE = '0773 862 048';

describe('acceptance: "How much are school fees?" without any menu', () => {
  it('gets a useful clarification that lists the fee answers', () => {
    const body = c.ask('How much are school fees?');
    expect(c.outcome).toBe('search:clarify');
    expect(body).toContain('1. Form 1 fees (2027)');
    expect(body).toContain('2. Primary fees (2027)');
    expect(body).toContain('Reply with a number or a few words');
  });
});

describe('1–4. fees questions', () => {
  it.each(['How much are school fees?', 'How much is school fees?', 'What are the school fees?', 'How much are the fees?', 'fees', 'tuition'])(
    'ambiguous "%s" asks which fees (never guesses)',
    (q) => {
      c.ask(q);
      expect(c.outcome).toBe('search:clarify');
      expect(c.session.state.pending?.length).toBeGreaterThanOrEqual(2);
    },
  );

  it.each([
    'What are the Form 1 fees for 2027?',
    'School fees for Form 1?',
    'How much do I pay for Form One?',
    'What is the cost of enrolling in Form 1?',
    'How much is Form 1 for 2027?',
    'price of form 1',
  ])('Form 1: "%s"', (q) => {
    expect(c.ask(q)).toContain('$360 per term');
    expect(c.faqSlug).toBe('fees-form1');
  });

  it.each(['primary fees', 'How much are the primary school fees?', 'ECD fees', 'school feez for primary'])('Primary: "%s"', (q) => {
    expect(c.ask(q)).toContain('$270 per term');
    expect(c.faqSlug).toBe('fees-primary');
  });
});

describe('5. answering a clarification by typing', () => {
  it.each([
    ['Form 1', 'fees-form1'],
    ['form one', 'fees-form1'],
    ['Primary', 'fees-primary'],
    ['primary school please', 'fees-primary'],
    ['1', 'fees-form1'],
    ['2', 'fees-primary'],
    ['A level', 'fees-other-forms'],
    ['how do I pay', 'fees-how-to-pay'],
  ])('"How much are the fees?" → "%s" → %s', (reply, slug) => {
    c.ask('How much are the fees?');
    c.ask(reply);
    expect(c.faqSlug).toBe(slug);
  });

  it('a different question while a clarification is waiting is answered as a new question', () => {
    c.ask('How much are the fees?');
    expect(c.ask('Where is the school?')).toContain('7004 Chikaka Street');
    expect(c.faqSlug).toBe('campus-all');
  });

  it('a number with no question waiting is not treated as a search', () => {
    c.ask('hi');
    c.ask('2');
    expect(c.outcome).toBe('number');
  });

  it('the clarification expires with the next answer: a later "1" no longer picks from it', () => {
    c.ask('How much are the fees?');
    c.ask('Form 1');
    c.ask('1');
    expect(c.outcome).toBe('number');
  });
});

describe('6–9. enrolment, campuses, uniform, transport', () => {
  it.each([
    ['How can I enrol my child?', 'enrol-how'],
    ['how do i enrol', 'enrol-how'],
    ['What do I need to enrol for Form 1?', 'enrol-form1'],
    ['birth certificate', 'enrol-form1'],
    ['Where is the school?', 'campus-all'],
    ['Where is the primary school?', 'campus-primary'],
    ['where are you located', 'campus-all'],
    ['Where is the ZJC campus?', 'campus-zjc'],
    ['Where is the Form 2 campus?', 'campus-zjc'],
    ['How much is the uniform?', 'uniform-price'],
    ['uniform colours', 'uniform-look'],
    ['Does the school provide transport?', 'life-transport'],
    ['is there a school bus', 'life-transport'],
  ])('"%s" → %s', (q, slug) => {
    c.ask(q);
    expect(c.faqSlug).toBe(slug);
  });

  it('"What is the school uniform?" asks prices or appearance, and "2" answers it', () => {
    c.ask('What is the school uniform?');
    expect(c.outcome).toBe('search:clarify');
    expect(c.ask('2')).toContain('Maroon blazer');
  });
});

describe('10. unavailable information is answered honestly', () => {
  it('term dates: the school has not confirmed them, so the bot says so and gives the number', () => {
    const body = c.ask('What are the term dates?');
    expect(c.faqSlug).toBe('life-term-dates');
    expect(body).toContain('not yet available on WhatsApp');
    expect(body).toContain(PHONE);
  });

  it.each(['Who is the headmaster?', 'Do you sell textbooks?'])(
    '"%s" → honest "no confirmed information" with the school number',
    (q) => {
      const body = c.ask(q);
      expect(c.outcome).toBe('none');
      expect(body).toBe(
        `I don't currently have confirmed information about that on WhatsApp. Please contact the school on ${PHONE} (calls and WhatsApp) for assistance.`,
      );
    },
  );

  it('one matching keyword cannot answer a different question: it asks instead', () => {
    c.ask('What is the pass rate for O level?');
    expect(c.outcome).not.toBe('search:answer');
  });

  it('"Form 1 campus" is ambiguous in the content (the Senior Campus is "Campus 1"), so it asks', () => {
    const body = c.ask('Where is the Form 1 campus?');
    expect(c.outcome).toBe('search:clarify');
    expect(body).toContain('ZJC Campus: Form 1–2');
  });

  it('"How do I contact the school?" gives the contact details', () => {
    const body = c.ask('How do I contact the school?');
    expect(c.last.trace.screen).toBe('contact');
    expect(body).toContain(PHONE);
    expect(body).toContain('eduvestlearning@gmail.com');
  });
});

describe('11. misspellings and other phrasing', () => {
  it.each([
    ['how much does form one cost', 'fees-form1'],
    ['school feez for form 1', 'fees-form1'],
    ['unifrom price', 'uniform-price'],
    ['adress', 'campus-all'],
    ['trasport', 'life-transport'],
    ['enroll my child', 'enrol-how'],
    ['Can I pay with ecocash?', 'fees-how-to-pay'],
    ['discount for twins', 'fees-discount'],
  ])('"%s" → %s', (q, slug) => {
    c.ask(q);
    expect(c.faqSlug).toBe(slug);
  });
});

describe('12. unrelated questions never produce a misleading answer', () => {
  it.each(["what's the weather today", 'who won the football', 'asdf qwerty', 'tell me a joke', 'bun'])('"%s" → none', (q) => {
    c.ask(q);
    expect(c.outcome).toBe('none');
  });
});

describe('13–14. context, follow-ups and returning to a topic', () => {
  it('"and for primary?" after Form 1 fees means primary FEES', () => {
    c.ask('How much is Form 1?');
    expect(c.faqSlug).toBe('fees-form1');
    expect(c.ask('and for primary?')).toContain('$270 per term');
    expect(c.faqSlug).toBe('fees-primary');
  });

  it('"Primary" on its own, with no context, asks which primary information', () => {
    c.ask('Primary');
    expect(c.outcome).toBe('search:clarify');
  });

  it('fees → clarify → primary → "And what about uniforms?" → uniforms, without restarting', () => {
    c.ask('How much are the fees?');
    c.ask('Primary');
    expect(c.faqSlug).toBe('fees-primary');
    c.ask('And what about uniforms?');
    expect(c.last.trace.screen).toBe('clarify');
    expect(c.ask('how much is it')).toBeTruthy();
    c.ask('uniform prices');
    expect(c.faqSlug).toBe('uniform-price');
  });

  it('returns to a previous topic after moving on', () => {
    c.ask('Form 1 fees');
    c.ask('Where is the primary school?');
    expect(c.faqSlug).toBe('campus-primary');
    c.ask('Is there a bus?');
    expect(c.faqSlug).toBe('life-transport');
    expect(c.ask('Form 1 fees again please')).toContain('$360 per term');
  });

  it('a strong new question ignores the previous topic', () => {
    c.ask('How much is Form 1?');
    c.ask('where is the school');
    expect(c.faqSlug).toBe('campus-all');
  });

  it('the welcome is shown once, not after every answer', () => {
    c.ask('hi');
    c.ask('Form 1 fees');
    expect(c.last.replies).toHaveLength(1);
    expect(c.ask('hello')).toContain('Hello again');
  });

  it('context is only FAQ IDs and the topic — never message text', () => {
    c.ask('How much are the fees for my daughter Rudo?');
    const state = JSON.stringify(c.session.state);
    expect(state).not.toMatch(/Rudo|daughter/i);
    expect(state).not.toContain('How much');
    expect(c.session.state.pending?.every((n) => Number.isInteger(n))).toBe(true);
  });

  it('after the session expires, a follow-up has no context', () => {
    c.ask('How much is Form 1?');
    c.expire();
    c.ask('and for primary?');
    expect(c.outcome).not.toBe('search:answer');
  });
});

describe('15. student records stay separate from FAQs', () => {
  it.each(["my child's results", 'My son’s report card', 'our daughter attendance', 'my fee balance', "my child's exam marks"])(
    '"%s" → coming-soon notice, never an FAQ',
    (q) => {
      const body = c.ask(q);
      expect(c.last.trace.screen).toBe('students');
      expect(body).toContain('coming soon');
    },
  );

  it('"my child\'s results" does not retrieve sport', () => {
    c.ask("my child's results");
    expect(c.faqSlug).toBeUndefined();
    expect(bodyOf(c.last.replies.at(-1))).not.toContain('sporting');
  });

  it('records requests do not use or change the conversation context as authorization', () => {
    c.ask('Form 1 fees');
    const before = c.session.state;
    c.ask("my child's results");
    expect(c.session.state).not.toHaveProperty('pending');
    expect(Object.keys(c.session.state).sort()).toEqual(['greeted', 'misses', 'options', 'screen', 'v']);
    expect(before.faqId).toBeDefined();
  });

  it('general questions that mention grades still search normally', () => {
    c.ask('Do you have Grade 1 at the primary school?');
    expect(c.last.trace.screen).not.toBe('students');
  });
});
