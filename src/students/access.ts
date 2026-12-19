import type { DB } from '../db/index.js';
import { isVerificationCurrent } from './verification.js';

/**
 * THE single place that decides whether a WhatsApp number may see a learner's record NOW
 * (approved plan D4). Called on EVERY record request; a session is never proof of anything.
 * Checks: guardian registered for this number and not suspended/revoked; verified within
 * verification_valid_days; student-services consent currently granted; an active permission
 * for this learner AND this record type; the learner is active.
 */
export type RecordType = 'results' | 'fees' | 'attendance';
export const RECORD_TYPES: readonly RecordType[] = ['results', 'fees', 'attendance'];

const PERMISSION_COLUMN: Record<RecordType, string> = {
  results: 'can_view_results',
  fees: 'can_view_fees',
  attendance: 'can_view_attendance',
};

export interface Guardian {
  id: number;
  status: 'pending' | 'verified' | 'suspended' | 'revoked';
}

export interface Child {
  studentId: number;
  firstName: string;
  className: string;
  results: boolean;
  fees: boolean;
  attendance: boolean;
}

/** A hold placed by school staff (emergency). Sync from ESMS never lifts it. */
const NOT_HELD = `NOT EXISTS (SELECT 1 FROM access_holds h WHERE h.guardian_id = p.guardian_id
  AND (h.student_id IS NULL OR h.student_id = p.student_id) AND h.released_at IS NULL)`;

export function isGuardianHeld(db: DB, guardianId: number): boolean {
  return Boolean(db.prepare('SELECT 1 FROM access_holds WHERE guardian_id = ? AND student_id IS NULL AND released_at IS NULL').get(guardianId));
}

/**
 * Demo-only mode (no real-data approval): only people marked demo may be shown, whoever added them.
 * The default is the SAFE one: callers must say real data is allowed.
 */
export interface AccessMode { realDataAllowed: boolean }
const DEMO_ONLY: AccessMode = { realDataAllowed: false };
const DEMO_FILTER = '(? = 1 OR s.is_demo = 1)';

export function findGuardian(db: DB, phone: string, mode: AccessMode = DEMO_ONLY): Guardian | null {
  const g = db.prepare('SELECT id, status, is_demo FROM guardians WHERE phone = ?').get(phone) as (Guardian & { is_demo: number }) | undefined;
  if (!g || (!mode.realDataAllowed && g.is_demo !== 1)) return null;
  return { id: g.id, status: g.status };
}

export function hasConsent(db: DB, guardianId: number): boolean {
  const row = db
    .prepare(
      "SELECT status FROM consent_records WHERE guardian_id = ? AND consent_type = 'student_services' ORDER BY id DESC LIMIT 1",
    )
    .get(guardianId) as { status: string } | undefined;
  return row?.status === 'granted';
}

export function recordConsent(db: DB, guardianId: number, status: 'granted' | 'withdrawn', now: Date): void {
  db.prepare(
    "INSERT INTO consent_records (guardian_id, consent_type, status, source, created_at) VALUES (?, 'student_services', ?, 'whatsapp', ?)",
  ).run(guardianId, status, now.toISOString());
}

/** The guardian's own active, linked learners (first name and class only). */
export function childrenOf(db: DB, guardianId: number, mode: AccessMode = DEMO_ONLY): Child[] {
  const rows = db
    .prepare(
      `SELECT s.id AS studentId, s.full_name AS fullName, s.class_name AS className,
              p.can_view_results AS results, p.can_view_fees AS fees, p.can_view_attendance AS attendance
         FROM guardian_permissions p JOIN students s ON s.id = p.student_id
        WHERE p.guardian_id = ? AND p.active = 1 AND p.revoked_at IS NULL AND s.status = 'active' AND ${NOT_HELD}
          AND ${DEMO_FILTER}
        ORDER BY s.full_name`,
    )
    .all(guardianId, mode.realDataAllowed ? 1 : 0) as Array<{ studentId: number; fullName: string; className: string; results: number; fees: number; attendance: number }>;
  return rows.map((r) => ({
    studentId: r.studentId,
    firstName: r.fullName.trim().split(/\s+/)[0] ?? r.fullName,
    className: r.className,
    results: r.results === 1,
    fees: r.fees === 1,
    attendance: r.attendance === 1,
  }));
}

export type AccessDecision =
  | { ok: true; guardianId: number }
  | { ok: false; reason: 'unregistered' | 'not_verified' | 'no_consent' | 'no_permission'; guardianId: number | null };

export function canView(db: DB, phone: string, studentId: number, type: RecordType, now: Date, mode: AccessMode = DEMO_ONLY): AccessDecision {
  const g = findGuardian(db, phone, mode);
  if (!g || g.status === 'suspended' || g.status === 'revoked' || isGuardianHeld(db, g.id)) return { ok: false, reason: 'unregistered', guardianId: g?.id ?? null };
  if (g.status !== 'verified' || !isVerificationCurrent(db, g.id, now)) return { ok: false, reason: 'not_verified', guardianId: g.id };
  if (!hasConsent(db, g.id)) return { ok: false, reason: 'no_consent', guardianId: g.id };
  const allowed = db
    .prepare(
      `SELECT 1 FROM guardian_permissions p JOIN students s ON s.id = p.student_id
        WHERE p.guardian_id = ? AND p.student_id = ? AND p.active = 1 AND p.revoked_at IS NULL
          AND s.status = 'active' AND p.${PERMISSION_COLUMN[type]} = 1 AND ${NOT_HELD} AND ${DEMO_FILTER}`,
    )
    .get(g.id, studentId, mode.realDataAllowed ? 1 : 0);
  return allowed ? { ok: true, guardianId: g.id } : { ok: false, reason: 'no_permission', guardianId: g.id };
}

export type AccessOutcome =
  | 'shown' | 'not_published' | 'no_permission' | 'unregistered' | 'not_verified'
  | 'code_ok' | 'code_wrong' | 'code_locked' | 'code_expired' | 'no_code'
  | 'consent_granted' | 'consent_withdrawn';

/** One row per look-up or verification attempt: IDs and outcome only, never content. */
export function logAccess(
  db: DB,
  entry: { guardianId: number | null; studentId?: number | null; type: RecordType | 'verification' | 'consent' | 'access'; outcome: AccessOutcome },
  now: Date,
): void {
  db.prepare('INSERT INTO record_access_log (guardian_id, student_id, record_type, outcome, created_at) VALUES (?, ?, ?, ?, ?)').run(
    entry.guardianId,
    entry.studentId ?? null,
    entry.type,
    entry.outcome,
    now.toISOString(),
  );
}
