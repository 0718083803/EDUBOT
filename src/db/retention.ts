import type { DB } from './index.js';
import { SUGGESTION_RETENTION_DAYS } from '../bot/teaching.js';
import { UNANSWERED_RETENTION_DAYS } from './unanswered.js';

export interface PurgeResult {
  messageLog: number;
  sessions: number;
  webhookEvents: number;
  unanswered: number;
  suggestions: number;
}

/**
 * Deletes data past its retention period:
 *  - message_log metadata older than retentionDays
 *  - expired conversation sessions
 *  - webhook dedupe records older than retentionDays
 *  - unanswered questions older than UNANSWERED_RETENTION_DAYS (30)
 *  - undecided tester suggestions older than SUGGESTION_RETENTION_DAYS (60)
 */
export function purgeExpiredData(db: DB, retentionDays: number, now: Date = new Date()): PurgeResult {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const nowIso = now.toISOString();
  const suggestionCutoff = new Date(now.getTime() - SUGGESTION_RETENTION_DAYS * 86_400_000).toISOString();
  const unansweredCutoff = new Date(now.getTime() - UNANSWERED_RETENTION_DAYS * 86_400_000).toISOString();
  return db.transaction(() => ({
    messageLog: db.prepare('DELETE FROM message_log WHERE created_at < ?').run(cutoff).changes,
    sessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso).changes,
    webhookEvents: db.prepare('DELETE FROM webhook_events WHERE created_at < ?').run(cutoff).changes,
    unanswered: db.prepare('DELETE FROM unanswered_questions WHERE created_at < ?').run(unansweredCutoff).changes,
    suggestions: db.prepare('DELETE FROM teaching_suggestions WHERE created_at < ?').run(suggestionCutoff).changes,
  }))();
}
