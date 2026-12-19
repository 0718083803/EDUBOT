import { renderJob } from '../documents/data.js';
import type { Logger } from 'pino';
import type { DB } from '../db/index.js';
import { recordUnanswered } from '../db/unanswered.js';
import { contentWords } from './search.js';
import type { StudentServices } from '../students/service.js';
import type { Teaching } from './teaching.js';

/** Outcomes of a typed question (search answer, choice, several answers, or "don't know"). */
const isQuestionOutcome = (outcome: string) =>
  (outcome.startsWith('search:') && outcome !== 'search:students') || outcome === 'none';
import { safeError } from '../logger.js';
import { hashPhone } from '../phone.js';
import { validateOutgoing } from '../whatsapp/limits.js';
import type { WhatsAppProvider } from '../whatsapp/provider.js';
import type { IncomingMessage, OutgoingMessage, ParsedWebhook } from '../whatsapp/types.js';
import { loadBotContext } from './content.js';
import { RATE_LIMIT_NOTICE, type RateLimiter } from './rateLimit.js';
import { text } from './messages.js';
import { routeMessage, type Router } from './router.js';
import { loadSession, saveSession } from './session.js';

export interface PipelineDeps {
  db: DB;
  provider: WhatsAppProvider;
  logger: Logger;
  schoolName: string;
  phoneHashSecret: string;
  /** MESSAGE_LOG_RETENTION_DAYS — shown to users on the privacy screen. */
  retentionDays: number;
  /** Override for tests; defaults to routeMessage. */
  route?: Router;
  /** Override for tests; defaults to the real clock. */
  clock?: () => Date;
  /** Per-phone flood protection. Optional so unit tests can leave it out. */
  limiter?: RateLimiter;
  /** Tester teaching (TEACHING_ENABLED). Absent = switched off. */
  teaching?: Teaching;
  /** Phase 3 student services (STUDENT_SERVICES_ENABLED). Absent = "coming soon". */
  students?: StudentServices;
}

export interface HandleResult {
  duplicate: boolean;
  replies: number;
  /** Set when the per-phone rate limit stopped normal processing. */
  limited?: 'notify' | 'drop';
}

export const INVALID_REPLY_FALLBACK = 'Sorry, something went wrong showing that. Type *menu* to start again.';

/**
 * THE single path every incoming WhatsApp message takes, whether it arrived through
 * POST /webhook or the local simulator. There is no separate test bot.
 *
 *   ┌ one synchronous DB transaction ─────────────────────────────────────────┐
 *   │ dedupe (webhook_events) → load session + content → routeMessage (pure)  │
 *   │ → validate replies → save session → inbound metadata log                │
 *   └ commit ─────────────────────────────────────────────────────────────────┘
 *   then, OUTSIDE the transaction: provider.send() each reply → outbound metadata log
 *
 * No transaction is ever held open during a provider call. If routing or validation
 * throws, everything rolls back — including the dedupe record, so a redelivery can be
 * processed again.
 */
