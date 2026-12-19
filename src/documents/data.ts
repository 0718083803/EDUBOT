import type { DB } from '../db/index.js';
import { termLabel } from '../students/records.js';
import type { OutgoingMessage } from '../whatsapp/types.js';
import { receiptPdf, reportCardPdf, type ReceiptData, type ReportCardData } from './pdf.js';

/**
 * Loads what a PDF needs, from PUBLISHED rows only. Call only after canView() said yes, inside the
 * same transaction, so the PDF shows exactly what the check allowed. The PDF itself is drawn later
 * (outside the transaction), in memory.
 */

export const MAX_RECEIPTS = 3;

export type DocumentJob =
  | { to: string; kind: 'report'; data: ReportCardData }
  | { to: string; kind: 'receipt'; data: ReceiptData };

interface StudentRow {
  full_name: string;
  last_name: string | null;
  class_name: string;
}

function student(db: DB, studentId: number): StudentRow | undefined {
  return db.prepare('SELECT full_name, last_name, class_name FROM students WHERE id = ?').get(studentId) as StudentRow | undefined;
}

const fullName = (s: StudentRow) => (s.last_name ? `${s.full_name} ${s.last_name}` : s.full_name);

/** The latest published term's report card, or null when nothing is published. */
export function reportCardData(db: DB, studentId: number, now: Date): ReportCardData | null {
  const s = student(db, studentId);
  const latest = db
    .prepare('SELECT term, term_label, term_ref FROM results WHERE student_id = ? AND published = 1 ORDER BY term DESC LIMIT 1')
    .get(studentId) as { term: string; term_label: string | null; term_ref: string | null } | undefined;
  if (!s || !latest) return null;
  const rows = db
    .prepare(
      `SELECT subject, score, mark, out_of, grade, remark FROM results
        WHERE student_id = ? AND term = ? AND published = 1 ORDER BY id`,
    )
    .all(studentId, latest.term) as Array<{ subject: string; score: number | null; mark: number | null; out_of: number | null; grade: string | null; remark: string | null }>;
  const summary = latest.term_ref
    ? (db
        .prepare(
          `SELECT title, subjects_passed, subjects_total, class_teacher_remark, principal_remark FROM report_summaries
            WHERE student_id = ? AND term_ref = ?`,
        )
        .get(studentId, latest.term_ref) as
        | { title: string; subjects_passed: number; subjects_total: number; class_teacher_remark: string | null; principal_remark: string | null }
        | undefined)
    : undefined;
  return {
    fullName: fullName(s),
    className: s.class_name,
    termLabel: latest.term_label ?? termLabel(latest.term),
    termSort: latest.term,
    title: summary?.title ?? null,
    subjects: rows.map((r) => ({
      subject: r.subject,
      percentage: r.score ?? 0,
      mark: r.mark,
      outOf: r.out_of,
      grade: r.grade,
      remark: r.remark,
    })),
    subjectsPassed: summary?.subjects_passed ?? null,
    subjectsTotal: summary?.subjects_total ?? null,
    // The comment bank marks the learner's name as {name}: filled in here, never stored with a name.
    classTeacherRemark: summary?.class_teacher_remark ? summary.class_teacher_remark.replaceAll('{name}', s.full_name) : null,
    principalRemark: summary?.principal_remark ?? null,
    sentOn: now,
  };
}

/** The latest receipts (oldest of them first, so the newest arrives last), at most MAX_RECEIPTS. */
export function receiptsData(db: DB, studentId: number, now: Date): ReceiptData[] {
  const s = student(db, studentId);
  if (!s) return [];
  const rows = db
    .prepare(
      `SELECT receipt_number, issued_at, period_label, currency, amount_minor, balance_after_minor, payment_method, payment_reference, items_json
         FROM receipts WHERE student_id = ? ORDER BY issued_at DESC, id DESC LIMIT ?`,
    )
    .all(studentId, MAX_RECEIPTS) as Array<{
    receipt_number: string;
    issued_at: string;
    period_label: string;
    currency: string;
    amount_minor: number;
    balance_after_minor: number;
    payment_method: string;
    payment_reference: string | null;
    items_json: string;
  }>;
  return rows.reverse().map((r) => ({
    receiptNumber: r.receipt_number,
    issuedAt: r.issued_at,
    fullName: fullName(s),
    className: s.class_name,
    periodLabel: r.period_label,
    currency: r.currency,
    amountMinor: r.amount_minor,
    balanceAfterMinor: r.balance_after_minor,
    paymentMethod: r.payment_method,
    paymentReference: r.payment_reference,
    items: (JSON.parse(r.items_json) as Array<{ period_label: string; fee_category: string; amount_minor: number }>).map((i) => ({
      periodLabel: i.period_label,
      feeCategory: i.fee_category,
      amountMinor: i.amount_minor,
    })),
    sentOn: now,
  }));
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Draws the PDF (in memory) and wraps it as a WhatsApp document. No names in the file name. */
export async function renderJob(job: DocumentJob): Promise<OutgoingMessage> {
  if (job.kind === 'report') {
    return {
      to: job.to,
      type: 'document',
      mimeType: 'application/pdf',
      fileName: `EduVest report ${safeName(job.data.termLabel) || 'card'}.pdf`,
      data: await reportCardPdf(job.data),
    };
  }
  return {
    to: job.to,
    type: 'document',
    mimeType: 'application/pdf',
    fileName: `EduVest receipt ${safeName(job.data.receiptNumber) || 'copy'}.pdf`,
    data: await receiptPdf(job.data),
  };
}
