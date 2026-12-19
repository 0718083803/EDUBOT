import type { OutgoingMessage } from './types.js';

/**
 * WhatsApp Cloud API message limits. Lengths are measured in UTF-16 units (JS .length),
 * which is never less than WhatsApp's character count — i.e. the check is conservative.
 */
export const LIMITS = {
  textBody: 4096,
  interactiveBody: 1024,
  footer: 60,
  maxButtons: 3,
  buttonTitle: 20,
  listButtonLabel: 20,
  maxListRows: 10,
  maxListSections: 10,
  sectionTitle: 24,
  rowTitle: 24,
  rowDescription: 72,
  replyId: 200,
  maxDocumentBytes: 5 * 1024 * 1024, // our own cap for PDFs (WhatsApp allows far more)
} as const;

/** Returns a list of limit violations; an empty list means the message is valid. */
export function validateOutgoing(message: OutgoingMessage): string[] {
  const problems: string[] = [];
  const len = (label: string, value: string | undefined, max: number, min = 1) => {
    if (value === undefined) return;
    if (value.trim().length < min) problems.push(`${label} is empty`);
    if (value.length > max) problems.push(`${label} exceeds ${max} characters (${value.length})`);
  };
  const ids = new Set<string>();
  const checkId = (label: string, id: string) => {
    len(label, id, LIMITS.replyId);
    if (ids.has(id)) problems.push(`${label} "${id}" is duplicated`);
    ids.add(id);
  };

  switch (message.type) {
    case 'text':
      len('text', message.text, LIMITS.textBody);
      break;
    case 'buttons':
      len('body', message.body, LIMITS.interactiveBody);
      len('footer', message.footer, LIMITS.footer);
      if (message.buttons.length < 1 || message.buttons.length > LIMITS.maxButtons) {
        problems.push(`buttons must number 1-${LIMITS.maxButtons} (got ${message.buttons.length})`);
      }
      const titles = new Set<string>();
      message.buttons.forEach((b, i) => {
        len(`buttons[${i}].title`, b.title, LIMITS.buttonTitle);
        checkId(`buttons[${i}].id`, b.id);
        if (titles.has(b.title)) problems.push(`button title "${b.title}" is duplicated`);
        titles.add(b.title);
      });
      break;
    case 'list': {
      len('body', message.body, LIMITS.interactiveBody);
      len('footer', message.footer, LIMITS.footer);
      len('buttonLabel', message.buttonLabel, LIMITS.listButtonLabel);
      if (message.sections.length < 1 || message.sections.length > LIMITS.maxListSections) {
        problems.push(`sections must number 1-${LIMITS.maxListSections}`);
      }
      const totalRows = message.sections.reduce((n, s) => n + s.rows.length, 0);
      if (totalRows < 1 || totalRows > LIMITS.maxListRows) {
        problems.push(`list must have 1-${LIMITS.maxListRows} rows in total (got ${totalRows})`);
      }
      message.sections.forEach((s, si) => {
        if (message.sections.length > 1) len(`sections[${si}].title`, s.title, LIMITS.sectionTitle);
        else if (s.title) len(`sections[${si}].title`, s.title, LIMITS.sectionTitle);
        if (s.rows.length === 0) problems.push(`sections[${si}] has no rows`);
        s.rows.forEach((r, ri) => {
          len(`sections[${si}].rows[${ri}].title`, r.title, LIMITS.rowTitle);
          len(`sections[${si}].rows[${ri}].description`, r.description, LIMITS.rowDescription);
          checkId(`sections[${si}].rows[${ri}].id`, r.id);
        });
      });
      break;
    }
    case 'template':
      if (!/^[a-z0-9_]{1,512}$/.test(message.templateName)) problems.push('templateName is invalid');
      break;
    case 'document':
      if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}\.pdf$/.test(message.fileName)) problems.push('fileName is invalid');
      len('caption', message.caption, LIMITS.textBody);
      if (message.data.length < 5 || message.data.length > LIMITS.maxDocumentBytes) problems.push(`document must be 1-${LIMITS.maxDocumentBytes} bytes`);
      else if (message.data.subarray(0, 5).toString('latin1') !== '%PDF-') problems.push('document is not a PDF');
      break;
  }
  return problems;
}
