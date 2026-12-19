import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isMetaConfigured, type AppConfig } from '../config.js';
import { AppError } from '../errors.js';
import { E164_REGEX } from '../phone.js';
import type { WhatsAppProvider } from './provider.js';
import type {
  DeliveryStatus,
  IncomingMessage,
  OutgoingMessage,
  ParsedWebhook,
  SendResult,
  StatusUpdate,
  SubscriptionResponse,
  WebhookRequest,
} from './types.js';

/**
 * Meta WhatsApp Cloud API provider.
 *
 *  send()               POST https://graph.facebook.com/{version}/{PHONE_NUMBER_ID}/messages (Bearer token)
 *  verifySubscription() GET /webhook handshake: hub.mode=subscribe + hub.verify_token → echo hub.challenge
 *  parseWebhook()       checks X-Hub-Signature-256 (HMAC-SHA256 of the RAW body with the app secret)
 *                       BEFORE reading anything, then maps Meta's payload to IncomingMessage / StatusUpdate
 *
 * Security:
 *  - unsigned or wrongly signed webhooks are rejected (401) — nobody can inject fake messages
 *  - events for any other phone number on the same WhatsApp Business account are ignored
 *  - the access token, app secret and verify token never appear in errors or logs
 *  - message text is never put into errors (errors can reach logs)
 */

export const GRAPH_BASE_URL = 'https://graph.facebook.com';
const SEND_TIMEOUT_MS = 10_000;
/** Retries only when Meta clearly did NOT accept the message (429 / 5xx), so replies are never doubled. */
const RETRY_DELAYS_MS = [500, 1500];

export interface MetaProviderOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
}

export class MetaCloudProvider implements WhatsAppProvider {
  readonly name = 'meta' as const;
  readonly supportsDocuments = false; // needs a media upload first: a later stage
  private readonly configured: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly baseUrl: string;

  constructor(
    private readonly config: AppConfig,
    options: MetaProviderOptions = {},
  ) {
    this.configured = isMetaConfigured(config);
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.baseUrl = options.baseUrl ?? GRAPH_BASE_URL;
  }

  // ---------------------------------------------------------------- sending

  async send(message: OutgoingMessage): Promise<SendResult> {
    this.requireConfigured();
    const url = `${this.baseUrl}/${this.config.META_API_VERSION}/${this.config.META_PHONE_NUMBER_ID}/messages`;
    const body = JSON.stringify(toGraphMessage(message));

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.META_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
      } catch (err) {
        // Network error or timeout: Meta MAY have accepted it, so never retry (no double replies).
        throw new AppError(502, 'meta_unreachable', 'Could not reach WhatsApp', { cause: err });
      }

      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> };
        const messageId = data.messages?.[0]?.id;
        if (!messageId) throw new AppError(502, 'meta_bad_response', 'WhatsApp returned an unexpected response');
        return { messageId };
      }

      const retryable = res.status === 429 || res.status >= 500;
      const delay = RETRY_DELAYS_MS[attempt];
      if (retryable && delay !== undefined) {
        await this.sleep(delay);
        continue;
      }
      throw await metaApiError(res);
    }
  }

  // ---------------------------------------------------------------- webhook handshake

  verifySubscription(query: Record<string, unknown>): SubscriptionResponse {
    this.requireConfigured();
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      mode === 'subscribe' &&
      typeof token === 'string' &&
      typeof challenge === 'string' &&
      /^[A-Za-z0-9_-]{1,200}$/.test(challenge) &&
      safeEqual(token, this.config.META_VERIFY_TOKEN!)
    ) {
      return { status: 200, body: challenge };
    }
    return { status: 403, body: 'Forbidden' };
  }

  // ---------------------------------------------------------------- incoming webhook

  parseWebhook(request: WebhookRequest): ParsedWebhook {
    this.requireConfigured();
    this.verifySignature(request);

    let json: unknown;
    try {
      json = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'invalid_json', 'Request body is not valid JSON');
    }
    const parsed = metaWebhookSchema.safeParse(json);
    if (!parsed.success) throw new AppError(400, 'invalid_payload', 'Unrecognised webhook payload');

    const messages: IncomingMessage[] = [];
    const statuses: StatusUpdate[] = [];
    for (const entry of parsed.data.entry) {
      for (const change of entry.changes) {
        if (change.field !== 'messages' || !change.value) continue;
        const value = change.value;
        // Only events for OUR number; a WhatsApp Business account can hold several numbers.
        if (value.metadata?.phone_number_id !== this.config.META_PHONE_NUMBER_ID) continue;
        for (const m of value.messages ?? []) {
          const mapped = toIncoming(m);
          if (mapped) messages.push(mapped);
        }
        for (const s of value.statuses ?? []) {
          const mapped = toStatus(s);
          if (mapped) statuses.push(mapped);
        }
      }
    }
    return { messages, statuses };
  }

  private verifySignature(request: WebhookRequest): void {
    const header = request.headers['x-hub-signature-256'];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) {
      throw new AppError(401, 'invalid_signature', 'Invalid signature');
    }
    const expected = 'sha256=' + createHmac('sha256', this.config.META_APP_SECRET!).update(request.rawBody).digest('hex');
    if (!safeEqual(signature.toLowerCase(), expected)) {
      throw new AppError(401, 'invalid_signature', 'Invalid signature');
    }
  }

  private requireConfigured(): void {
    if (!this.configured) throw new AppError(503, 'provider_not_configured', 'WhatsApp Cloud API is not configured');
  }
}

