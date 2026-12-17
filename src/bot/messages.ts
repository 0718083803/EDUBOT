import { LIMITS } from '../whatsapp/limits.js';
import type { ListSection, OutgoingMessage, ReplyButton } from '../whatsapp/types.js';

/**
 * Message builders. All bot replies are built here so that:
 *  - text that could exceed WhatsApp limits is shortened with "…"
 *  - structural limits (rows, buttons) are programming errors and throw
 *  - the SAMPLE warning is added centrally whenever sample content is loaded
 */

export const SAMPLE_FOOTER = '⚠️ SAMPLE content – not official school info';

export interface MessageCtx {
  to: string;
  isSample: boolean;
}

/** Shortens to max UTF-16 units without splitting emoji/surrogate pairs. */
export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = '';
  for (const ch of value) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

export function text(ctx: MessageCtx, body: string): OutgoingMessage {
  const suffix = ctx.isSample ? `\n\n${SAMPLE_FOOTER}` : '';
  return { to: ctx.to, type: 'text', text: truncate(body, LIMITS.textBody - suffix.length) + suffix };
}

export function buttons(ctx: MessageCtx, body: string, items: ReplyButton[]): OutgoingMessage {
  if (items.length < 1 || items.length > LIMITS.maxButtons) throw new Error(`buttons(): ${items.length} buttons`);
  return {
    to: ctx.to,
    type: 'buttons',
    body: truncate(body, LIMITS.interactiveBody),
    buttons: items.map((b) => ({ id: b.id, title: truncate(b.title, LIMITS.buttonTitle) })),
    ...(ctx.isSample ? { footer: SAMPLE_FOOTER } : {}),
  };
}

export function list(ctx: MessageCtx, body: string, buttonLabel: string, sections: ListSection[]): OutgoingMessage {
  const rows = sections.reduce((n, s) => n + s.rows.length, 0);
  if (rows < 1 || rows > LIMITS.maxListRows) throw new Error(`list(): ${rows} rows`);
  return {
    to: ctx.to,
    type: 'list',
    body: truncate(body, LIMITS.interactiveBody),
    buttonLabel: truncate(buttonLabel, LIMITS.listButtonLabel),
    sections: sections
      .filter((s) => s.rows.length > 0)
      .map((s) => ({
        title: truncate(s.title, LIMITS.sectionTitle),
        rows: s.rows.map((r) => ({
          id: r.id,
          title: truncate(r.title, LIMITS.rowTitle),
          ...(r.description ? { description: truncate(r.description, LIMITS.rowDescription) } : {}),
        })),
      })),
    ...(ctx.isSample ? { footer: SAMPLE_FOOTER } : {}),
  };
}

/** The reply options a message offers (used to decide which taps are honoured next). */
export function optionsOf(message: OutgoingMessage): Array<{ id: string; title: string }> {
  if (message.type === 'buttons') return message.buttons.map((b) => ({ id: b.id, title: b.title }));
  if (message.type === 'list') return message.sections.flatMap((s) => s.rows.map((r) => ({ id: r.id, title: r.title })));
  return [];
}
