import { text } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/** The first thing a parent sees. Text only — no menu; parents just type their question. */
export function welcomeText(schoolName: string): string {
  return (
    `Welcome to ${schoolName}. I'm EDUBOT, the school's information assistant. ` +
    'You can ask me questions about fees, enrolment, campuses, uniforms, transport and school life. How can I help you?'
  );
}

/** One line added above the answer when a conversation starts with a question rather than "hi". */
export function welcomeLine(schoolName: string): string {
  return `Welcome to ${schoolName}. I'm EDUBOT, the school's information assistant.`;
}

export const HELLO_AGAIN = 'Hello again! What would you like to know? Just type your question.';

export function welcomeFlow(input: FlowInput): FlowOutput {
  const first = input.isNewSession || !input.state.greeted;
  return {
    replies: [text(input.msg, first ? welcomeText(input.content.schoolName) : HELLO_AGAIN)],
    // Keep the previous topic so a follow-up after "hi" still has context.
    state: { ...nextState(input.state, { screen: 'welcome', ...topicOf(input) }), greeted: true },
    outcome: first ? 'welcome' : 'welcome:again',
  };
}

/** The previous answer's topic, kept for follow-up questions (never on a new session). */
export function topicOf(input: FlowInput): { categoryId?: number } {
  return !input.isNewSession && input.state.categoryId ? { categoryId: input.state.categoryId } : {};
}
