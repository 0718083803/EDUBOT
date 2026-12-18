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

  it.each(['Who is the school chaplain?', 'Do you sell textbooks?'])(
    '"%s" → honest "no confirmed information" with the school number',
    (q) => {
      const body = c.ask(q);
      expect(c.outcome).toBe('none');
      expect(body).toBe(
        `I don't currently have confirmed information about that on WhatsApp. Please contact the school on ${PHONE} (calls and WhatsApp) for assistance.`,
      );
    },
  );

  it('one matching keyword cannot answer a different question', () => {
    c.ask('What is the pass rate for O level?');
    expect(c.faqSlug).toBe('about-results'); // the newsletter's pass rates, not "Classes we offer"
    c.ask('Which O level subjects have the best marks?');
    expect(c.outcome).not.toBe('search:answer');
  });

  it('"Form 1 campus" is the ZJC Campus (not "Campus 1", which is the Senior Campus)', () => {
    c.ask('Where is the Form 1 campus?');
    expect(c.faqSlug).toBe('campus-zjc');
    c.ask('Where is campus 1?');
    expect(c.faqSlug).toBe('campus-senior');
  });

  it('a "who" question gets the person, not the place: principal of campus 1', () => {
    c.ask('who is the principal of campus 1');
    expect(c.faqSlug).toBe('taught-principal-main-campus');
    c.ask('who is the principal of the senior campus');
    expect(c.faqSlug).toBe('taught-principal-main-campus');
  });

  it('every name of a campus finds the same answer', () => {
    for (const q of ['where is campus 1', 'where is the main campus', 'where is the senior campus']) {
      c.ask(q);
      expect(c.faqSlug).toBe('campus-senior');
    }
    for (const q of ['where is campus 2', 'where is the junior campus', 'where is the zjc campus']) {
      c.ask(q);
      expect(c.faqSlug).toBe('campus-zjc');
    }
    for (const q of ['where is campus 3', 'where is the primary campus']) {
      c.ask(q);
      expect(c.faqSlug).toBe('campus-primary');
    }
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

  it('context cannot override an explicit question: after uniform prices, "How much are the fees?" still asks', () => {
    c.ask('How much are uniforms?');
    expect(c.faqSlug).toBe('uniform-price');
    const body = c.ask('How much are the fees?');
    expect(c.outcome).toBe('search:clarify');
    expect(body).toContain('1. Form 1 fees (2027)');
    expect(body).not.toContain('Uniform');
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
    c.ask('How much are the fees for my daughter?');
    expect(c.outcome).toBe('search:clarify');
    expect(c.session.state.pending?.every((n) => Number.isInteger(n))).toBe(true);
    c.ask('Rudo is in Form 1, how much are her fees?');
    const state = JSON.stringify(c.session.state);
    expect(state).not.toMatch(/Rudo|daughter/i);
    expect(state).not.toContain('How much');
  });

  it('after the session expires, a waiting clarification is forgotten: "1" picks nothing', () => {
    c.ask('How much are the fees?');
    c.expire();
    c.ask('1');
    expect(c.outcome).toBe('number');
    expect(c.last.replies).toHaveLength(2); // new conversation → welcome line first
    expect(bodyOf(c.last.replies[0])).toContain("I'm EDUBOT");
  });

  it('a returning parent within the session is not welcomed again; after expiry they are', () => {
    c.ask('hi');
    c.ask('Form 1 fees');
    expect(c.ask('hi')).toContain('Hello again');
    c.expire();
    expect(c.ask('hi')).toContain("Welcome to EduVest. I'm EDUBOT");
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

describe('quality review: search accuracy on the real knowledge base', () => {
  const kind = (q: string) => {
    c.ask(q);
    if (c.outcome === 'search:clarify') return `clarify:${(c.session.state.pending ?? []).map((id) => ctx.faqs.find((f) => f.id === id)!.slug).join(',')}`;
    return c.outcome === 'none' ? 'none' : `answer:${c.faqSlug}`;
  };

  it.each([
    // [question, expected behaviour] — "none" = honest "no confirmed information" + school number
    ['How much are school fees?', 'clarify:fees-form1,fees-primary,fees-other-forms,fees-how-to-pay'],
    ['What is the O Level pass rate?', 'answer:about-results'], // from the end-of-2026 newsletter
    ['Which O Level classes do you offer?', 'answer:about-levels'],
    ['How much does Form 1 cost?', 'answer:fees-form1'],
    ['Where is the Form 1 campus?', 'answer:campus-zjc'], // not "Campus 1" (the Senior Campus)
    ['Can I pay school fees using EcoCash?', 'answer:fees-how-to-pay'],
    ['How much are primary school fees?', 'answer:fees-primary'],
    ['What are the boarding arrangements?', 'none'], // boarding is unconfirmed either way
    ['Who is the headmaster?', 'answer:taught-principal-main-campus'], // approved tester answer
    ['Who is the school chaplain?', 'none'],
    ['When does the next term start?', 'answer:life-term-dates'],
    ['How much are uniforms?', 'answer:uniform-price'],
    ['Where can I get the school uniform?', 'clarify:uniform-price,uniform-look'], // shop location is a gap
    ["What is the school's motto?", 'answer:about-values'],
    ['What facilities are available?', 'answer:life-facilities'],
  ])('%s → %s', (q, expected) => {
    expect(kind(q)).toBe(expected);
  });

  it('the fee clarification lists only fee answers, never uniform prices', () => {
    const body = c.ask('How much are school fees?');
    expect(body).not.toContain('Uniform');
  });
});

describe('quality review: keyword overlap never produces a confident wrong answer', () => {
  it.each([
    'How much is a loaf of bread?',
    'How much does the headmaster earn?',
    'Is the school van for sale?',
    'What is the price of petrol?',
    'Is the primary school hiring teachers?',
    'uniform for teachers',
    'Form 7',
    'Is there a school nurse?',
    'How much is a bus ticket to Bulawayo?',
    'Can I pay with bitcoin?',
    'Can my child play football?',
    'What is the school WiFi password?',
    'Do you have a swimming pool?',
  ])('"%s" → honest fallback', (q) => {
    c.ask(q);
    expect(c.outcome).toBe('none');
  });

  it('a mixed question that matches several answers asks, never answers', () => {
    c.ask('How many learners are in Form 1?');
    expect(c.outcome).not.toBe('search:answer');
  });

  it.each(["my child's fees balance", "my son's ZIMSEC results"])('"%s" → student records notice', (q) => {
    c.ask(q);
    expect(c.last.trace.screen).toBe('students');
  });

  it('the school\'s general ZIMSEC results are school information, not a child\'s record', () => {
    c.ask('What are the ZIMSEC results?');
    expect(c.faqSlug).toBe('about-results');
  });
});

describe('18. misspellings and texting shorthand', () => {
  it.each([
    ['Hw many campuses does it hv', 'campus-all'],
    ['wat r the fees for form 1', 'fees-form1'],
    ['how mch is form 1', 'fees-form1'],
    ['registration fee for frm 1', 'fees-form1'],
    ['whr is the skul', 'campus-all'],
    ['wen does skul open', 'life-term-dates'],
    ['do you have transprt', 'life-transport'],
    ['is ther a sibbling discount', 'fees-discount'],
    ['how do i enrol my chld', 'enrol-how'],
    ['what is the scince levy', 'fees-science-levy'],
    ['how much is the unifrom', 'uniform-price'],
  ])('"%s" → %s', (q, slug) => {
    c.ask(q);
    expect(c.faqSlug).toBe(slug);
  });

  it('a misspelling gets the same reply as the correct spelling', () => {
    c.ask('how much are the tuition fees');
    const correct = c.outcome;
    c.ask('how much are the tution fees');
    expect(c.outcome).toBe(correct);
    c.ask('were is the primery school');
    const typo = c.outcome;
    c.ask('where is the primary school');
    expect(typo).toBe(c.outcome);
  });

  it.each(['Do you sell books?', 'Do you have a swimming pool?', 'can my child play football'])(
    'spelling correction never invents a match: "%s" → honest fallback',
    (q) => {
      c.ask(q);
      expect(c.outcome).toBe('none');
    },
  );
});

describe('16. campuses: how many, and other spellings', () => {
  it.each(['How many campuses do you have?', 'how many compasses do you have', 'How many branches do you have?', 'how many campas'])(
    '"%s" → the 3-campus answer',
    (q) => {
      const reply = c.ask(q);
      expect(c.faqSlug).toBe('campus-all');
      expect(reply).toContain('We have 3 campuses');
      for (const campus of ['Senior Campus', 'ZJC Campus', 'Glen View']) expect(reply).toContain(campus);
    },
  );
});

describe('17. several questions in one message', () => {
  it('answers each question, in the order asked', () => {
    const reply = c.ask('How much are form 1 fees and where is the school?');
    expect(c.outcome).toBe('search:several');
    expect(reply.indexOf('How much is Form 1 for 2027?')).toBeGreaterThanOrEqual(0);
    expect(reply.indexOf('Where is the school?')).toBeGreaterThan(reply.indexOf('How much is Form 1 for 2027?'));
    expect(reply).not.toContain("don't currently have");
  });

  it.each([
    ['where is the school and do you offer transport', ['campus-all', 'life-transport']],
    ['How much is the uniform? When does school open?', ['uniform-price', 'life-term-dates']],
    ['Do you offer transport and boarding?', ['life-transport', 'life-boarding']],
    ['form 1 fees. how do i pay', ['fees-form1', 'fees-how-to-pay']],
  ])('"%s" → both answers', (q, slugs) => {
    const reply = c.ask(q);
    expect(c.outcome).toBe('search:several');
    for (const slug of slugs) expect(reply).toContain(ctx.faqs.find((f) => f.slug === slug)!.question);
  });

  it('answers at most three and says honestly that the rest was not answered', () => {
    const reply = c.ask('where is the school? also how do i enrol? and is there a sibling discount? and boarding?');
    expect(reply.match(/— — —/g)?.length).toBe(3); // 3 answers + the closing note
    expect(reply).toContain("I don't have confirmed information about the rest of your message");
    expect(reply).toContain(PHONE);
  });

  it('one answerable part + one unknown: answers what it can and says what it cannot', () => {
    const reply = c.ask('do you have a swimming pool and where is the school');
    expect(reply).toContain('We have 3 campuses');
    expect(reply).toContain("I don't have confirmed information about the rest of your message");
  });

  it.each([
    ['Bindura road and chirundu', 'campus-zjc'],
    ['what are your school hours and term dates', 'life-term-dates'],
    ['hi and how much is form 1', 'fees-form1'],
  ])('one question that contains "and" stays one answer: "%s"', (q, slug) => {
    c.ask(q);
    expect(c.outcome).not.toBe('search:several');
    expect(c.faqSlug).toBe(slug);
  });

  it('a follow-up after several answers uses the LAST topic answered', () => {
    c.ask('Where is the school and how much are form 1 fees?');
    c.ask('and for primary?');
    expect(c.faqSlug).toBe('fees-primary');
  });

  it('unrelated multi-part messages still fall back honestly', () => {
    const reply = c.ask('what is the weather and who won the football');
    expect(c.outcome).toBe('none');
    expect(reply).toContain("don't currently have confirmed information");
  });
});
