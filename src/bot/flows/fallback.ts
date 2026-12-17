import type { BotContext } from '../content.js';
import { text } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/** After this many misses in a row, also point to the topic list. */
export const ESCALATE_AFTER_MISSES = 2;

/** "Please contact the school on <number>" — or the office, if no number is configured. Never invented. */
export function contactPhrase(content: BotContext): string {
  const phone = content.profile.officePhone.trim();
  return phone ? `Please contact the school on ${phone} for assistance.` : 'Please contact the school office for assistance.';
}

/** LOW confidence: say honestly that we don't have it. Never guesses. */
export function fallbackFlow(input: FlowInput): FlowOutput {
  const misses = input.state.misses + 1;
  let body = `I don't currently have confirmed information about that on WhatsApp. ${contactPhrase(input.content)}`;
  if (misses >= ESCALATE_AFTER_MISSES) body += '\n\nYou can also type *menu* to see the topics I can help with.';
  return {
    replies: [text(input.msg, body)],
    state: {
      ...nextState(input.state, { screen: 'fallback', ...(input.state.categoryId ? { categoryId: input.state.categoryId } : {}) }),
      misses,
    },
    outcome: 'none',
  };
}

/** A bare number with no question waiting for it. */
export function typeQuestionFlow(input: FlowInput): FlowOutput {
  return {
    replies: [text(input.msg, 'Please type your question in a few words, for example "Form 1 fees" or "Where is the school?"')],
    state: { ...nextState(input.state, { screen: 'fallback' }), misses: input.state.misses },
    outcome: 'number',
  };
}
