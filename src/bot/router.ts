import type { IncomingMessage, OutgoingMessage } from '../whatsapp/types.js';

export interface RouterContext {
  schoolName: string;
}

/**
 * Decides how to reply to one incoming message. Pure: no I/O, no provider calls.
 *
 * PHASE 1 PLACEHOLDER — replies with a "being set up" notice.
 * Phase 2 replaces this with the main menu, FAQs, contact-office flow and sessions.
 */
export function routeMessage(message: IncomingMessage, ctx: RouterContext): OutgoingMessage[] {
  return [
    {
      to: message.from,
      type: 'text',
      text:
        `Hello! 👋 Welcome to the ${ctx.schoolName} WhatsApp assistant (EDUBOT).\n\n` +
        'EDUBOT is being set up. School information, FAQs and student services will be available here soon.',
    },
  ];
}
