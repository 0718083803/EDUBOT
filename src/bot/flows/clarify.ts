import type { ListRow } from '../../whatsapp/types.js';
import type { Faq } from '../content.js';
import { ids } from '../ids.js';
import { list } from '../messages.js';
import { contactPhrase } from './fallback.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/**
 * Asks a short question when a typed message matches several answers about equally well.
 * Parents answer by TYPING a number or a few words ("Form 1", "primary"); the list is only an
 * optional shortcut. The session keeps just the offered FAQ IDs until the next message.
 */
export function clarifyFlow(input: FlowInput, faqs: Faq[]): FlowOutput {
  const options = faqs.slice(0, 5);
  const numbered = options.map((f, i) => `${i + 1}. ${f.title}`).join('\n');
  const body =
    options.length === 1
      ? `I'm not sure I have confirmed information about exactly that. The closest answer I have is:\n${numbered}\n\nReply *1* to see it, or ask in different words. ${contactPhrase(input.content)}`
      : `Which of these are you asking about?\n${numbered}\n\nReply with a number or a few words, e.g. "${options.length > 1 ? 2 : 1}". You can also ask something else.`;
  const rows: ListRow[] = options.map((f) => ({ id: ids.faq(f.id), title: f.title, description: f.question }));
  rows.push({ id: ids.menu(), title: 'Main menu' });

  const categories = new Set(options.map((f) => f.categoryId));
  const categoryId = categories.size === 1 ? options[0]!.categoryId : input.state.categoryId;
  return {
    replies: [list(input.msg, body, 'Choose', [{ title: 'Answers', rows }])],
    state: {
      ...nextState(input.state, { screen: 'clarify', pending: options.map((f) => f.id), ...(categoryId ? { categoryId } : {}) }),
      misses: input.state.misses,
    },
    outcome: 'clarify',
  };
}
