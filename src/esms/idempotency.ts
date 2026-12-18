import type { DB } from '../db/index.js';
import { EsmsError } from './errors.js';

/**
 * Idempotency (contract §6): an accepted key is kept 8 days with the SHA-256 of its body.
 * Same key + same body → the original response. Same key + different body → 409.
 * Only accepted (200) requests are stored, so rejected requests don't use up the key.
 */
export const IDEMPOTENCY_RETENTION_DAYS = 8;

export type Replay = { kind: 'new' } | { kind: 'replay'; response: unknown } | { kind: 'code_replay' };

export function lookup(db: DB, key: string, endpoint: string, bodySha: string): Replay {
  const row = db.prepare('SELECT endpoint, body_sha256, response_json FROM esms_requests WHERE idempotency_key = ?').get(key) as
    | { endpoint: string; body_sha256: string; response_json: string | null }
    | undefined;
  if (!row) return { kind: 'new' };
  if (row.endpoint !== endpoint || row.body_sha256 !== bodySha) {
    throw new EsmsError(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different request.');
  }
  return row.response_json === null ? { kind: 'code_replay' } : { kind: 'replay', response: JSON.parse(row.response_json) };
}

export function remember(db: DB, key: string, endpoint: string, bodySha: string, response: unknown | null, now: Date): void {
  db.prepare('INSERT INTO esms_requests (idempotency_key, endpoint, body_sha256, response_json, created_at) VALUES (?, ?, ?, ?, ?)').run(
    key,
    endpoint,
    bodySha,
    response === null ? null : JSON.stringify(response),
    now.toISOString(),
  );
}
