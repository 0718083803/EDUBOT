import { beforeEach, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { NO_CONTACT_DETAILS, SAMPLE_CONTACT_WARNING } from '../src/bot/flows/contact.js';
import { privacyText } from '../src/bot/flows/info.js';
import { SAMPLE_FOOTER } from '../src/bot/messages.js';
import { STALE_OPTION_NOTICE } from '../src/bot/router.js';
import { bodyOf, botContext, Conversation, faqIdBySlug, optionIds, sampleDb } from './bot-helpers.js';

let ctx: BotContext;
let c: Conversation;
beforeEach(() => {
  ctx = botContext(sampleDb());
  c = new Conversation(ctx);
});

/** The main reply (a new conversation may get a one-line welcome before it). */
const reply = () => c.last.replies.at(-1);

describe('welcome and optional topic menu', () => {
  it('greets a new conversation with a text welcome, not a menu', () => {
    c.say('hi');
    expect(c.last.trace.screen).toBe('welcome');
    expect(c.last.replies).toHaveLength(1);
    expect(reply()!.type).toBe('text');
    expect(bodyOf(reply())).toContain("Welcome to EduVest. I'm EDUBOT, the school's information assistant.");
    expect(bodyOf(reply())).toContain('How can I help you?');
  });

  it('greets only once per session', () => {
    c.say('hello');
    c.say('hello');
    expect(bodyOf(reply())).not.toContain('Welcome');
    expect(bodyOf(reply())).toContain('Hello again');
  });

  it('greets again after the session expires', () => {
    c.say('hi');
    c.expire();
    c.say('hi');
    expect(bodyOf(reply())).toContain('Welcome');
  });

  it.each(['Hi', 'HELLO!', 'good morning', 'mhoro'])('"%s" gets the welcome', (t) => {
    c.say(t);
    expect(c.last.trace.screen).toBe('welcome');
  });

  it.each(['Menu', '0', 'topics'])('"%s" shows the optional topic list', (t) => {
    c.say(t);
    expect(c.last.trace.screen).toBe('menu');
    const ids = optionIds(reply());
    expect(ids).toEqual(expect.arrayContaining(['contact', 'students:soon', 'help']));
    expect(ids.filter((i) => i.startsWith('cat:'))).toHaveLength(ctx.categories.length);
  });

  it('a conversation that opens with a question gets the answer, with the welcome line once above it', () => {
    c.say('how much are school fees');
    expect(c.last.replies).toHaveLength(2);
    expect(bodyOf(c.last.replies[0])).toContain("I'm EDUBOT");
    expect(c.last.trace.outcome).toBe('search:answer');
    c.say('uniform shop');
    expect(c.last.replies).toHaveLength(1);
  });
});

describe('browsing topics (optional shortcut)', () => {
  it('menu → topic → answer as plain text; menu reachable by typing', () => {
    c.say('menu');
    c.tapTitle('Fees & payments');
    expect(c.last.trace.screen).toBe('category');
    expect(bodyOf(reply())).toContain('*Fees & payments*');
    c.tapTitle('Fee amounts');
    expect(c.last.trace.screen).toBe('faq');
    expect(reply()!.type).toBe('text');
    expect(bodyOf(reply())).toContain('*How much are the school fees?*');
    expect(optionIds(reply())).toEqual([]);
    c.say('menu');
    expect(c.last.trace.screen).toBe('menu');
  });

  it('typing an option title works like tapping it', () => {
    c.say('menu');
    c.say('fees & payments');
    expect(c.last.trace.screen).toBe('category');
    c.say('fee amounts');
    expect(c.last.trace.screen).toBe('faq');
  });

  it('"back" goes answer → topic → menu', () => {
    c.say('menu');
    c.tapTitle('Term dates');
    c.tapTitle('Exam periods');
    c.say('back');
    expect(c.last.trace.screen).toBe('category');
    c.say('back');
    expect(c.last.trace.screen).toBe('menu');
  });

  it('typed questions answer directly or clarify; a clarification can still be tapped', () => {
    c.say('how much are school fees');
    expect(c.last.trace.outcome).toBe('search:answer');
    c.say('school fees');
    expect(c.last.trace.outcome).toBe('search:clarify');
    expect(c.last.trace.screen).toBe('clarify');
    c.tap(c.session.state.options[0]!.id);
    expect(c.last.trace.screen).toBe('faq');
  });

  it('pages long topics with "More questions…"', () => {
    const extra = { ...ctx, faqs: [...ctx.faqs] };
    const catId = ctx.categories[0]!.id;
    for (let i = 0; i < 12; i++) {
      extra.faqs.push({ id: 9000 + i, slug: `x${i}`, categoryId: catId, title: `Extra ${i}`, question: `Extra question ${i}?`, answer: 'a', keywords: [] });
    }
    const conv = new Conversation(extra);
    conv.say('menu');
    conv.tap(`cat:${catId}`);
    const ids = optionIds(conv.last.replies.at(-1));
    expect(ids).toHaveLength(10);
    expect(ids).toContain(`cat:${catId}:p2`);
    conv.tap(`cat:${catId}:p2`);
    expect(bodyOf(conv.last.replies[0])).toContain('page 2 of');
    conv.say('back');
    expect(conv.session.state.page).toBe(1);
  });

  it('more than 7 topics adds a "More topics…" row', () => {
    const many = { ...ctx, categories: [...ctx.categories] };
    for (let i = 0; i < 5; i++) many.categories.push({ id: 8000 + i, slug: `t${i}`, title: `Topic ${i}`, description: null });
    const conv = new Conversation(many);
    conv.say('menu');
    const ids = optionIds(conv.last.replies.at(-1));
    expect(ids).toHaveLength(10);
    expect(ids).toContain('topics:p1');
    conv.tap('topics:p1');
    expect(conv.last.trace.screen).toBe('topics');
    conv.tap('topics:p2');
    expect(conv.last.trace.screen).toBe('topics');
  });
});

describe('stale, forged and deactivated taps never execute', () => {
  it('a reply ID not offered on the current screen returns a fresh menu', () => {
    c.say('hi');
    const faqId = faqIdBySlug(ctx, 'fees-amount'); // exists, but not offered on the menu
    c.tap(`faq:${faqId}`);
    expect(c.last.trace.screen).toBe('menu');
    expect(c.last.trace.outcome).toBe('menu:stale');
    expect(bodyOf(reply())).toContain(STALE_OPTION_NOTICE);
  });

  it('a tap after the session expired does not run the old action', () => {
    c.say('hi');
    const contactId = 'contact';
    c.expire();
    c.tap(contactId);
    expect(c.last.trace.screen).toBe('menu');
    expect(bodyOf(reply())).toContain(STALE_OPTION_NOTICE);
  });

  it.each(['faq:1 OR 1=1', 'cat:abc', 'faq:0', 'admin', '', 'faq:99999999999', 'students:all'])('forged ID "%s" → menu', (id) => {
    c.say('hi');
    c.tap(id);
    expect(c.last.trace.screen).toBe('menu');
  });

  it('"menu" is always accepted', () => {
    c.expire();
    c.tap('menu');
    expect(c.last.trace.outcome).toBe('menu');
  });

  it('a deactivated FAQ offered earlier cannot be opened', () => {
    c.say('menu');
    c.tapTitle('Fees & payments');
    const target = c.session.state.options.find((o) => o.id.startsWith('faq:'))!;
    // Content changes between messages: that FAQ is deactivated.
    const id = Number(target.id.slice(4));
    c.ctx = { ...ctx, faqs: ctx.faqs.filter((f) => f.id !== id) };
    c.tap(target.id);
    expect(c.last.trace.screen).toBe('menu');
    expect(bodyOf(reply())).toContain(STALE_OPTION_NOTICE);
  });

  it('"back" to a deactivated topic lands on the menu', () => {
    c.say('menu');
    c.tapTitle('Uniform & supplies');
    c.tapTitle('Uniform list');
    const catId = c.session.state.categoryId!;
    c.ctx = { ...ctx, categories: ctx.categories.filter((x) => x.id !== catId), faqs: ctx.faqs.filter((f) => f.categoryId !== catId) };
    c.say('back');
    expect(c.last.trace.screen).toBe('menu');
  });
});

describe('other screens', () => {
  it('My child\'s records shows a coming-soon notice and collects nothing', () => {
    c.say('menu');
    c.tapTitle("My child's records");
    expect(c.last.trace.screen).toBe('students');
    expect(bodyOf(reply())).toContain('coming soon');
    expect(optionIds(reply())).toEqual([]);
  });

  it('asking for results also explains student records are coming', () => {
    c.say("my child's exam results");
    // An exam FAQ may answer; a pure records request goes to the notice.
    c.say('results please');
    expect(c.last.trace.screen).toBe('students');
  });

  it.each(['STOP', 'start', 'Unsubscribe'])('"%s" is reserved: notice only, no search', (t) => {
    c.say(t);
    expect(c.last.trace.outcome).toBe('reserved');
    expect(bodyOf(reply())).toContain("announcements on WhatsApp haven't started yet");
  });

  it('photos get the text-only notice', () => {
    c.photo();
    expect(c.last.trace.screen).toBe('unsupported');
    expect(bodyOf(reply())).toContain('only read text messages');
  });

  it('unknown questions get an honest answer with the school number; escalates after two misses', () => {
    c.say('zzzz qqqq');
    expect(c.last.trace.outcome).toBe('none');
    expect(bodyOf(reply())).toContain("I don't currently have confirmed information about that on WhatsApp.");
    expect(bodyOf(reply())).toContain('Please contact the school on +263 00 000 0000 for assistance.');
    expect(bodyOf(reply())).not.toContain('type *menu*');
    c.say('xxxx yyyy');
    expect(bodyOf(reply())).toContain('type *menu*');
    c.say('menu');
    expect(c.session.state.misses).toBe(0);
    c.say('vvvv');
    expect(bodyOf(reply())).not.toContain('type *menu*');
  });

  it('without a configured phone number, it points to the office and invents nothing', () => {
    const conv = new Conversation({ ...ctx, profile: { ...ctx.profile, officePhone: '' } });
    conv.say('zzzz');
    expect(bodyOf(conv.last.replies.at(-1))).toContain('Please contact the school office for assistance.');
  });

  it('a bare number with no question waiting asks the parent to type a question', () => {
    c.say('hi');
    c.say('3');
    expect(c.last.trace.outcome).toBe('number');
  });
});

describe('contact details', () => {
  it('shows sample contacts with the warning', () => {
    c.say('contact');
    const body = bodyOf(reply());
    expect(body).toContain(SAMPLE_CONTACT_WARNING);
    expect(body).toContain('+263 00 000 0000');
    expect(body).toContain('eduvest.example');
  });

  it('leaves out blank fields', () => {
    const conv = new Conversation({ ...ctx, isSample: false, profile: { ...ctx.profile, officeEmail: '', schoolWebsite: '  ' } });
    conv.say('contact');
    const body = bodyOf(conv.last.replies.at(-1));
    expect(body).toContain('Phone');
    expect(body).not.toContain('Email');
    expect(body).not.toContain('Website');
    expect(body).not.toContain('SAMPLE');
  });

  it('never invents details when all are blank', () => {
    const blank = { officePhone: '', officeEmail: '', officeHours: '', schoolAddress: '', schoolWebsite: '' };
    const conv = new Conversation({ ...ctx, profile: blank });
    conv.say('contact');
    expect(bodyOf(conv.last.replies.at(-1))).toContain(NO_CONTACT_DETAILS);
    expect(conv.last.trace.outcome).toBe('contact:empty');
  });
});

describe('privacy text follows the real settings', () => {
  it('shows the configured retention days and session minutes', () => {
    const conv = new Conversation({ ...ctx, retentionDays: 45, sessionMinutes: 15 });
    conv.say('help');
    const body = bodyOf(conv.last.replies.at(-1));
    expect(body).toContain('for 45 days');
    expect(body).toContain('remembered for 15 minutes');
    expect(body).toContain("We don't store the text of messages we answer");
    expect(body).toContain('kept for 30 days, WITHOUT your number');
    expect(body).toContain(privacyText(45, 15, 'EduVest'));
  });
});

describe('sample warning', () => {
  it('every reply carries the SAMPLE footer while sample content is loaded', () => {
    for (const step of [() => c.say('hi'), () => c.say('contact'), () => c.say('zzz'), () => c.photo(), () => c.say('stop')]) {
      step();
      const m = reply()!;
      if (m.type === 'text') expect(m.text).toContain(SAMPLE_FOOTER);
      else expect(m).toMatchObject({ footer: SAMPLE_FOOTER });
    }
  });

  it('no reply carries it once official content is loaded', () => {
    const conv = new Conversation({ ...ctx, isSample: false });
    conv.say('hi');
    expect(JSON.stringify(conv.last.replies)).not.toContain('SAMPLE');
  });

  it('session state never contains message text', () => {
    c.say('my secret question about Tendai');
    expect(JSON.stringify(c.session.state)).not.toContain('Tendai');
  });
});
