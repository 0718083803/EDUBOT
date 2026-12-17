import type { IncomingMessage, OutgoingMessage } from '../whatsapp/types.js';
import type { BotContext } from './content.js';
import { answerFlow } from './flows/answer.js';
import { categoryFlow } from './flows/category.js';
import { contactFlow } from './flows/contact.js';
import { fallbackFlow } from './flows/fallback.js';
import { helpFlow, reservedFlow, studentsSoonFlow, unsupportedFlow } from './flows/info.js';
import { menuFlow } from './flows/menu.js';
import { suggestFlow } from './flows/suggest.js';
import { topicsFlow } from './flows/topics.js';
import type { FlowInput, FlowOutput } from './flows/types.js';
import { parseReplyId, type ReplyAction } from './ids.js';
import { optionsOf } from './messages.js';
import { contentWords, normalizeText, searchFaqs } from './search.js';
import type { LoadedSession, SessionState } from './session.js';

/**
 * Decides how to reply to one incoming message. PURE: no I/O, no clock, no provider calls.
 * The pipeline loads the session and content, calls this, then persists and sends.
 */

export interface RouteInput {
  message: IncomingMessage;
  session: LoadedSession;
  content: BotContext;
}

export interface RouteOutput {
  replies: OutgoingMessage[];
  state: SessionState;
  /** Non-sensitive labels for logging. */
  trace: { screen: SessionState['screen']; outcome: string };
}

export type Router = (input: RouteInput) => RouteOutput;

export const STALE_OPTION_NOTICE = 'That option is no longer available. Here is the main menu.';

const word = (list: string) => new Set(list.split('|'));
const GREETINGS = word(
  'hi|hie|hello|hallo|helo|hey|heya|good morning|good afternoon|good evening|morning|afternoon|evening|' +
    'menu|main menu|home|0|restart|start over|mhoro|mhoroi|salibonani|sawubona',
);
const BACK = word('back|go back|previous');
const HELP = word('help|how to use|privacy|info|instructions');
const CONTACT = word('contact|contact office|contact the office|office|phone|call|telephone|email|phone number');
/** Reserved for announcement consent in Phase 5 — never searched. */
const RESERVED = word('stop|start|unsubscribe|subscribe|opt out|opt in|stop all|cancel');
/** Words that ask for student records (Phase 3) when no FAQ matches. */
const STUDENT_RECORD_WORDS = new Set(['result', 'report', 'mark', 'attendance', 'grade', 'position']);
/** Words asking how to reach the school ("how do I contact you?") when no FAQ matches. */
const CONTACT_WORDS = new Set(['contact', 'reach', 'email', 'call', 'phone', 'telephone', 'office', 'whatsapp', 'talk', 'speak']);

export const routeMessage: Router = ({ message, session, content }) => {
  const input: FlowInput = {
    msg: { to: message.from, isSample: content.isSample },
    content,
    state: session.state,
    isNewSession: session.isNew,
  };
  return finish(dispatch(input, message));
};

function dispatch(input: FlowInput, message: IncomingMessage): FlowOutput {
  if (message.type === 'unsupported') return unsupportedFlow(input);
  if (message.type === 'interactive') return handleTap(input, message.replyId);

  const typed = normalizeText(message.text ?? '');
  if (!typed || GREETINGS.has(typed)) return menuFlow(input);
  if (RESERVED.has(typed)) return reservedFlow(input);
  if (BACK.has(typed)) return backFlow(input);
  if (HELP.has(typed)) return helpFlow(input);
  if (CONTACT.has(typed)) return contactFlow(input);

  // Parents sometimes type an option's title instead of tapping it.
  if (!input.isNewSession) {
    const typedOption = input.state.options.find((o) => normalizeText(o.title) === typed);
    if (typedOption) return handleTap(input, typedOption.id);
  }

  const result = searchFaqs(message.text ?? '', input.content);
  if (result.outcome === 'answer') return answerFlow(input, result.faq.id, 'search:answer') ?? fallbackFlow(input);
  if (result.outcome === 'suggest') return { ...suggestFlow(input, result.faqs), outcome: 'search:suggest' };
  if (contentWords(message.text ?? '').some((w) => STUDENT_RECORD_WORDS.has(w))) {
    return { ...studentsSoonFlow(input), outcome: 'search:students' };
  }
  if (contentWords(message.text ?? '').some((w) => CONTACT_WORDS.has(w))) {
    return { ...contactFlow(input), outcome: 'search:contact' };
  }
  return fallbackFlow(input);
}

/**
 * A tap is honoured only if its ID was offered on the CURRENT screen of a live session
 * ('menu' is always allowed). Expired sessions, taps on old messages, forged IDs and IDs
 * for content that has since been deactivated all land on a fresh main menu.
 */
function handleTap(input: FlowInput, replyId: string | undefined): FlowOutput {
  const action = parseReplyId(replyId);
  if (action?.kind === 'menu') return menuFlow(input);
  const offered = !input.isNewSession && input.state.options.some((o) => o.id === replyId);
  if (!action || !offered) return menuFlow(input, { notice: STALE_OPTION_NOTICE });
  return runAction(input, action) ?? menuFlow(input, { notice: STALE_OPTION_NOTICE });
}

function runAction(input: FlowInput, action: ReplyAction): FlowOutput | null {
  switch (action.kind) {
    case 'menu':
      return menuFlow(input);
    case 'topics':
      return topicsFlow(input, action.page);
    case 'category':
      return categoryFlow(input, action.categoryId, action.page);
    case 'faq':
      return answerFlow(input, action.faqId);
    case 'contact':
      return contactFlow(input);
    case 'studentsSoon':
      return studentsSoonFlow(input);
    case 'help':
      return helpFlow(input);
  }
}

/** "back": one step up, falling back to the main menu if that screen no longer exists. */
function backFlow(input: FlowInput): FlowOutput {
  const s = input.state;
  if (!input.isNewSession) {
    if (s.screen === 'faq' && s.categoryId) {
      const r = categoryFlow(input, s.categoryId);
      if (r) return r;
    }
    if (s.screen === 'category' && s.categoryId && (s.page ?? 1) > 1) {
      const r = categoryFlow(input, s.categoryId, (s.page ?? 2) - 1);
      if (r) return r;
    }
    if (s.screen === 'topics' && (s.page ?? 1) > 1) {
      const r = topicsFlow(input, (s.page ?? 2) - 1);
      if (r) return r;
    }
  }
  return menuFlow(input);
}

/** Records which options the replies offered — the only taps honoured next time. */
function finish(out: FlowOutput): RouteOutput {
  const options = out.replies.flatMap(optionsOf);
  const state: SessionState = { ...out.state, options };
  return { replies: out.replies, state, trace: { screen: state.screen, outcome: out.outcome } };
}
