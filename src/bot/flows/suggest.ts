import type { ListRow } from '../../whatsapp/types.js';
import type { Faq } from '../content.js';
import { ids } from '../ids.js';
import { list } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/** "Did you mean…?" — offered when a typed question matches several answers (or only weakly). */
export function suggestFlow(input: FlowInput, faqs: Faq[]): FlowOutput {
  const rows: ListRow[] = faqs.slice(0, 5).map((f) => ({ id: ids.faq(f.id), title: f.title, description: f.question }));
  rows.push({ id: ids.menu(), title: 'Main menu' });
  const body =
    faqs.length === 1
      ? 'I found an answer that might help. Is this what you meant?'
      : 'I found a few answers that might help. Which one did you mean?';
  return {
    replies: [list(input.msg, body, 'Did you mean', [{ title: 'Suggestions', rows }])],
    state: nextState(input.state, { screen: 'suggest' }),
    outcome: 'suggest',
  };
}
