import type { Logger } from 'pino';
import type { DB } from '../db/index.js';
import { safeError } from '../logger.js';
import { hashPhone } from '../phone.js';
import type { WhatsAppProvider } from '../whatsapp/provider.js';
import type { IncomingMessage, OutgoingMessage, ParsedWebhook } from '../whatsapp/types.js';
import { routeMessage } from './router.js';

export interface PipelineDeps {
  db: DB;
  provider: WhatsAppProvider;
  logger: Logger;
  schoolName: string;
  phoneHashSecret: string;
}

export interface HandleResult {
  duplicate: boolean;
  replies: number;
}

/**
 * THE single path every incoming WhatsApp message takes, whether it arrived through
 * POST /webhook (Meta, Phase 7) or the local simulator. There is no separate test bot.
 *
 *   dedupe (webhook_events) → metadata log → router → provider.send() → metadata log
 */
export async function handleIncoming(deps: PipelineDeps, message: IncomingMessage): Promise<HandleResult> {
  const { db, provider, logger } = deps;

  const inserted = db
    .prepare('INSERT OR IGNORE INTO webhook_events (provider, event_id, event_type) VALUES (?, ?, ?)')
    .run(provider.name, message.id, 'message');
  if (inserted.changes === 0) {
    logger.info({ provider: provider.name }, 'duplicate message ignored');
    return { duplicate: true, replies: 0 };
  }

  logMessageMeta(deps, message.from, 'inbound', message.type);

  const replies = routeMessage(message, { schoolName: deps.schoolName });
  for (const reply of replies) {
    await sendAndLog(deps, reply);
  }
  return { duplicate: false, replies: replies.length };
}

/** Processes everything in a parsed webhook. Status updates are acknowledged only (tracking: Phase 5). */
export async function handleWebhook(deps: PipelineDeps, parsed: ParsedWebhook): Promise<void> {
  for (const message of parsed.messages) {
    try {
      await handleIncoming(deps, message);
    } catch (err) {
      // One bad message must not block the rest of the batch.
      deps.logger.error({ error: safeError(err), provider: deps.provider.name }, 'failed to handle incoming message');
    }
  }
  if (parsed.statuses.length > 0) {
    deps.logger.debug({ count: parsed.statuses.length }, 'status updates received (tracking not enabled until Phase 5)');
  }
}

async function sendAndLog(deps: PipelineDeps, reply: OutgoingMessage): Promise<void> {
  await deps.provider.send(reply);
  const kind = reply.type === 'text' ? 'text' : reply.type === 'template' ? 'template' : 'interactive';
  logMessageMeta(deps, reply.to, 'outbound', kind);
}

function logMessageMeta(
  deps: PipelineDeps,
  phone: string,
  direction: 'inbound' | 'outbound',
  kind: 'text' | 'interactive' | 'template',
): void {
  deps.db
    .prepare('INSERT INTO message_log (phone_hash, direction, kind, provider) VALUES (?, ?, ?, ?)')
    .run(hashPhone(phone, deps.phoneHashSecret), direction, kind, deps.provider.name);
}
