import type { OutgoingMessage } from '../../whatsapp/types.js';
import type { BotContext } from '../content.js';
import type { MessageCtx } from '../messages.js';
import type { SessionState } from '../session.js';

export interface FlowInput {
  /** Recipient + sample flag for the message builders. */
  msg: MessageCtx;
  content: BotContext;
  state: SessionState;
  /** True when this message starts a new conversation (no valid session). */
  isNewSession: boolean;
}

/** What a flow produces. `options` is derived centrally by the router from the replies. */
export interface FlowOutput {
  replies: OutgoingMessage[];
  state: Omit<SessionState, 'options'>;
  /** Non-sensitive outcome label for logs (never contains user text). */
  outcome: string;
  /** Question text the bot could not answer, for the unanswered-questions record. NEVER logged. */
  unanswered?: string[];
}

/** Base state for a new screen: keeps greeted/misses, clears screen-specific fields. */
export function nextState(state: SessionState, patch: Partial<SessionState>): Omit<SessionState, 'options'> {
  return {
    v: 1,
    greeted: state.greeted,
    misses: 0,
    screen: 'none',
    ...patch,
  };
}

export const BUTTON = {
  mainMenu: { id: 'menu', title: 'Main menu' },
  contact: { id: 'contact', title: 'Contact office' },
} as const;
