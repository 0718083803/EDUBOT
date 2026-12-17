import { buttons } from '../messages.js';
import { BUTTON, nextState, type FlowInput, type FlowOutput } from './types.js';

/** After this many misses in a row, point the user to the office more firmly. */
export const ESCALATE_AFTER_MISSES = 2;

export function fallbackFlow(input: FlowInput): FlowOutput {
  const misses = input.state.misses + 1;
  const body =
    misses >= ESCALATE_AFTER_MISSES
      ? "Sorry, I still couldn't find an answer to that. It may be best to contact the school office directly."
      : "Sorry, I couldn't find an answer to that. Try different words, or browse the topics in the main menu.";
  return {
    replies: [buttons(input.msg, body, [BUTTON.mainMenu, BUTTON.contact])],
    state: { ...nextState(input.state, { screen: 'fallback' }), misses },
    outcome: 'none',
  };
}
