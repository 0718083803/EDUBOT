import type { DB } from '../db/index.js';
import { EsmsError } from './errors.js';
import type { EsmsEvent } from './schemas.js';

/**
 * Applies validated ESMS events to EDUBOT's Phase 3 tables (contract §5-§6).
 * Call inside ONE transaction for the whole batch: any EsmsError thrown rolls everything back.
 *
 * Rules that protect parents:
 *  - a phone number change, or a return from suspended/revoked, puts the guardian back to
 *    'pending' and withdraws their WhatsApp consent: the person holding the number must verify
 *    with a new code and say YES again;
 *  - permissions come only from link events, never defaults;
 *  - removed guardians and learners lose access at once, and their records are deleted.
 */
export const GLOBAL_SUBJECT = '*';

export interface ApplyResult {
  applied: number;
  superseded: number[];
}

/** The ordering key for an event (contract §5 table, "Subject"). */
export function subjectOf(e: EsmsEvent): string {
  const d = e.data as Record<string, unknown>;
  switch (e.type) {
    case 'guardian.upsert':
    case 'guardian.remove':
      return `guardian:${String(d.guardian_ref)}`;
    case 'learner.upsert':
    case 'learner.remove':
      return `learner:${String(d.learner_ref)}`;
    case 'link.upsert':
    case 'link.remove':
      return linkSubject(String(d.guardian_ref), String(d.learner_ref));
    case 'results.release':
      return `results:${e.data.learner_ref}|${e.data.term.ref}`;
    case 'results.withdraw':
      return `results:${e.data.learner_ref}|${e.data.term_ref}`;
    case 'fees.summary':
      return `fees:${e.data.learner_ref}|${e.data.period.ref}`;
    case 'fees.withdraw':
      return `fees:${e.data.learner_ref}|${e.data.period_ref}`;
    case 'attendance.day':
    case 'attendance.withdraw':
      return `attendance:${e.data.learner_ref}|${e.data.date}`;
    case 'receipt.issued':
    case 'receipt.withdraw':
      return `receipt:${e.data.learner_ref}|${e.data.receipt_number}`;
  }
}

export const linkSubject = (g: string, s: string) => `link:${g}|${s}`;

export function lastSequence(db: DB, subject: string): number {
  return (db.prepare('SELECT last_sequence FROM esms_sync_state WHERE subject = ?').get(subject) as { last_sequence: number } | undefined)?.last_sequence ?? 0;
}

function setSequence(db: DB, subject: string, sequence: number, nowIso: string): void {
  db.prepare(
    `INSERT INTO esms_sync_state (subject, last_sequence, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(subject) DO UPDATE SET last_sequence = MAX(last_sequence, excluded.last_sequence), updated_at = excluded.updated_at`,
  ).run(subject, sequence, nowIso);
}

const unknownRef = (index: number, field: string) =>
  new EsmsError(422, 'unknown_reference', 'An event refers to a guardian or learner EDUBOT has not received; nothing was applied.', [
    { index, field, problem: 'unknown_reference' },
  ]);

/** A number no one can message from: frees the real number when a guardian is removed. */
const tombstonePhone = (id: number) => `+999${String(id).padStart(12, '0')}`;

export function applyEvents(db: DB, events: EsmsEvent[], now: Date): ApplyResult {
  const nowIso = now.toISOString();
  const result: ApplyResult = { applied: 0, superseded: [] };
  events.forEach((e, index) => {
    const subject = subjectOf(e);
    if (e.sequence <= lastSequence(db, subject)) {
      result.superseded.push(e.sequence);
    } else {
      applyOne(db, e, index, nowIso);
      setSequence(db, subject, e.sequence, nowIso);
      result.applied++;
    }
    setSequence(db, GLOBAL_SUBJECT, e.sequence, nowIso);
  });
  return result;
}

type GuardianRow = { id: number; phone: string; status: string; contact_consent: string };

function guardianByRef(db: DB, ref: string): GuardianRow | undefined {
  return db.prepare("SELECT id, phone, status, contact_consent FROM guardians WHERE external_ref = ? AND source = 'esms'").get(ref) as GuardianRow | undefined;
}

