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

const reply = () => c.last.replies[0];

describe('main menu and greeting', () => {
  it('greets in a new session and shows topics plus help rows', () => {
    c.say('hi');
    expect(c.last.trace.screen).toBe('menu');
    expect(bodyOf(reply())).toContain('Welcome to the *EduVest* WhatsApp assistant');
    const ids = optionIds(reply());
    expect(ids).toEqual(expect.arrayContaining(['contact', 'students:soon', 'help']));
    expect(ids.filter((i) => i.startsWith('cat:'))).toHaveLength(ctx.categories.length);
  });

  it('greets only once per session', () => {
    c.say('hello');
    c.say('menu');
    expect(bodyOf(reply())).not.toContain('Welcome');
    expect(bodyOf(reply())).toContain('*Main menu*');
  });

  it('greets again after the session expires', () => {
    c.say('hi');
    c.expire();
    c.say('menu');
    expect(bodyOf(reply())).toContain('Welcome');
  });

  it.each(['Hi', 'HELLO!', 'good morning', 'Menu', '0', 'mhoro'])('"%s" opens the menu', (t) => {
    c.say(t);
    expect(c.last.trace.screen).toBe('menu');
  });
});

describe('browsing topics and answers', () => {
  it('menu → topic → answer → More on this topic → Main menu', () => {
    c.say('hi');
    c.tapTitle('Fees & payments');
    expect(c.last.trace.screen).toBe('category');
    expect(bodyOf(reply())).toContain('*Fees & payments*');
    c.tapTitle('Fee amounts');
    expect(c.last.trace.screen).toBe('faq');
    expect(bodyOf(reply())).toContain('*How much are the school fees?*');
    expect(optionIds(reply())).toEqual([`cat:${ctx.faqs.find((f) => f.slug === 'fees-amount')!.categoryId}`, 'menu', 'contact']);
    c.tapTitle('More on this topic');
    expect(c.last.trace.screen).toBe('category');
    c.tapTitle('Main menu');
    expect(c.last.trace.screen).toBe('menu');
  });

  it('typing an option title works like tapping it', () => {
    c.say('hi');
    c.say('fees & payments');
    expect(c.last.trace.screen).toBe('category');
    c.say('fee amounts');
    expect(c.last.trace.screen).toBe('faq');
  });

  it('"back" goes answer → topic → menu', () => {
    c.say('hi');
    c.tapTitle('Term dates');
    c.tapTitle('Exam periods');
    c.say('back');
    expect(c.last.trace.screen).toBe('category');
    c.say('back');
    expect(c.last.trace.screen).toBe('menu');
  });

  it('typed questions answer directly or suggest', () => {
    c.say('how much are school fees');
    expect(c.last.trace.outcome).toBe('search:answer');
    c.say('school fees');
    expect(c.last.trace.outcome).toBe('search:suggest');
    expect(c.last.trace.screen).toBe('suggest');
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
    conv.say('hi');
    conv.tap(`cat:${catId}`);
    const ids = optionIds(conv.last.replies[0]);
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
    conv.say('hi');
    const ids = optionIds(conv.last.replies[0]);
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
    c.say('hi');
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
    c.say('hi');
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
    c.say('hi');
    c.tapTitle("My child's records");
    expect(c.last.trace.screen).toBe('students');
    expect(bodyOf(reply())).toContain('coming soon');
    expect(optionIds(reply())).toEqual(['contact', 'menu']);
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

  it('fallback escalates after two misses in a row, and resets after success', () => {
    c.say('zzzz qqqq');
    expect(c.last.trace.outcome).toBe('none');
    expect(bodyOf(reply())).toContain('Try different words');
    c.say('xxxx yyyy');
    expect(bodyOf(reply())).toContain('contact the school office directly');
    c.say('menu');
    expect(c.session.state.misses).toBe(0);
    c.say('vvvv');
    expect(bodyOf(reply())).toContain('Try different words');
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
    const body = bodyOf(conv.last.replies[0]);
    expect(body).toContain('Phone');
    expect(body).not.toContain('Email');
    expect(body).not.toContain('Website');
    expect(body).not.toContain('SAMPLE');
  });

  it('never invents details when all are blank', () => {
    const blank = { officePhone: '', officeEmail: '', officeHours: '', schoolAddress: '', schoolWebsite: '' };
    const conv = new Conversation({ ...ctx, profile: blank });
    conv.say('contact');
    expect(bodyOf(conv.last.replies[0])).toBe(NO_CONTACT_DETAILS);
    expect(conv.last.trace.outcome).toBe('contact:empty');
  });
});

describe('privacy text follows the real settings', () => {
  it('shows the configured retention days and session minutes', () => {
    const conv = new Conversation({ ...ctx, retentionDays: 45, sessionMinutes: 15 });
    conv.say('help');
    const body = bodyOf(conv.last.replies[0]);
    expect(body).toContain('for 45 days');
    expect(body).toContain('remembered for 15 minutes');
    expect(body).toContain("We don't store the text of your messages");
    expect(body).toBe(privacyText(45, 15, 'EduVest'));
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
