import type { DB } from '../db/index.js';
import { phoneSchema } from '../phone.js';
import { issueCode } from './verification.js';
import { emitGuardianFeedback } from '../esms/feedback.js';

/**
 * Staff actions for student services (approved plan D13). Used by `npm run guardians`, the
 * synthetic seeder and, later, the Phase 4 dashboard. Every action is written to audit_log with
 * the staff member's name; details never include phone numbers, names or codes.
 */
export type Relationship = 'mother' | 'father' | 'guardian' | 'sponsor' | 'other';

function audit(db: DB, by: string, action: string, targetType: string, targetId: number | string, now: Date): void {
  db.prepare('INSERT INTO audit_log (admin_user_id, action, target_type, target_id, details_json, created_at) VALUES (NULL, ?, ?, ?, ?, ?)').run(
    action,
    targetType,
    String(targetId),
    JSON.stringify({ by: by.slice(0, 60), via: 'cli' }),
    now.toISOString(),
  );
}

const requireBy = (by: string) => {
  if (!by.trim()) throw new Error('Say who is doing this (staff name), e.g. --by "Mrs Moyo".');
  return by.trim();
};

/** demo: true marks the person as made up (required while real data isn't allowed). */
export function addGuardian(db: DB, a: { phone: string; name: string; by: string; demo?: boolean }, now = new Date()): number {
  const by = requireBy(a.by);
  const phone = phoneSchema.parse(a.phone.replace(/[\s()-]/g, ''));
  if (!a.name.trim()) throw new Error('Guardian name is required.');
  const id = Number(
    db.prepare('INSERT INTO guardians (phone, full_name, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(phone, a.name.trim(), a.demo ? 1 : 0, now.toISOString(), now.toISOString())
      .lastInsertRowid,
  );
  audit(db, by, 'guardian.add', 'guardian', id, now);
  return id;
}

export function addStudent(db: DB, a: { admissionNo: string; name: string; className: string; by: string; demo?: boolean }, now = new Date()): number {
  const by = requireBy(a.by);
  if (!a.admissionNo.trim() || !a.name.trim() || !a.className.trim()) throw new Error('Admission number, name and class are required.');
  const id = Number(
    db
      .prepare('INSERT INTO students (admission_no, full_name, class_name, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(a.admissionNo.trim(), a.name.trim(), a.className.trim(), a.demo ? 1 : 0, now.toISOString(), now.toISOString()).lastInsertRowid,
  );
  audit(db, by, 'student.add', 'student', id, now);
  return id;
}

export function findGuardianId(db: DB, phone: string): number {
  const p = phoneSchema.parse(phone.replace(/[\s()-]/g, ''));
  const row = db.prepare('SELECT id FROM guardians WHERE phone = ?').get(p) as { id: number } | undefined;
  if (!row) throw new Error('No guardian is registered with that number.');
  return row.id;
}

export function findStudentId(db: DB, admissionNo: string): number {
  const row = db.prepare('SELECT id FROM students WHERE admission_no = ?').get(admissionNo.trim()) as { id: number } | undefined;
  if (!row) throw new Error('No learner has that admission number.');
  return row.id;
}

/** Links a guardian to a learner with the record types they may see (re-linking updates it). */
/** Rows that came from ESMS are managed there (docs/esms-integration-plan.md, D13 narrowed). */
function refuseEsms(db: DB, table: 'guardians' | 'students', id: number): void {
  const row = db.prepare(`SELECT source FROM ${table} WHERE id = ?`).get(id) as { source: string } | undefined;
  if (row?.source === 'esms') throw new Error('This record comes from the school system (ESMS). Change it there.');
}

export function linkGuardian(
  db: DB,
  a: { guardianId: number; studentId: number; relationship?: Relationship; results: boolean; fees: boolean; attendance: boolean; by: string },
  now = new Date(),
): void {
  const by = requireBy(a.by);
  refuseEsms(db, 'guardians', a.guardianId);
  refuseEsms(db, 'students', a.studentId);
  const nowIso = now.toISOString();
  db.prepare(
    `INSERT INTO guardian_permissions (guardian_id, student_id, relationship, can_view_results, can_view_fees, can_view_attendance, active, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
     ON CONFLICT (guardian_id, student_id) DO UPDATE SET relationship = excluded.relationship,
       can_view_results = excluded.can_view_results, can_view_fees = excluded.can_view_fees,
       can_view_attendance = excluded.can_view_attendance, active = 1, revoked_at = NULL, updated_at = excluded.updated_at`,
  ).run(a.guardianId, a.studentId, a.relationship ?? 'guardian', +a.results, +a.fees, +a.attendance, nowIso, nowIso);
  audit(db, by, 'permission.set', 'guardian', a.guardianId, now);
}

/** Makes a new code (cancels the old one). Returns it ONCE: give it to the parent in person. */
export function issueGuardianCode(db: DB, secret: string, a: { guardianId: number; by: string }, now = new Date()): string {
  const by = requireBy(a.by);
  refuseEsms(db, 'guardians', a.guardianId);
  const status = (db.prepare('SELECT status FROM guardians WHERE id = ?').get(a.guardianId) as { status: string } | undefined)?.status;
  if (!status) throw new Error('No such guardian.');
  if (status === 'revoked' || status === 'suspended') throw new Error(`This guardian is ${status}; restore them before issuing a code.`);
  const code = issueCode(db, secret, a.guardianId, now);
  audit(db, by, 'code.issue', 'guardian', a.guardianId, now);
  return code;
}

const learnerRef = (db: DB, studentId: number | undefined) =>
  studentId === undefined ? null : ((db.prepare('SELECT external_ref FROM students WHERE id = ?').get(studentId) as { external_ref: string | null } | undefined)?.external_ref ?? null);

/**
 * Emergency hold (audit A1): blocks a guardian (or one learner link) at once. Updates and nightly
 * snapshots from ESMS can't lift it; only staff can, with unholdAccess. ESMS is told (feedback).
 */
export function holdAccess(db: DB, a: { guardianId: number; studentId?: number; by: string }, now = new Date()): void {
  const by = requireBy(a.by);
  const nowIso = now.toISOString();
  db.transaction(() => {
    const exists = db
      .prepare('SELECT 1 FROM access_holds WHERE guardian_id = ? AND student_id IS ? AND released_at IS NULL')
      .get(a.guardianId, a.studentId ?? null);
    if (exists) return;
    db.prepare('INSERT INTO access_holds (guardian_id, student_id, held_by, held_at) VALUES (?, ?, ?, ?)').run(a.guardianId, a.studentId ?? null, by.slice(0, 60), nowIso);
    if (a.studentId === undefined) {
      db.prepare('UPDATE guardian_verifications SET revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND verified_at IS NULL AND revoked_at IS NULL').run(nowIso, nowIso, a.guardianId);
    }
    audit(db, by, a.studentId === undefined ? 'guardian.hold' : 'permission.hold', 'guardian', a.guardianId, now);
    emitGuardianFeedback(db, a.guardianId, 'guardian.held', { learner_ref: learnerRef(db, a.studentId), held: true, at: nowIso }, now);
  })();
}

/** Lifts a hold. Returns false when there was none. */
export function unholdAccess(db: DB, a: { guardianId: number; studentId?: number; by: string }, now = new Date()): boolean {
  const by = requireBy(a.by);
  const nowIso = now.toISOString();
  return db.transaction(() => {
    const r = db
      .prepare('UPDATE access_holds SET released_by = ?, released_at = ? WHERE guardian_id = ? AND student_id IS ? AND released_at IS NULL')
      .run(by.slice(0, 60), nowIso, a.guardianId, a.studentId ?? null);
    if (r.changes === 0) return false;
    audit(db, by, a.studentId === undefined ? 'guardian.unhold' : 'permission.unhold', 'guardian', a.guardianId, now);
    emitGuardianFeedback(db, a.guardianId, 'guardian.held', { learner_ref: learnerRef(db, a.studentId), held: false, at: nowIso }, now);
    return true;
  })();
}

/**
 * Removes a guardian's access to one learner, or (no studentId) all access and pending codes.
 * For records that come from ESMS this places a HOLD instead, because ESMS would otherwise
 * restore the access at its next update. Returns which one happened.
 */
export function revokeGuardian(db: DB, a: { guardianId: number; studentId?: number; by: string }, now = new Date()): 'revoked' | 'held' {
  const source = (db.prepare('SELECT source FROM guardians WHERE id = ?').get(a.guardianId) as { source: string } | undefined)?.source;
  if (source === 'esms') {
    holdAccess(db, a, now);
    return 'held';
  }
  const by = requireBy(a.by);
  const nowIso = now.toISOString();
  db.transaction(() => {
    if (a.studentId !== undefined) {
      db.prepare('UPDATE guardian_permissions SET active = 0, revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND student_id = ?').run(nowIso, nowIso, a.guardianId, a.studentId);
      audit(db, by, 'permission.revoke', 'guardian', a.guardianId, now);
      return;
    }
    db.prepare("UPDATE guardians SET status = 'revoked', updated_at = ? WHERE id = ?").run(nowIso, a.guardianId);
    db.prepare('UPDATE guardian_permissions SET active = 0, revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND active = 1').run(nowIso, nowIso, a.guardianId);
    db.prepare('UPDATE guardian_verifications SET revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND revoked_at IS NULL AND verified_at IS NULL').run(nowIso, nowIso, a.guardianId);
    audit(db, by, 'guardian.revoke', 'guardian', a.guardianId, now);
  })();
  return 'revoked';
}

/** Lets a revoked or suspended guardian back in (they must verify again with a new code). */
export function restoreGuardian(db: DB, a: { guardianId: number; by: string }, now = new Date()): void {
  const by = requireBy(a.by);
  refuseEsms(db, 'guardians', a.guardianId);
  db.prepare("UPDATE guardians SET status = 'pending', updated_at = ? WHERE id = ?").run(now.toISOString(), a.guardianId);
  audit(db, by, 'guardian.restore', 'guardian', a.guardianId, now);
}

export interface GuardianSummary {
  id: number;
  name: string;
  phoneEnd: string;
  status: string;
  learners: Array<{ admissionNo: string; name: string; className: string; results: boolean; fees: boolean; attendance: boolean }>;
}

/** For staff on the PC: guardians with the last 3 digits of their number and their linked learners. */
export function listGuardians(db: DB): GuardianSummary[] {
  const gs = db.prepare('SELECT id, full_name AS name, phone, status FROM guardians ORDER BY full_name').all() as Array<{ id: number; name: string; phone: string; status: string }>;
  const links = db.prepare(
    `SELECT s.admission_no AS admissionNo, s.full_name AS name, s.class_name AS className,
            p.can_view_results AS results, p.can_view_fees AS fees, p.can_view_attendance AS attendance
       FROM guardian_permissions p JOIN students s ON s.id = p.student_id WHERE p.guardian_id = ? AND p.active = 1 ORDER BY s.full_name`,
  );
  return gs.map((g) => ({
    id: g.id,
    name: g.name,
    phoneEnd: `…${g.phone.slice(-3)}`,
    status: g.status,
    learners: (links.all(g.id) as Array<{ admissionNo: string; name: string; className: string; results: number; fees: number; attendance: number }>).map((l) => ({
      ...l,
      results: l.results === 1,
      fees: l.fees === 1,
      attendance: l.attendance === 1,
    })),
  }));
}