function studentIdByRef(db: DB, ref: string): number | undefined {
  return (db.prepare("SELECT id FROM students WHERE external_ref = ? AND source = 'esms'").get(ref) as { id: number } | undefined)?.id;
}

function requireStudent(db: DB, ref: string, index: number): number {
  const id = studentIdByRef(db, ref);
  if (id === undefined) throw unknownRef(index, 'data.learner_ref');
  return id;
}

/** Cancels unused codes and withdraws WhatsApp consent: a (possibly different) person must start again. */
function resetVerification(db: DB, guardianId: number, nowIso: string, note: string): void {
  db.prepare('UPDATE guardian_verifications SET revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND verified_at IS NULL AND revoked_at IS NULL').run(nowIso, nowIso, guardianId);
  const last = db
    .prepare("SELECT status FROM consent_records WHERE guardian_id = ? AND consent_type = 'student_services' ORDER BY id DESC LIMIT 1")
    .get(guardianId) as { status: string } | undefined;
  if (last?.status === 'granted') {
    db.prepare(
      "INSERT INTO consent_records (guardian_id, consent_type, status, source, note, created_at) VALUES (?, 'student_services', 'withdrawn', 'import', ?, ?)",
    ).run(guardianId, note, nowIso);
  }
}

function recordContactConsent(db: DB, guardianId: number, c: { status: string; source?: string | undefined }, nowIso: string): void {
  if (c.status === 'none') return;
  const source = c.source === 'paper_form' ? 'paper_form' : 'admin';
  db.prepare("INSERT INTO consent_records (guardian_id, consent_type, status, source, note, created_at) VALUES (?, 'announcements', ?, ?, 'recorded in ESMS', ?)").run(
    guardianId,
    c.status,
    source,
    nowIso,
  );
}

function deactivateLinks(db: DB, where: string, id: number, nowIso: string): void {
  db.prepare(`UPDATE guardian_permissions SET active = 0, revoked_at = ?, updated_at = ? WHERE ${where} = ? AND active = 1`).run(nowIso, nowIso, id);
}

