import { UNANSWERED_RETENTION_DAYS } from '../../db/unanswered.js';
import { text } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/**
 * Informational screens: student records "coming soon", how to use & privacy,
 * reserved STOP/START words, and unsupported message types.
 * None of them collect or store anything.
 */

export function studentsSoonFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      text(
        input.msg,
        "*My child's records: coming soon*\n\nResults, fee balances and attendance will be available here soon for registered parents and guardians. Please contact the school office for now.",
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
    '• Just type your question, e.g. "How much are Form 1 fees?"',
    "• If I'm not sure what you mean, I'll ask. Reply with a number or a few words.",
    '• Type *menu* to browse topics, or *contact* for the school office.',
    '',
    `Replies are automatic. For anything urgent, contact ${schoolName} directly.`,
    '',
    '*Your privacy*',
    "• We don't store the text of messages we answer.",
    `• If I can't answer a question, its text is kept for ${UNANSWERED_RETENTION_DAYS} days, WITHOUT your number (other numbers and emails removed), so the school can add the answer.`,
    `• We keep a record that a message was sent or received (date and type), linked to a coded form of your number, for ${days}.`,
    `• What we were talking about is remembered for ${minutes}, so you can ask follow-up questions.`,
    "• Learners' records are shown only to parents the school has registered and verified with a one-time code from the office. Each look-up is recorded (who, which record, when) for 1 year.",
    '• Never send passwords, PINs or bank card details here.',
  ].join('\n');
}

export function helpFlow(input: FlowInput): FlowOutput {
  const c = input.content;
  return {
    replies: [text(input.msg, privacyText(c.retentionDays, c.sessionMinutes, c.schoolName))],
    state: nextState(input.state, { screen: 'help' }),
    outcome: 'help',
  };
}

/** STOP/START are reserved for announcement consent (Phase 5). Nothing is recorded. */
export function reservedFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      text(
        input.msg,
        `${input.content.schoolName} announcements on WhatsApp haven't started yet. When they do, you'll only get them if you agree to receive them.`,
      ),
    ],
    state: nextState(input.state, { screen: 'reserved' }),
    outcome: 'reserved',
  };
}

export function unsupportedFlow(input: FlowInput): FlowOutput {
  return {
    replies: [
      text(input.msg, 'Sorry, I can only read text messages for now. Please type your question.'),
    ],
    state: nextState(input.state, { screen: 'unsupported' }),
    outcome: 'unsupported',
  };
}
