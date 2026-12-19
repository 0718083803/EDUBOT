import { E164_REGEX } from '../phone.js';
import type { IncomingMessage, OutgoingMessage } from './types.js';

/**
 * Pure helpers for the linked-device (WhatsApp Web) provider. Kept free of the WhatsApp library
 * so they can be unit-tested without a connection.
 */

/** The subset of a WhatsApp Web message EDUBOT reads. */
export interface LinkedMessageLike {
  key: { id?: string | null; remoteJid?: string | null; remoteJidAlt?: string | null; fromMe?: boolean | null };
  messageTimestamp?: number | { toNumber(): number } | null;
  /** Already unwrapped (ephemeral / view-once wrappers removed). */
  message?: Record<string, unknown> | null;
}

/** Messages older than this are not answered (e.g. a backlog after the PC was off for days). */
export const MAX_MESSAGE_AGE_MS = 24 * 60 * 60 * 1000;

/** Message kinds that never get a reply: reactions, edits, deletions, system/protocol notices. */
const SILENT_KINDS = new Set([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'keepInChatMessage',
  'editedMessage',
  'encReactionMessage',
]);

const UNSUPPORTED_NAMES: Record<string, string> = {
  imageMessage: 'image',
  audioMessage: 'audio',
  videoMessage: 'video',
  ptvMessage: 'video',
  documentMessage: 'document',
  documentWithCaptionMessage: 'document',
  stickerMessage: 'sticker',
  locationMessage: 'location',
  liveLocationMessage: 'location',
  contactMessage: 'contacts',
  contactsArrayMessage: 'contacts',
};

export const isPersonalChat = (jid: string | null | undefined): jid is string =>
  !!jid && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));

/** '263771234567@s.whatsapp.net' or '263771234567:12@s.whatsapp.net' → '+263771234567'. */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
  const digits = jid.split('@')[0]!.split(':')[0]!;
  const e164 = `+${digits}`;
  return E164_REGEX.test(e164) ? e164 : null;
}

/**
 * Stable sender id. A real phone number when WhatsApp shares it; otherwise WhatsApp's private
 * id (LID) digits, which identify the chat without revealing the number. Only used for
 * sessions, hashing and routing the reply back — never shown or logged.
 */
export function senderId(jid: string, phone: string | null): string | null {
  if (phone) return phone;
  if (!jid.endsWith('@lid')) return null;
  const digits = jid.split('@')[0]!.split(':')[0]!.replace(/\D/g, '').slice(-15);
  const id = `+${digits}`;
  return E164_REGEX.test(id) ? id : null;
}

function timestampMs(ts: LinkedMessageLike['messageTimestamp']): number | null {
  if (ts == null) return null;
  const n = typeof ts === 'number' ? ts : ts.toNumber();
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

/**
 * Turns a received WhatsApp Web message into EDUBOT's IncomingMessage, or null when EDUBOT must
 * stay silent: own messages, groups, status updates, channels, reactions/edits, empty text, or
 * messages older than 24 hours.
 */
export function toIncomingLinked(m: LinkedMessageLike, from: string | null, now = Date.now(), confirmed = true): IncomingMessage | null {
  if (m.key.fromMe || !m.key.id || !from || !isPersonalChat(m.key.remoteJid)) return null;
  const content = m.message;
  if (!content) return null;
  const sentAt = timestampMs(m.messageTimestamp) ?? now;
  if (now - sentAt > MAX_MESSAGE_AGE_MS) return null;

  const base = { id: `wa-${m.key.id}`, from, timestamp: new Date(sentAt).toISOString(), ...(confirmed ? {} : { senderUnconfirmed: true as const }) };
  const kinds = Object.keys(content).filter((k) => content[k] != null);

  const text =
    (typeof content['conversation'] === 'string' && content['conversation']) ||
    (content['extendedTextMessage'] as { text?: unknown } | undefined)?.text;
  if (typeof text === 'string') {
    const body = text.trim();
    return body ? { ...base, type: 'text', text: body.slice(0, 4096) } : null;
  }

  const media = kinds.find((k) => k in UNSUPPORTED_NAMES);
  if (media) return { ...base, type: 'unsupported', unsupportedKind: UNSUPPORTED_NAMES[media]! };
  if (kinds.length === 0 || kinds.every((k) => SILENT_KINDS.has(k))) return null;
  const other = kinds.find((k) => !SILENT_KINDS.has(k))!;
  return { ...base, type: 'unsupported', unsupportedKind: other.replace(/Message$/, '').slice(0, 32) };
}

/**
 * WhatsApp Web accounts can't send real buttons or lists, so they become plain text.
 * EDUBOT is text-first, and parents can type any option title or (for a clarification) its number.
 */
export function toPlainText(m: OutgoingMessage): string {
  switch (m.type) {
    case 'text':
      return m.text;
    case 'buttons':
      return [m.body, '', ...m.buttons.map((b) => `• ${b.title}`), ...(m.footer ? ['', `_${m.footer}_`] : [])].join('\n').slice(0, 4096);
    case 'list': {
      // Skip options the text already shows (a clarification numbers them in its body), and a
      // lone "Main menu" row: parents can always type "menu".
      const body = m.body.toLowerCase();
      let rows = m.sections.flatMap((s) => s.rows).filter((r) => !body.includes(r.title.toLowerCase()));
      if (rows.every((r) => r.title.toLowerCase() === 'main menu')) rows = [];
      const lines = rows.map((r) => `• ${r.title}${r.description ? ` — ${r.description}` : ''}`);
      return [m.body, ...(lines.length ? ['', ...lines] : []), ...(m.footer ? ['', `_${m.footer}_`] : [])].join('\n').slice(0, 4096);
    }
    case 'template':
      throw new Error('Template messages are not available on a linked WhatsApp account');
    case 'document':
      return m.caption ?? '';
  }
}
