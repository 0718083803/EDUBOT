import type { DB } from '../db/index.js';

/**
 * The back-channel (contract §9): what ESMS must learn from EDUBOT. Refs only, kept 30 days.
 * Only guardians that came from ESMS produce feedback; others are ignored.
 */
export const FEEDBACK_RETENTION_DAYS = 30;
export const FEEDBACK_PAGE = 200;

export type FeedbackType = 'consent.changed' | 'guardian.verified' | 'sync.problem';

export function emitGuardianFeedback(db: DB, guardianId: number, type: 'consent.changed' | 'guardian.verified', data: Record<string, unknown>, now: Date): void {
  const row = db.prepare("SELECT external_ref FROM guardians WHERE id = ? AND source = 'esms'").get(guardianId) as { external_ref: string | null } | undefined;
  if (!row?.external_ref) return;
  db.prepare('INSERT INTO esms_feedback (type, data_json, created_at) VALUES (?, ?, ?)').run(
    type,
    JSON.stringify({ guardian_ref: row.external_ref, ...data }),
    now.toISOString(),
  );
}

export function emitSyncProblem(db: DB, subjectRef: string, reason: 'unknown_reference' | 'invalid_event' | 'real_data_not_permitted', now: Date): void {
  db.prepare("INSERT INTO esms_feedback (type, data_json, created_at) VALUES ('sync.problem', ?, ?)").run(
    JSON.stringify({ subject_ref: subjectRef.slice(0, 80), reason }),
    now.toISOString(),
  );
}

export function readFeedback(db: DB, after: number) {
  const rows = db
    .prepare('SELECT cursor, type, data_json FROM esms_feedback WHERE cursor > ? ORDER BY cursor LIMIT ?')
    .all(after, FEEDBACK_PAGE) as Array<{ cursor: number; type: FeedbackType; data_json: string }>;
  return {
    items: rows.map((r) => ({ cursor: r.cursor, type: r.type, data: JSON.parse(r.data_json) as Record<string, unknown> })),
    next_cursor: rows.length ? rows[rows.length - 1]!.cursor : after,
  };
}
