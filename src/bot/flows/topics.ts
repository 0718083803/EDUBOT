import type { ListRow } from '../../whatsapp/types.js';
import { ids } from '../ids.js';
import { list } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

export const TOPICS_PAGE_SIZE = 8; // + "More topics…" + "Main menu" = 10 rows

/** Full, paged list of topics (only reachable when there are more than fit in the main menu). */
export function topicsFlow(input: FlowInput, page: number): FlowOutput | null {
  const cats = input.content.categories;
  const pages = Math.max(1, Math.ceil(cats.length / TOPICS_PAGE_SIZE));
  if (page > pages) return null;

  const slice = cats.slice((page - 1) * TOPICS_PAGE_SIZE, page * TOPICS_PAGE_SIZE);
  const rows: ListRow[] = slice.map((c) => ({ id: ids.category(c.id), title: c.title, ...(c.description ? { description: c.description } : {}) }));
  if (page < pages) rows.push({ id: ids.topics(page + 1), title: 'More topics…' });
  rows.push({ id: ids.menu(), title: 'Main menu' });

  const body = `*School information topics*${pages > 1 ? ` (page ${page} of ${pages})` : ''}\nChoose a topic.`;
  return {
    replies: [list(input.msg, body, 'Topics', [{ title: 'Topics', rows }])],
    state: nextState(input.state, { screen: 'topics', page }),
    outcome: 'topics',
  };
}
