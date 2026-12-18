import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { DB } from '../db/index.js';
import { getIntSetting } from '../db/settings.js';

/**
 * One-time guardian verification codes (approved plan D1–D3).
 *  - 6 digits, made by the school office and given to the parent in person / on paper / by call.
 *    The bot NEVER sends a code.
 *  - Stored only as a keyed hash (HMAC-SHA256), never in plain text, never logged.
 *  - Valid verification_code_ttl_minutes (72 h); max_attempts (5) wrong tries locks it.
 *  - Issuing a new code cancels any earlier unused one.
 *  - A correct code verifies the guardian for verification_valid_days (90).
 */
export const CODE_LENGTH = 6;

function hashCode(secret: string, guardianId: number, code: string): string {
  return createHmac('sha256', `edubot-guardian-code:${secret}`).update(`${guardianId}:${code}`).digest('hex');
}

export function normaliseCode(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${CODE_LENGTH}}$`).test(digits) ? digits : null;
}

/** Makes a new code for a guardian. Returns the code ONCE (to show the staff member); only its hash is kept. */
export function issueCode(db: DB, secret: string, guardianId: number, now: Date, adminUserId: number | null = null): string {
  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');
  const ttl = getIntSetting(db, 'verification_code_ttl_minutes', 4320, 5, 60 * 24 * 30);
  const nowIso = now.toISOString();
  db.transaction(() => {
    db.prepare(
      'UPDATE guardian_verifications SET revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND verified_at IS NULL AND revoked_at IS NULL',
    ).run(nowIso, nowIso, guardianId);
    db.prepare(
      `INSERT INTO guardian_verifications (guardian_id, code_hash, expires_at, issued_by_admin_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(guardianId, hashCode(secret, guardianId, code), new Date(now.getTime() + ttl * 60_000).toISOString(), adminUserId, nowIso, nowIso);
  })();
  return code;
}

export type CodeCheck =
  | { result: 'ok' }
  | { result: 'wrong'; triesLeft: number }
  | { result: 'locked' }
  | { result: 'expired' }
  | { result: 'no_code' };

/** Checks a code typed by the guardian (call inside the message transaction). */
export function checkCode(db: DB, secret: string, guardianId: number, typed: string, now: Date): CodeCheck {
  const row = db
    .prepare(
      `SELECT id, code_hash, expires_at, attempts, max_attempts FROM guardian_verifications
        WHERE guardian_id = ? AND verified_at IS NULL AND revoked_at IS NULL ORDER BY id DESC LIMIT 1`,
    )
    .get(guardianId) as { id: number; code_hash: string; expires_at: string; attempts: number; max_attempts: number } | undefined;
  if (!row) return { result: 'no_code' };
  if (row.expires_at <= now.toISOString()) return { result: 'expired' };
  if (row.attempts >= row.max_attempts) return { result: 'locked' };

  const nowIso = now.toISOString();
  const expected = Buffer.from(row.code_hash, 'hex');
  const given = Buffer.from(hashCode(secret, guardianId, typed), 'hex');
  if (expected.length === given.length && timingSafeEqual(expected, given)) {
    db.prepare('UPDATE guardian_verifications SET verified_at = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, row.id);
    db.prepare("UPDATE guardians SET status = 'verified', updated_at = ? WHERE id = ? AND status IN ('pending', 'verified')").run(nowIso, guardianId);
    db.prepare('UPDATE guardian_permissions SET last_verified_at = ?, updated_at = ? WHERE guardian_id = ? AND active = 1').run(nowIso, nowIso, guardianId);
    return { result: 'ok' };
  }
  const attempts = row.attempts + 1;
  db.prepare('UPDATE guardian_verifications SET attempts = ?, updated_at = ? WHERE id = ?').run(attempts, nowIso, row.id);
  return attempts >= row.max_attempts ? { result: 'locked' } : { result: 'wrong', triesLeft: row.max_attempts - attempts };
}

/** True when the guardian verified with a code within verification_valid_days. */
export function isVerificationCurrent(db: DB, guardianId: number, now: Date): boolean {
  const days = getIntSetting(db, 'verification_valid_days', 90, 1, 3650);
  const row = db
    .prepare('SELECT MAX(verified_at) AS at FROM guardian_verifications WHERE guardian_id = ? AND verified_at IS NOT NULL AND revoked_at IS NULL')
    .get(guardianId) as { at: string | null };
  return row.at !== null && row.at > new Date(now.getTime() - days * 86_400_000).toISOString();
}

/** True when the guardian has an unused, unexpired, unlocked code waiting. */
export function hasActiveCode(db: DB, guardianId: number, now: Date): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM guardian_verifications WHERE guardian_id = ? AND verified_at IS NULL AND revoked_at IS NULL
         AND expires_at > ? AND attempts < max_attempts LIMIT 1`,
    )
    .get(guardianId, now.toISOString());
  return Boolean(row);
}
