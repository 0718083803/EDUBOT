import type { DocumentJob } from '../documents/data.js';
import type { IncomingMessage, OutgoingMessage } from '../whatsapp/types.js';
import type { BotContext } from './content.js';
import { answerFlow, narrowedFlow, severalAnswersFlow } from './flows/answer.js';
import { allListFaqs, findInAnyList, narrowList } from './lists.js';
import { categoryFlow } from './flows/category.js';
import { contactFlow } from './flows/contact.js';
import { clarifyFlow } from './flows/clarify.js';
import { fallbackFlow, typeQuestionFlow } from './flows/fallback.js';
import { helpFlow, reservedFlow, studentsSoonFlow, unsupportedFlow } from './flows/info.js';
import { menuFlow } from './flows/menu.js';
import { topicsFlow } from './flows/topics.js';
import type { FlowInput, FlowOutput } from './flows/types.js';
import { parseReplyId, type ReplyAction } from './ids.js';
import { welcomeFlow, welcomeLine } from './flows/welcome.js';
import { optionsOf, text } from './messages.js';
import { answerSeveral, contentWords, looksLikeQuestion, normalizeText, pickFromOptions, searchFaqs } from './search.js';
import type { LoadedSession, SessionState } from './session.js';

/**
 * Decides how to reply to one incoming message. PURE: no I/O, no clock, no provider calls.
 * The pipeline loads the session and content, calls this, then persists and sends.
 *
 * Text-first: a parent types a question and gets the answer, a short clarifying question, or an
 * honest "I don't have that" — never a required menu. Taps are optional shortcuts.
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
  /** Question text that got no answer (unanswered-questions record). NEVER logged. */
  unanswered?: string[];
  /** PDFs to draw and send after the transaction (data loaded after the access check). NEVER logged. */
  documents?: DocumentJob[];
}

export type Router = (input: RouteInput) => RouteOutput;

export const STALE_OPTION_NOTICE = 'That option is no longer available. Here is the main menu.';

const word = (list: string) => new Set(list.split('|'));
export const GREETINGS = word(
  'hi|hie|hello|hallo|helo|hey|heya|good morning|good afternoon|good evening|morning|afternoon|evening|' +
    'mhoro|mhoroi|salibonani|sawubona|restart|start over',
);
/** Shows the optional topic list. */
export const MENU = word('menu|main menu|home|0|topics|list|options|browse');
const BACK = word('back|go back|previous');
export const HELP = word('help|how to use|privacy|info|instructions');
export const CONTACT = word('contact|contact office|contact the office|office|phone|call|telephone|email|phone number');
/** Reserved for announcement consent in Phase 5 — never searched. */
const RESERVED = word('stop|start|unsubscribe|subscribe|opt out|opt in|stop all|cancel');
/** Words that ask for a learner's own records (Phase 3). */
const STUDENT_RECORD_WORDS = new Set(['result', 'report', 'mark', 'attendance', 'grade', 'position', 'balance']);
/** Words that make a record word personal ("MY child's results", "our son's report"). */
const PERSONAL_WORDS = new Set(['my', 'our', 'child', 'childs', 'children', 'son', 'sons', 'daughter', 'daughters', 'kid', 'kids']);
/** Words asking how to reach the school ("how do I contact you?") when no FAQ matches. */
const CONTACT_WORDS = new Set(['contact', 'reach', 'email', 'call', 'phone', 'telephone', 'office', 'whatsapp', 'talk', 'speak']);

export const routeMessage: Router = ({ message, session, content }) => {
  const input: FlowInput = {
    msg: { to: message.from, isSample: content.isSample },
    content,
    state: session.state,
    isNewSession: session.isNew,
  };
  const out = dispatch(input, message);
  // A conversation that opens with a question (not "hi") gets the welcome line once, above the reply.
  if (message.type === 'text' && (input.isNewSession || !input.state.greeted) && !out.outcome.startsWith('welcome')) {
    out.replies.unshift(text(input.msg, welcomeLine(content.schoolName)));
  }
  out.state = { ...out.state, greeted: true };
  return finish(out);
};

/** "my child's results" → records notice; "sports results" or "grade 1 enrolment" → normal search. */
export function asksForStudentRecords(typed: string): boolean {
  const tokens = typed.split(' ');
  const record = contentWords(typed).some((w) => STUDENT_RECORD_WORDS.has(w) && w !== 'grade');
  return record && tokens.some((t) => PERSONAL_WORDS.has(t));
}

