import { text } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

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
