import { buttons } from '../messages.js';
import { BUTTON, nextState, type FlowInput, type FlowOutput } from './types.js';

export const NO_CONTACT_DETAILS = "Contact details aren't available on WhatsApp yet. Please visit the school office.";
export const SAMPLE_CONTACT_WARNING = '⚠️ *SAMPLE contact details. These are not real, do not use them.*';

/** Office contact details from settings. Blank fields are left out; nothing is ever invented. */
export function contactFlow(input: FlowInput): FlowOutput {
  const p = input.content.profile;
  const lines = [
    ['📞 Phone', p.officePhone],
    ['✉️ Email', p.officeEmail],
    ['🕗 Office hours', p.officeHours],
    ['📍 Address', p.schoolAddress],
    ['🌐 Website', p.schoolWebsite],
  ]
    .filter(([, value]) => value && value.trim())
    .map(([label, value]) => `${label}: ${value!.trim()}`);

  let body: string;
  if (lines.length === 0) {
    body = NO_CONTACT_DETAILS;
  } else {
    body = [
      ...(input.content.isSample ? [SAMPLE_CONTACT_WARNING] : []),
      `*Contact ${input.content.schoolName}*`,
      lines.join('\n'),
    ].join('\n\n');
  }
  return {
    replies: [buttons(input.msg, body, [BUTTON.mainMenu])],
    state: nextState(input.state, { screen: 'contact' }),
    outcome: lines.length === 0 ? 'contact:empty' : 'contact',
  };
}