function dispatch(input: FlowInput, message: IncomingMessage): FlowOutput {
  if (message.type === 'unsupported') return unsupportedFlow(input);
  if (message.type === 'interactive') return handleTap(input, message.replyId);

  const raw = message.text ?? '';
  const typed = normalizeText(raw);
  if (!typed || GREETINGS.has(typed)) return welcomeFlow(input);
  if (RESERVED.has(typed)) return reservedFlow(input);
  if (MENU.has(typed)) return menuFlow(input);
  if (BACK.has(typed)) return backFlow(input);
  if (HELP.has(typed)) return helpFlow(input);
  if (CONTACT.has(typed)) return contactFlow(input);
  // Student records are never answered from FAQs (Phase 3 will verify guardians first).
  if (asksForStudentRecords(typed)) return { ...studentsSoonFlow(input), outcome: 'search:students' };

  const topicId = input.isNewSession ? undefined : input.state.categoryId;
  const result = searchFaqs(raw, input.content, topicId ? { topicId } : {});

  // A clarification is waiting: "2", "Form 1" or "primary" picks one of the offered answers —
  // unless the parent has moved on: the message reads as a new question (where / what / how…)
  // AND it has a confident answer outside the options offered.
  const pending = !input.isNewSession && input.state.screen === 'clarify' ? (input.state.pending ?? []) : [];
  if (pending.length) {
    const pick = pickFromOptions(raw, input.content, pending);
    const movedOn = result.outcome === 'answer' && !pending.includes(result.faq.id) && looksLikeQuestion(raw);
    if (pick && !movedOn) return answerFlow(input, pick.faq.id, 'clarify:answer') ?? fallbackFlow(input);
  }

  // Parents sometimes type an option's title instead of tapping it.
  if (!input.isNewSession) {
    const typedOption = input.state.options.find((o) => normalizeText(o.title) === typed);
    if (typedOption) return handleTap(input, typedOption.id);
  }
  if (/^[1-9]$/.test(typed)) return typeQuestionFlow(input);

  // Price lists inside answers (src/bot/lists.ts): answer about one item or group, not the whole list.
  if (result.outcome === 'answer') {
    const narrowed = narrowList(raw, result.faq);
    if (narrowed) return narrowedFlow(input, narrowed, 'search:item');
  }
  const wholeLists = allListFaqs(raw, input.content);
  if (wholeLists.length >= 2) return { ...severalAnswersFlow(input, wholeLists), outcome: 'search:all-lists' };
  if (wholeLists.length === 1) return answerFlow(input, wholeLists[0]!.id, 'search:all-lists') ?? fallbackFlow(input);
  if (result.outcome === 'none') {
    // Follow-up to the previous answer ("I want boys items only", "and the girls?"): only when the
    // question finds nothing on its own, so its own matches always win.
    const last = !input.isNewSession && input.state.screen === 'faq' && input.state.faqId
      ? input.content.faqs.find((f) => f.id === input.state.faqId)
      : undefined;
    const followUp = last ? narrowList(raw, last) : null;
    if (followUp) return narrowedFlow(input, followUp, 'search:follow-up');
    const anywhere = findInAnyList(raw, input.content);
    if (anywhere) return narrowedFlow(input, anywhere, 'search:item');
  }

  // Several questions in one message ("Fees for Form 1? Where is the school?"): answer each one.
  // When only one part has an answer, use it only if the message as a whole had none.
  const several = answerSeveral(raw, input.content);
  if (several && several.answered.length >= 2) {
    return withUnanswered(severalAnswersFlow(input, several.answered, several.leftOver), several.unanswered);
  }
  if (several && several.answered.length === 1 && several.leftOver > 0 && result.outcome === 'none') {
    return withUnanswered(severalAnswersFlow(input, several.answered, several.leftOver), several.unanswered);
  }

  if (result.outcome === 'answer') return answerFlow(input, result.faq.id, 'search:answer') ?? fallbackFlow(input);
  if (result.outcome === 'clarify') return { ...clarifyFlow(input, result.faqs), outcome: 'search:clarify' };
  if (contentWords(raw).some((w) => STUDENT_RECORD_WORDS.has(w) && w !== 'grade')) {
    return { ...studentsSoonFlow(input), outcome: 'search:students' };
  }
  if (contentWords(raw).some((w) => CONTACT_WORDS.has(w))) {
    return { ...contactFlow(input), outcome: 'search:contact' };
  }
  return withUnanswered(fallbackFlow(input), [raw]);
}

/** Marks question text the bot could not answer, so the pipeline can record it. */
function withUnanswered(out: FlowOutput, questions: string[]): FlowOutput {
  return questions.length ? { ...out, unanswered: questions } : out;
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
  return {
    replies: out.replies,
    state,
    trace: { screen: state.screen, outcome: out.outcome },
    ...(out.unanswered?.length ? { unanswered: out.unanswered } : {}),
  };
}
