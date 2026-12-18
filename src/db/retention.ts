import type { DB } from './index.js';
import { getIntSetting } from './settings.js';
import { FEEDBACK_RETENTION_DAYS } from '../esms/feedback.js';
import { IDEMPOTENCY_RETENTION_DAYS } from '../esms/idempotency.js';
import { SNAPSHOT_PART_TTL_MS } from '../esms/snapshot.js';
import { SUGGESTION_RETENTION_DAYS } from '../bot/teaching.js';
import { UNANSWERED_RETENTION_DAYS } from './unanswered.js';

export interface PurgeResult {
  messageLog: number;
  sessions: number;
  webhookEvents: number;
  unanswered: number;
  suggestions: number;
  accessLog: number;
  codes: number;
  esms: number;
}

/**
 * Deletes data past its retention period:
 *  - message_log metadata older than retentionDays
 *  - expired conversation sessions
 *  - webhook dedupe records older than retentionDays
 *  - unanswered questions older than UNANSWERED_RETENTION_DAYS (30)
 *  - undecided tester suggestions older than SUGGESTION_RETENTION_DAYS (60)
 *  - record_access_log older than access_log_retention_days (setting, 365)
 *  - unused verification codes that expired or were cancelled more than 7 days ago
 *  - ESMS integration: accepted request keys after 8 days, feedback after 30 days, unfinished snapshot parts after 1 hour
 */
export function purgeExpiredData(db: DB, retentionDays: number, now: Date = new Date()): PurgeResult {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const nowIso = now.toISOString();
  const accessDays = getIntSetting(db, 'access_log_retention_days', 365, 30, 3650);
  const accessCutoff = new Date(now.getTime() - accessDays * 86_400_000).toISOString();
  const codeCutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const suggestionCutoff = new Date(now.getTime() - SUGGESTION_RETENTION_DAYS * 86_400_000).toISOString();
  const unansweredCutoff = new Date(now.getTime() - UNANSWERED_RETENTION_DAYS * 86_400_000).toISOString();
  return db.transaction(() => ({
    messageLog: db.prepare('DELETE FROM message_log WHERE created_at < ?').run(cutoff).changes,
    sessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso).changes,
    webhookEvents: db.prepare('DELETE FROM webhook_events WHERE created_at < ?').run(cutoff).changes,
    unanswered: db.prepare('DELETE FROM unanswered_questions WHERE created_at < ?').run(unansweredCutoff).changes,
    suggestions: db.prepare('DELETE FROM teaching_suggestions WHERE created_at < ?').run(suggestionCutoff).changes,
    accessLog: db.prepare('DELETE FROM record_access_log WHERE created_at < ?').run(accessCutoff).changes,
    esms:
      db.prepare('DELETE FROM esms_requests WHERE created_at < ?').run(new Date(now.getTime() - IDEMPOTENCY_RETENTION_DAYS * 86_400_000).toISOString()).changes +
      db.prepare('DELETE FROM esms_feedback WHERE created_at < ?').run(new Date(now.getTime() - FEEDBACK_RETENTION_DAYS * 86_400_000).toISOString()).changes +
      db.prepare('DELETE FROM esms_snapshot_parts WHERE received_at < ?').run(new Date(now.getTime() - SNAPSHOT_PART_TTL_MS).toISOString()).changes,
    codes: db
      .prepare('DELETE FROM guardian_verifications WHERE verified_at IS NULL AND (expires_at < ? OR revoked_at < ?)')
      .run(codeCutoff, codeCutoff).changes,
  }))();
}
