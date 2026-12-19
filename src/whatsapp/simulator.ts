import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { phoneSchema } from '../phone.js';
import type { WhatsAppProvider } from './provider.js';
import type {
  IncomingMessage,
  OutgoingMessage,
  ParsedWebhook,
  SendResult,
  SubscriptionResponse,
  WebhookRequest,
} from './types.js';

/**
 * Local stand-in for WhatsApp. Implements the same WhatsAppProvider interface as Meta:
 *  - send() stores the outbound message in an in-memory transcript instead of calling WhatsApp
 *  - parseWebhook() accepts a simple JSON payload, so POST /webhook works end-to-end locally
 *
 * Transcripts live in memory only (lost on restart) and are capped per phone.
 * Development/testing only — config validation forbids it in production.
 */

/** How the simulator keeps a sent PDF: in memory only, as base64 the chat UI can open. */
export interface SimDocument {
  to: string;
  type: 'document';
  fileName: string;
  caption?: string;
  bytes: number;
  pdfBase64: string;
}

export type TranscriptEntry =
  | { direction: 'inbound'; at: string; message: IncomingMessage }
  | { direction: 'outbound'; at: string; messageId: string; message: Exclude<OutgoingMessage, { type: 'document' }> | SimDocument };

const MAX_ENTRIES_PER_PHONE = 200;

export const UNSUPPORTED_KINDS = ['image', 'audio', 'video', 'document', 'location', 'sticker', 'contacts'] as const;

/** Simulator webhook payload: { messages: [{ from, text } | { from, replyId, replyTitle? } | { from, unsupported }] } */
export const simulatorInboundSchema = z
  .object({
    id: z.string().min(1).max(100).optional(),
    from: phoneSchema,
    text: z.string().min(1).max(4096).optional(),
    replyId: z.string().min(1).max(256).optional(),
    replyTitle: z.string().max(100).optional(),
    unsupported: z.enum(UNSUPPORTED_KINDS).optional(),
  })
  .refine((m) => [m.text, m.replyId, m.unsupported].filter(Boolean).length === 1, {
    message: 'Provide exactly one of "text", "replyId" or "unsupported"',
  });

const simulatorWebhookSchema = z.object({ messages: z.array(simulatorInboundSchema).min(1).max(50) });

export type SimulatorInbound = z.infer<typeof simulatorInboundSchema>;

export function toIncomingMessage(input: SimulatorInbound): IncomingMessage {
  const base = { id: input.id ?? `sim-${randomUUID()}`, from: input.from, timestamp: new Date().toISOString() };
  if (input.unsupported) return { ...base, type: 'unsupported', unsupportedKind: input.unsupported };
  return input.replyId
    ? { ...base, type: 'interactive', replyId: input.replyId, ...(input.replyTitle ? { replyTitle: input.replyTitle } : {}) }
    : { ...base, type: 'text', text: input.text ?? '' };
}

export class SimulatorProvider implements WhatsAppProvider {
  readonly name = 'simulator' as const;
  readonly supportsDocuments = true;
  private readonly transcripts = new Map<string, TranscriptEntry[]>();

  async send(message: OutgoingMessage): Promise<SendResult> {
    const messageId = `sim-out-${randomUUID()}`;
    const kept =
      message.type === 'document'
        ? {
            to: message.to,
            type: 'document' as const,
            fileName: message.fileName,
            ...(message.caption ? { caption: message.caption } : {}),
            bytes: message.data.length,
            pdfBase64: message.data.toString('base64'),
          }
        : message;
    this.append(message.to, { direction: 'outbound', at: new Date().toISOString(), messageId, message: kept });
    return { messageId };
  }

  parseWebhook(request: WebhookRequest): ParsedWebhook {
    let json: unknown;
    try {
      json = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'invalid_json', 'Request body is not valid JSON');
    }
    const parsed = simulatorWebhookSchema.safeParse(json);
    if (!parsed.success) throw new AppError(400, 'invalid_payload', 'Webhook payload is not in the expected format');
    return { messages: parsed.data.messages.map(toIncomingMessage), statuses: [] };
  }

  verifySubscription(_query: Record<string, unknown>): SubscriptionResponse {
    // No handshake needed locally; respond like a healthy endpoint.
    return { status: 200, body: 'simulator' };
  }

  /** Record a message the simulated user sent, so the chat UI can show both sides. */
  recordInbound(message: IncomingMessage): void {
    this.append(message.from, { direction: 'inbound', at: new Date().toISOString(), message });
  }

  transcript(phone: string): TranscriptEntry[] {
    return [...(this.transcripts.get(phone) ?? [])];
  }

  clear(phone: string): void {
    this.transcripts.delete(phone);
  }

  private append(phone: string, entry: TranscriptEntry): void {
    const list = this.transcripts.get(phone) ?? [];
    list.push(entry);
    if (list.length > MAX_ENTRIES_PER_PHONE) list.splice(0, list.length - MAX_ENTRIES_PER_PHONE);
    this.transcripts.set(phone, list);
  }
}
