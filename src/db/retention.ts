import type { DB } from './index.js';

export interface PurgeResult {
  messageLog: number;
  sessions: number;
  webhookEvents: number;
}

/**
 * Deletes data past its retention period:
 *  - message_log metadata older than retentionDays
 *  - expired conversation sessions
 *  - webhook dedupe records older than retentionDays
 */
export function purgeExpiredData(db: DB, retentionDays: number, now: Date = new Date()): PurgeResult {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const nowIso = now.toISOString();
  return db.transaction(() => ({
    messageLog: db.prepare('DELETE FROM message_log WHERE created_at < ?').run(cutoff).changes,
    sessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso).changes,
    webhookEvents: db.prepare('DELETE FROM webhook_events WHERE created_at < ?').run(cutoff).changes,
  }))();
}
