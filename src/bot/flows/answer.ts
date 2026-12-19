import type { Faq } from '../content.js';
import { renderNarrowed, type Narrowed } from '../lists.js';
import { text } from '../messages.js';
import { contactPhrase } from './fallback.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/**
 * Answers the questions of a multi-question message in one reply, in the order asked. When part
 * of the message had no confirmed answer, says so honestly at the end (never guesses).
 */
export function severalAnswersFlow(input: FlowInput, faqs: Faq[], leftOver = 0): FlowOutput {
  let body = faqs.map((f) => `*${f.question}*\n\n${f.answer}`).join('\n\n— — —\n\n');
  if (leftOver > 0) {
    body += `\n\n— — —\n\nI don't have confirmed information about the rest of your message. ${contactPhrase(input.content)}`;
  }
  const last = faqs[faqs.length - 1]!;
  return {
    replies: [text(input.msg, body)],
    state: nextState(input.state, { screen: 'faq', faqId: last.id, categoryId: last.categoryId }),
    outcome: 'search:several',
  };
}

/**
 * Shows one FAQ answer as an ordinary text message (no buttons: the parent can simply ask the
 * next question). Remembers the topic for follow-ups. Returns null when the FAQ is missing/inactive.
 */
export function answerFlow(input: FlowInput, faqId: number, outcome = 'answer', prefix?: string): FlowOutput | null {
  const faq = input.content.faqs.find((f) => f.id === faqId);
  if (!faq) return null;
  const body = `*${faq.question}*\n\n${faq.answer}`;
  return {
    replies: [text(input.msg, prefix ? `${prefix}\n\n${body}` : body)],
    state: nextState(input.state, { screen: 'faq', faqId: faq.id, categoryId: faq.categoryId }),
    outcome,
  };
}

/**
 * Only the part of a list the parent asked about ("Boys' items: Blazer $35"). Remembers the FAQ,
 * so a further follow-up ("and the girls?") narrows the same list.
 */
export function narrowedFlow(input: FlowInput, n: Narrowed, outcome: string): FlowOutput {
  return {
    replies: [text(input.msg, renderNarrowed(n))],
    state: nextState(input.state, { screen: 'faq', faqId: n.faq.id, categoryId: n.faq.categoryId }),
    outcome,
  };
}