// ==================================================================== helpers

/** Constant-time string comparison (hashing first makes lengths equal). */
function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'cmp').update(a).digest();
  const hb = createHmac('sha256', 'cmp').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Meta's error code is safe to log (a number); its message is not (it can echo content). */
async function metaApiError(res: Response): Promise<AppError> {
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: number } };
  const metaCode = typeof data.error?.code === 'number' ? data.error.code : undefined;
  // safeError() logs this as errorCode, so Meta's numeric code (e.g. meta_131047) reaches the logs.
  const code = metaCode !== undefined ? `meta_${metaCode}` : `meta_http_${res.status}`;
  return new AppError(502, code, 'WhatsApp rejected the message');
}

/** Meta wants the number without '+'. */
const toWaId = (e164: string) => e164.replace(/^\+/, '');

export function toGraphMessage(m: OutgoingMessage): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: toWaId(m.to) };
  switch (m.type) {
    case 'text':
      return { ...base, type: 'text', text: { body: m.text, preview_url: false } };
    case 'buttons':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: m.body },
          ...(m.footer ? { footer: { text: m.footer } } : {}),
          action: { buttons: m.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
        },
      };
    case 'list':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: m.body },
          ...(m.footer ? { footer: { text: m.footer } } : {}),
          action: {
            button: m.buttonLabel,
            sections: m.sections.map((s) => ({
              title: s.title,
              rows: s.rows.map((r) => ({ id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) })),
            })),
          },
        },
      };
    case 'document':
      // Meta needs a media upload first (and keeps the file for a while): a later stage.
      throw new AppError(501, 'documents_not_supported', 'PDF documents are not sent through Meta yet');
    case 'template':
      return {
        ...base,
        type: 'template',
        template: {
          name: m.templateName,
          language: { code: m.language },
          ...(m.params.length
            ? { components: [{ type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) }] }
            : {}),
        },
      };
  }
}

// ---- incoming payload (only the fields EDUBOT uses; everything else is ignored)

const metaMessageSchema = z
  .object({
    from: z.string(),
    id: z.string().min(1).max(256),
    timestamp: z.string().optional(),
    type: z.string(),
    text: z.object({ body: z.string() }).partial().optional(),
    interactive: z
      .object({
        type: z.string(),
        button_reply: z.object({ id: z.string(), title: z.string().optional() }).optional(),
        list_reply: z.object({ id: z.string(), title: z.string().optional() }).optional(),
      })
      .optional(),
    button: z.object({ text: z.string().optional(), payload: z.string().optional() }).optional(),
  })
  .passthrough();

const metaStatusSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    timestamp: z.string().optional(),
    recipient_id: z.string().optional(),
    errors: z.array(z.object({ code: z.number().optional() }).passthrough()).optional(),
  })
  .passthrough();

const metaWebhookSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z
    .array(
      z.object({
        changes: z.array(
          z.object({
            field: z.string(),
            value: z
              .object({
                metadata: z.object({ phone_number_id: z.string() }).partial().optional(),
                messages: z.array(z.unknown()).optional(),
                statuses: z.array(z.unknown()).optional(),
              })
              .passthrough()
              .optional(),
          }),
        ),
      }),
    )
    .max(100),
});

/** Message types EDUBOT quietly ignores (no reply): reactions, edits/system notices, deletions. */
const IGNORED_TYPES = new Set(['reaction', 'system', 'ephemeral', 'revoked', 'request_welcome']);

function isoFromUnix(ts: string | undefined): string {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

function toIncoming(raw: unknown): IncomingMessage | null {
  const parsed = metaMessageSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  const from = `+${m.from.replace(/\D/g, '')}`;
  if (!E164_REGEX.test(from)) return null;
  const base = { id: m.id, from, timestamp: isoFromUnix(m.timestamp) };

  if (IGNORED_TYPES.has(m.type)) return null;
  if (m.type === 'text') {
    const body = m.text?.body?.trim();
    return body ? { ...base, type: 'text', text: body.slice(0, 4096) } : null;
  }
  if (m.type === 'interactive') {
    const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
    if (!reply?.id) return null;
    return { ...base, type: 'interactive', replyId: reply.id, ...(reply.title ? { replyTitle: reply.title } : {}) };
  }
  if (m.type === 'button') {
    // Quick-reply button on a template message: treat its label as typed text.
    const label = m.button?.text?.trim();
    return label ? { ...base, type: 'text', text: label.slice(0, 4096) } : null;
  }
  // image, audio, video, document, sticker, location, contacts, unsupported, …
  return { ...base, type: 'unsupported', unsupportedKind: m.type.slice(0, 32) };
}

const STATUSES: ReadonlySet<string> = new Set<DeliveryStatus>(['sent', 'delivered', 'read', 'failed']);

function toStatus(raw: unknown): StatusUpdate | null {
  const parsed = metaStatusSchema.safeParse(raw);
  if (!parsed.success || !STATUSES.has(parsed.data.status)) return null;
  const s = parsed.data;
  const code = s.errors?.[0]?.code;
  return {
    messageId: s.id,
    status: s.status as DeliveryStatus,
    recipient: s.recipient_id ? `+${s.recipient_id.replace(/\D/g, '')}` : '',
    timestamp: isoFromUnix(s.timestamp),
    ...(code !== undefined ? { errorCode: String(code) } : {}),
  };
}