export async function handleIncoming(deps: PipelineDeps, message: IncomingMessage): Promise<HandleResult> {
  const { db, provider, logger } = deps;
  const route = deps.route ?? routeMessage;
  const now = (deps.clock ?? (() => new Date()))();

  if (deps.limiter) {
    const decision = deps.limiter.check(hashPhone(message.from, deps.phoneHashSecret), now.getTime());
    if (decision !== 'allow') {
      logger.warn({ decision }, 'rate limit reached for a sender');
      if (decision === 'notify') {
        const isSample = loadBotContext(db, { schoolName: deps.schoolName, retentionDays: deps.retentionDays }).isSample;
        await sendAndLog(deps, text({ to: message.from, isSample }, RATE_LIMIT_NOTICE));
      }
      return { duplicate: false, replies: decision === 'notify' ? 1 : 0, limited: decision };
    }
  }

  const prepared = db.transaction(() => {
    const inserted = db
      // ON CONFLICT ignores ONLY a repeated (provider, event_id). "INSERT OR IGNORE" would also
      // silently skip rows that break a CHECK rule and make them look like duplicates.
      .prepare(
        'INSERT INTO webhook_events (provider, event_id, event_type) VALUES (?, ?, ?) ON CONFLICT (provider, event_id) DO NOTHING',
      )
      .run(provider.name, message.id, 'message');
    if (inserted.changes === 0) return null;

    const session = loadSession(db, message.from, now);
    const content = loadBotContext(db, { schoolName: deps.schoolName, retentionDays: deps.retentionDays });

    // A tester's "teach: ..." is saved as a suggestion for the school; the session is left as is.
    const teachReply =
      message.type === 'text' && message.text && deps.teaching ? deps.teaching.handle(db, message.from, message.text, now) : null;
    if (teachReply !== null) {
      logMessageMeta(deps, message.from, 'inbound', 'text');
      return {
        replies: [text({ to: message.from, isSample: content.isSample }, teachReply)],
        trace: { screen: session.state.screen, outcome: 'teach' },
        isNew: session.isNew,
        unanswered: undefined,
        documents: [],
        isSample: content.isSample,
      };
    }

    // Student services first (verification, consent, records); otherwise the normal bot.
    const studentInput = { db, message, session, content, now, documents: provider.supportsDocuments };
    let result = deps.students?.handle(studentInput) ?? route({ message, session, content });
    // The normal bot recognised a request for a child's records ("results", "my son's report"):
    // with student services on, that starts the verified flow instead of "coming soon".
    if (deps.students && result.trace.outcome === 'search:students') result = deps.students.startRecords(studentInput);

    const replies = result.replies.map((reply) => {
      const problems = validateOutgoing(reply);
      if (problems.length === 0) return reply;
      // Problems name fields/limits only (no user text); content titles are not personal data.
      logger.error({ problems, screen: result.trace.screen }, 'reply violated WhatsApp limits; sent fallback instead');
      return text({ to: message.from, isSample: content.isSample }, INVALID_REPLY_FALLBACK);
    });

    saveSession(db, message.from, result.state, content.sessionMinutes, now);
    if (result.unanswered?.length) recordUnanswered(db, result.unanswered, now);
    logMessageMeta(deps, message.from, 'inbound', message.type === 'unsupported' ? 'other' : message.type);
    return { replies, trace: result.trace, isNew: session.isNew, unanswered: result.unanswered, documents: result.documents ?? [], isSample: content.isSample };
  })();

  if (!prepared) {
    logger.info({ provider: provider.name }, 'duplicate message ignored');
    return { duplicate: true, replies: 0 };
  }

  // Testers can teach after ANY reply to a question, including answers that admit a gap
  // ("daily hours are not yet available"): remember their last real question.
  if (deps.teaching && message.type === 'text' && message.text && isQuestionOutcome(prepared.trace.outcome)) {
    const question = prepared.unanswered?.length ? prepared.unanswered : [message.text];
    if (question.some((q) => contentWords(q).some((w) => /[a-z]/.test(w)))) deps.teaching.remember(message.from, question, now);
  }
  logger.debug({ ...prepared.trace, newSession: prepared.isNew, replies: prepared.replies.length }, 'message routed');
  for (const reply of prepared.replies) {
    await sendAndLog(deps, reply);
  }
  // PDFs: drawn in memory now that the transaction is closed, from data loaded after the access check.
  for (const job of prepared.documents) {
    let doc: OutgoingMessage;
    try {
      doc = await renderJob(job);
      const problems = validateOutgoing(doc);
      if (problems.length) throw new Error(`document check failed: ${problems.join('; ')}`);
    } catch (err) {
      logger.error({ error: safeError(err), kind: job.kind }, 'could not draw a PDF; told the parent instead');
      await sendAndLog(deps, text({ to: message.from, isSample: prepared.isSample }, DOCUMENT_FALLBACK));
      break;
    }
    await sendAndLog(deps, doc);
    logger.info({ kind: job.kind }, 'PDF sent');
  }
  return { duplicate: false, replies: prepared.replies.length + prepared.documents.length };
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

const DOCUMENT_FALLBACK = "Sorry, I couldn't make the PDF just now. Please try again later, or ask the school office.";

async function sendAndLog(deps: PipelineDeps, reply: OutgoingMessage): Promise<void> {
  await deps.provider.send(reply);
  const kind = reply.type === 'text' ? 'text' : reply.type === 'template' ? 'template' : reply.type === 'document' ? 'other' : 'interactive';
  logMessageMeta(deps, reply.to, 'outbound', kind);
}

function logMessageMeta(
  deps: PipelineDeps,
  phone: string,
  direction: 'inbound' | 'outbound',
  kind: 'text' | 'interactive' | 'template' | 'other',
): void {
  deps.db
    .prepare('INSERT INTO message_log (phone_hash, direction, kind, provider) VALUES (?, ?, ?, ?)')
    .run(hashPhone(phone, deps.phoneHashSecret), direction, kind, deps.provider.name);
}