function applyOne(db: DB, e: EsmsEvent, index: number, nowIso: string): void {
  switch (e.type) {
    case 'guardian.upsert': {
      const d = e.data;
      const existing = guardianByRef(db, d.guardian_ref);
      const owner = db.prepare('SELECT id FROM guardians WHERE phone = ?').get(d.phone_e164) as { id: number } | undefined;
      if (owner && owner.id !== existing?.id) {
        // One WhatsApp number = one guardian (e.g. two parents sharing a phone must be resolved in ESMS).
        throw new EsmsError(422, 'invalid_event', 'One or more events are invalid; nothing was applied.', [
          { index, field: 'data.phone_e164', problem: 'phone_in_use' },
        ]);
      }
      const blocked = d.status === 'suspended' ? 'suspended' : d.status === 'revoked' ? 'revoked' : null;
      if (!existing) {
        const id = Number(
          db
            .prepare(
              `INSERT INTO guardians (phone, full_name, status, external_ref, source, is_demo, contact_consent, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'esms', ?, ?, ?, ?)`,
            )
            .run(d.phone_e164, `ESMS guardian ${d.guardian_ref}`, blocked ?? 'pending', d.guardian_ref, +d.is_demo, d.contact_consent.status, nowIso, nowIso).lastInsertRowid,
        );
        recordContactConsent(db, id, d.contact_consent, nowIso);
        return;
      }
      const phoneChanged = existing.phone !== d.phone_e164;
      let status = existing.status;
      if (blocked) status = blocked;
      else if (phoneChanged || existing.status === 'suspended' || existing.status === 'revoked') status = 'pending';
      if (phoneChanged || blocked) resetVerification(db, existing.id, nowIso, phoneChanged ? 'phone number changed in ESMS' : `guardian ${blocked} in ESMS`);
      db.prepare('UPDATE guardians SET phone = ?, status = ?, is_demo = ?, contact_consent = ?, updated_at = ? WHERE id = ?').run(
        d.phone_e164,
        status,
        +d.is_demo,
        d.contact_consent.status,
        nowIso,
        existing.id,
      );
      if (existing.contact_consent !== d.contact_consent.status) recordContactConsent(db, existing.id, d.contact_consent, nowIso);
      return;
    }
    case 'guardian.remove': {
      const g = guardianByRef(db, e.data.guardian_ref);
      if (!g) return;
      resetVerification(db, g.id, nowIso, 'guardian removed in ESMS');
      deactivateLinks(db, 'guardian_id', g.id, nowIso);
      db.prepare("UPDATE guardians SET status = 'revoked', phone = ?, contact_consent = 'none', updated_at = ? WHERE id = ?").run(tombstonePhone(g.id), nowIso, g.id);
      return;
    }
    case 'learner.upsert': {
      const d = e.data;
      const status = d.status === 'active' ? 'active' : 'inactive';
      const id = studentIdByRef(db, d.learner_ref);
      if (id === undefined) {
        db.prepare(
          `INSERT INTO students (admission_no, full_name, last_name, class_name, status, external_ref, source, is_demo, campus_ref, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'esms', ?, ?, ?, ?)`,
        ).run(`ESMS-${d.learner_ref}`, d.first_name, d.last_name ?? null, d.class_name, status, d.learner_ref, +d.is_demo, d.campus_ref, nowIso, nowIso);
      } else {
        db.prepare('UPDATE students SET full_name = ?, last_name = ?, class_name = ?, status = ?, is_demo = ?, campus_ref = ?, updated_at = ? WHERE id = ?').run(
          d.first_name,
          d.last_name ?? null,
          d.class_name,
          status,
          +d.is_demo,
          d.campus_ref,
          nowIso,
          id,
        );
      }
      return;
    }
    case 'learner.remove': {
      const id = studentIdByRef(db, e.data.learner_ref);
      if (id === undefined) return;
      deactivateLinks(db, 'student_id', id, nowIso);
      for (const t of ['results', 'fees', 'attendance', 'report_summaries', 'receipts']) db.prepare(`DELETE FROM ${t} WHERE student_id = ?`).run(id);
      db.prepare("UPDATE students SET status = 'inactive', full_name = 'removed', last_name = NULL, updated_at = ? WHERE id = ?").run(nowIso, id);
      return;
    }
    case 'link.upsert': {
      const d = e.data;
      const g = guardianByRef(db, d.guardian_ref);
      if (!g) throw unknownRef(index, 'data.guardian_ref');
      const s = requireStudent(db, d.learner_ref, index);
      db.prepare(
        `INSERT INTO guardian_permissions (guardian_id, student_id, relationship, can_view_results, can_view_fees, can_view_attendance, active, revoked_at, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, NULL, 'esms', ?, ?)
         ON CONFLICT (guardian_id, student_id) DO UPDATE SET relationship = excluded.relationship,
           can_view_results = excluded.can_view_results, can_view_fees = excluded.can_view_fees,
           can_view_attendance = excluded.can_view_attendance, active = 1, revoked_at = NULL, source = 'esms', updated_at = excluded.updated_at`,
      ).run(g.id, s, d.relationship, +d.permissions.results, +d.permissions.fees, +d.permissions.attendance, nowIso, nowIso);
      return;
    }
    case 'link.remove': {
      const g = guardianByRef(db, e.data.guardian_ref);
      const s = studentIdByRef(db, e.data.learner_ref);
      if (!g || s === undefined) return;
      db.prepare('UPDATE guardian_permissions SET active = 0, revoked_at = ?, updated_at = ? WHERE guardian_id = ? AND student_id = ? AND active = 1').run(nowIso, nowIso, g.id, s);
      return;
    }
    case 'results.release': {
      const d = e.data;
      const s = requireStudent(db, d.learner_ref, index);
      db.prepare('DELETE FROM results WHERE student_id = ? AND (term_ref = ? OR term = ?)').run(s, d.term.ref, d.term.sort_key);
      db.prepare('DELETE FROM report_summaries WHERE student_id = ? AND (term_ref = ? OR term = ?)').run(s, d.term.ref, d.term.sort_key);
      const insert = db.prepare(
        `INSERT INTO results (student_id, term, term_label, term_ref, subject, score, grade, mark, out_of, remark, published, published_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      );
      for (const sub of d.subjects) {
        insert.run(s, d.term.sort_key, d.term.label, d.term.ref, sub.subject, sub.percentage, sub.grade, sub.mark ?? null, sub.out_of ?? null, sub.remark ?? null, d.released_at, nowIso, nowIso);
      }
      if (d.report) {
        const r = d.report;
        db.prepare(
          `INSERT INTO report_summaries (student_id, term_ref, term, title, average, subjects_passed, subjects_total, class_teacher_remark, principal_remark, released_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(s, d.term.ref, d.term.sort_key, r.title, r.average, r.subjects_passed, r.subjects_total, r.class_teacher_remark, r.principal_remark, d.released_at, nowIso);
      }
      return;
    }
    case 'results.withdraw': {
      const s = studentIdByRef(db, e.data.learner_ref);
      if (s !== undefined) {
        db.prepare('DELETE FROM results WHERE student_id = ? AND term_ref = ?').run(s, e.data.term_ref);
        db.prepare('DELETE FROM report_summaries WHERE student_id = ? AND term_ref = ?').run(s, e.data.term_ref);
      }
      return;
    }
    case 'fees.summary': {
      const d = e.data;
      const s = requireStudent(db, d.learner_ref, index);
      db.prepare('DELETE FROM fees WHERE student_id = ? AND (term_ref = ? OR (term = ? AND currency = ?))').run(s, d.period.ref, d.period.sort_key, d.currency);
      db.prepare(
        `INSERT INTO fees (student_id, term, term_label, term_ref, currency, amount_billed_cents, amount_paid_cents, balance_cents, published, published_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(s, d.period.sort_key, d.period.label, d.period.ref, d.currency, d.billed_minor, d.paid_minor, d.balance_minor, d.as_of, nowIso, nowIso);
      return;
    }
    case 'fees.withdraw': {
      const s = studentIdByRef(db, e.data.learner_ref);
      if (s !== undefined) db.prepare('DELETE FROM fees WHERE student_id = ? AND term_ref = ?').run(s, e.data.period_ref);
      return;
    }
    case 'attendance.day': {
      const d = e.data;
      const s = requireStudent(db, d.learner_ref, index);
      db.prepare(
        `INSERT INTO attendance (student_id, date, status, published, published_at, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (student_id, date) DO UPDATE SET status = excluded.status, published = 1, updated_at = excluded.updated_at`,
      ).run(s, d.date, d.status, nowIso, nowIso, nowIso);
      return;
    }
    case 'receipt.issued': {
      const d = e.data;
      const s = requireStudent(db, d.learner_ref, index);
      db.prepare(
        `INSERT INTO receipts (student_id, receipt_number, issued_at, period_ref, period_label, period_sort, currency, amount_minor, balance_after_minor,
                               payment_method, payment_reference, items_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (student_id, receipt_number) DO UPDATE SET issued_at = excluded.issued_at, period_ref = excluded.period_ref,
           period_label = excluded.period_label, period_sort = excluded.period_sort, currency = excluded.currency,
           amount_minor = excluded.amount_minor, balance_after_minor = excluded.balance_after_minor, payment_method = excluded.payment_method,
           payment_reference = excluded.payment_reference, items_json = excluded.items_json, updated_at = excluded.updated_at`,
      ).run(
        s, d.receipt_number, d.issued_at, d.period.ref, d.period.label, d.period.sort_key, d.currency, d.amount_minor, d.balance_after_minor,
        d.payment_method, d.payment_reference ?? null, JSON.stringify(d.items), nowIso, nowIso,
      );
      return;
    }
    case 'receipt.withdraw': {
      const s = studentIdByRef(db, e.data.learner_ref);
      if (s !== undefined) db.prepare('DELETE FROM receipts WHERE student_id = ? AND receipt_number = ?').run(s, e.data.receipt_number);
      return;
    }
    case 'attendance.withdraw': {
      const s = studentIdByRef(db, e.data.learner_ref);
      if (s !== undefined) db.prepare('DELETE FROM attendance WHERE student_id = ? AND date = ?').run(s, e.data.date);
      return;
    }
  }
}
