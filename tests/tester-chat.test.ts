import { beforeAll, describe, expect, it } from 'vitest';
import type { BotContext } from '../src/bot/content.js';
import { DEFAULT_CONTENT_FILE, readContentFile } from '../src/content/load.js';
import { bodyOf, botContext, Conversation, sampleDb } from './bot-helpers.js';

/**
 * A tester's real WhatsApp chat (18–19 Dec 2026), replayed in her own words with the school's real
 * content. Each question had an answer in the content but got "I don't currently have confirmed
 * information" — because of texting shorthand ("wt"), everyday filler words ("participate",
 * "all in all") counting against the match, or missing search words ("enrollment fees").
 */

let ctx: BotContext;
beforeAll(() => {
  ctx = botContext(sampleDb(readContentFile(DEFAULT_CONTENT_FILE)));
});

const said = (c: Conversation, q: string) => {
  const out = c.say(q);
  return { outcome: out.trace.outcome, text: out.replies.map(bodyOf).join('\n') };
};

describe("tester's chat, in order", () => {
  it('every question that has an answer in the content now gets it', () => {
    const c = new Conversation(ctx);
    expect(said(c, 'Hw many campuses does it hv').text).toContain('We have 3 campuses');
    expect(said(c, 'Hw much is the school fees').outcome).toBe('search:clarify');
    expect(said(c, '2').text).toContain('Tuition: $270 per term');
    // follow-up after the primary fees answer: the registration (enrolment) fee
    const enrol = said(c, 'Ok wt abt the enrollment fees all in all').text;
    expect(enrol).toMatch(/Registration fee: \$50|\$50 registration fee/);
    expect(said(c, 'Where is it located').text).toContain('7004 Chikaka Street');
    expect(said(c, 'Hw much are the uniforms for secondary level').text).toContain('$208');
    expect(said(c, 'Wt abt the transport').text).toContain('school transport is available');
  });

  it.each([
    ['Does it have science laboratories as well as computer laboratories', /science lab/i],
    ['do the children participate in any sports', /sport/i],
    ['Are the teachers equipped for their job', /Qualified and dedicated teachers/],
    ['are the teachers qualified', /Qualified and dedicated teachers/],
    ['How much are the uniforms for secondary level', /\$208/],
    ['What about the transport', /school transport is available/],
  ])('%s', (q, expected) => {
    const r = said(new Conversation(ctx), q);
    expect(r.outcome).not.toBe('none');
    expect(r.text).toMatch(expected);
  });

  it('a question the content really has no answer for still gets the honest reply', () => {
    expect(said(new Conversation(ctx), 'Does the school have proper clean borehole water').outcome).toBe('none');
  });

  it('the new words do not create wrong answers', () => {
    for (const q of ['any teacher jobs', 'how much is a loaf of bread', 'are all the parents happy']) {
      expect(said(new Conversation(ctx), q).outcome, q).toBe('none');
    }
  });
});
