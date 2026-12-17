import { ids } from '../ids.js';
import { buttons } from '../messages.js';
import { BUTTON, nextState, type FlowInput, type FlowOutput } from './types.js';

/** Shows one FAQ answer. Returns null when the FAQ is missing/inactive. */
export function answerFlow(input: FlowInput, faqId: number, outcome = 'answer'): FlowOutput | null {
  const faq = input.content.faqs.find((f) => f.id === faqId);
  if (!faq) return null;
  return {
    replies: [
      buttons(input.msg, `*${faq.question}*\n\n${faq.answer}`, [
        { id: ids.category(faq.categoryId), title: 'More on this topic' },
        BUTTON.mainMenu,
        BUTTON.contact,
      ]),
    ],
    state: nextState(input.state, { screen: 'faq', faqId: faq.id, categoryId: faq.categoryId }),
    outcome,
  };
}
