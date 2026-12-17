import { buttons } from '../messages.js';
import { BUTTON, nextState, type FlowInput, type FlowOutput } from './types.js';

/**
 * Informational screens: student records "coming soon", how to use & privacy,
 * reserved STOP/START words, and unsupported message types.
 * None of them collect or store anything.
 */

export function studentsSoonFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      buttons(
        input.msg,
        "*My child's records: coming soon*\n\nResults, fee balances and attendance will be available here soon for registered parents and guardians. Please contact the school office for now.",
        [BUTTON.contact, BUTTON.mainMenu],
      ),
    ],
    state: nextState(input.state, { screen: 'students' }),
    outcome: 'students:soon',
  };
}

/** Built from the real retention and session settings so it can never promise something untrue. */
export function privacyText(retentionDays: number, sessionMinutes: number, schoolName: string): string {
  const days = `${retentionDays} day${retentionDays === 1 ? '' : 's'}`;
  const minutes = `${sessionMinutes} minute${sessionMinutes === 1 ? '' : 's'}`;
  return [
    '*How to use this service*',
    '• Tap *Menu* to see topics, then tap a question.',
    '• Or type a question, e.g. "When does term start?"',
    '• Type *menu* at any time to start again, or *back* to go back.',
    '',
    `Replies are automatic. For anything urgent, contact ${schoolName} directly.`,
    '',
    '*Your privacy*',
    "• We don't store the text of your messages.",
    `• We keep a record that a message was sent or received (date and type), linked to a coded form of your number, for ${days}.`,
    `• Where you are in the menu is remembered for ${minutes}.`,
    '• Never send passwords, PINs or bank card details here.',
  ].join('\n');
}

export function helpFlow(input: FlowInput): FlowOutput {
  const c = input.content;
  return {
    replies: [buttons(input.msg, privacyText(c.retentionDays, c.sessionMinutes, c.schoolName), [BUTTON.mainMenu, BUTTON.contact])],
    state: nextState(input.state, { screen: 'help' }),
    outcome: 'help',
  };
}

/** STOP/START are reserved for announcement consent (Phase 5). Nothing is recorded. */
export function reservedFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      buttons(
        input.msg,
        `${input.content.schoolName} announcements on WhatsApp haven't started yet. When they do, you'll only get them if you agree to receive them.`,
        [BUTTON.mainMenu],
      ),
    ],
    state: nextState(input.state, { screen: 'reserved' }),
    outcome: 'reserved',
  };
}

export function unsupportedFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      buttons(input.msg, 'Sorry, I can only read text messages for now. Please type your question, or tap *Main menu*.', [
        BUTTON.mainMenu,
      ]),
    ],
    state: nextState(input.state, { screen: 'unsupported' }),
    outcome: 'unsupported',
  };
}
