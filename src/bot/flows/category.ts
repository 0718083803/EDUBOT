import type { ListRow } from '../../whatsapp/types.js';
import { ids } from '../ids.js';
import { list } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

/** Up to 9 questions fit on one page with "Main menu"; longer topics page by 8 + "More questions…". */
export const CATEGORY_SINGLE_PAGE_MAX = 9;
export const CATEGORY_PAGE_SIZE = 8;

/** Returns null when the topic is missing/inactive or the page doesn't exist. */
export function categoryFlow(input: FlowInput, categoryId: number, page = 1): FlowOutput | null {
  const cat = input.content.categories.find((c) => c.id === categoryId);
  if (!cat) return null;
  const faqs = input.content.faqs.filter((f) => f.categoryId === categoryId);
  if (faqs.length === 0) return null;

  const paged = faqs.length > CATEGORY_SINGLE_PAGE_MAX;
  const pageSize = paged ? CATEGORY_PAGE_SIZE : CATEGORY_SINGLE_PAGE_MAX;
  const pages = Math.ceil(faqs.length / pageSize);
  if (page > pages) return null;

  const rows: ListRow[] = faqs
    .slice((page - 1) * pageSize, page * pageSize)
    .map((f) => ({ id: ids.faq(f.id), title: f.title, description: f.question }));
  if (page < pages) rows.push({ id: ids.category(categoryId, page + 1), title: 'More questions…' });
  rows.push({ id: ids.menu(), title: 'Main menu' });

  const body = `*${cat.title}*${pages > 1 ? ` (page ${page} of ${pages})` : ''}\nChoose a question.`;
  return {
    replies: [list(input.msg, body, 'Questions', [{ title: cat.title, rows }])],
    state: nextState(input.state, { screen: 'category', categoryId, page }),
    outcome: 'category',
  };
}
