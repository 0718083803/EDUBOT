import { LIMITS } from '../../whatsapp/limits.js';
import type { ListRow, ListSection } from '../../whatsapp/types.js';
import { ids } from '../ids.js';
import { list } from '../messages.js';
import { nextState, type FlowInput, type FlowOutput } from './types.js';

export const HELP_ROWS: ListRow[] = [
  { id: ids.contact(), title: 'Contact the office', description: 'Phone, email and office hours' },
  { id: ids.studentsSoon(), title: "My child's records", description: 'Coming soon: results, fees and attendance' },
  { id: ids.help(), title: 'How to use & privacy', description: 'How this service works and what we store' },
];

/** Topic rows that fit next to the Help rows in one 10-row list. */
export const MENU_TOPIC_SLOTS = LIMITS.maxListRows - HELP_ROWS.length; // 7

export interface MenuOptions {
  /** Line shown before the menu text, e.g. "That option is no longer available." */
  notice?: string;
}

export function menuFlow(input: FlowInput, opts: MenuOptions = {}): FlowOutput {
  const { content, msg } = input;
  const greet = input.isNewSession || !input.state.greeted;
  const parts: string[] = [];

  if (opts.notice) parts.push(opts.notice);
  if (greet) {
    parts.push(`Hello! 👋 Welcome to the *${content.schoolName}* WhatsApp assistant.`);
    parts.push('I can help with school information and common questions. Tap *Menu* to choose a topic, or type your question.');
  } else {
    parts.push('*Main menu*\nTap *Menu* to choose a topic, or type your question.');
  }
  if (content.isSample) {
    parts.push('⚠️ *Test version:* the information here is SAMPLE content, not official school information.');
  }
  if (content.categories.length === 0) parts.push('School information has not been added yet.');

  const sections: ListSection[] = [];
  if (content.categories.length > 0) {
    const cats = content.categories;
    const rows: ListRow[] =
      cats.length <= MENU_TOPIC_SLOTS
        ? cats.map((c) => ({ id: ids.category(c.id), title: c.title, ...(c.description ? { description: c.description } : {}) }))
        : [
            ...cats.slice(0, MENU_TOPIC_SLOTS - 1).map((c) => ({
              id: ids.category(c.id),
              title: c.title,
              ...(c.description ? { description: c.description } : {}),
            })),
            { id: ids.topics(1), title: 'More topics…', description: 'See all school information topics' },
          ];
    sections.push({ title: 'School information', rows });
  }
  sections.push({ title: 'Help', rows: HELP_ROWS });

  return {
    replies: [list(msg, parts.join('\n\n'), 'Menu', sections)],
    state: { ...nextState(input.state, { screen: 'menu' }), greeted: true },
    outcome: opts.notice ? 'menu:stale' : 'menu',
  };
}
