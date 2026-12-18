import type { DB } from '../db/index.js';
import type { RecordType } from './access.js';

/**
 * Reads a learner's PUBLISHED records and formats them for WhatsApp (approved plan D6).
 * Only rows with published = 1 are ever read. Call only after canView() said yes.
 */
export const ATTENDANCE_DAYS = 30;
const MAX_TEXT = 3500; // well inside WhatsApp's 4096-character text limit

export function termLabel(term: string): string {
  const m = /^(\d{4})-T([1-3])$/.exec(term);
  return m ? `Term ${m[2]} ${m[1]}` : term;
}

const money = (cents: number, currency: string) =>
  `${currency === 'USD' ? '$' : `${currency} `}${(cents / 100).toFixed(2).replace(/\.00$/, '')}`;

/** The reply text, or null when nothing for this record type is published. */
export function recordText(db: DB, studentId: number, type: RecordType, now: Date): string | null {
  if (type === 'results') {
    const latest = db
      .prepare('SELECT term, term_label FROM results WHERE student_id = ? AND published = 1 ORDER BY term DESC LIMIT 1')
      .get(studentId) as { term: string; term_label: string | null } | undefined;
    if (!latest) return null;
    const rows = db
      .prepare('SELECT subject, score, grade FROM results WHERE student_id = ? AND term = ? AND published = 1 ORDER BY subject')
      .all(studentId, latest.term) as Array<{ subject: string; score: number | null; grade: string | null }>;
    const lines = rows.map((r) => {
      const score = r.score === null ? '' : `${Number.isInteger(r.score) ? r.score : r.score.toFixed(1)}`;
      const grade = r.grade ? (score ? ` (${r.grade})` : r.grade) : '';
      return `• ${r.subject}: ${score}${grade}`;
    });
    return clip(`*Results, ${latest.term_label ?? termLabel(latest.term)}*\n${lines.join('\n')}`);
  }
  if (type === 'fees') {
    const row = db
      .prepare(
        `SELECT term, term_label, currency, amount_billed_cents AS billed, amount_paid_cents AS paid, balance_cents AS balance FROM fees
          WHERE student_id = ? AND published = 1 ORDER BY term DESC LIMIT 1`,
      )
      .get(studentId) as { term: string; term_label: string | null; currency: string; billed: number; paid: number; balance: number | null } | undefined;
    if (!row) return null;
    const balance = row.balance ?? row.billed - row.paid; // ESMS works out credits etc.
    const status =
      balance > 0 ? `*Balance due: ${money(balance, row.currency)}*` : balance < 0 ? `In credit: ${money(-balance, row.currency)}` : '*Fully paid* ✅';
    return `*Fees, ${row.term_label ?? termLabel(row.term)}*\n• Billed: ${money(row.billed, row.currency)}\n• Paid: ${money(row.paid, row.currency)}\n${status}`;
  }
  const since = new Date(now.getTime() - ATTENDANCE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = db
    .prepare('SELECT date, status FROM attendance WHERE student_id = ? AND published = 1 AND date >= ? ORDER BY date')
    .all(studentId, since) as Array<{ date: string; status: string }>;
  if (rows.length === 0) return null;
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const absent = rows.filter((r) => r.status === 'absent').map((r) => r.date);
  return clip(
    [
      `*Attendance, last ${ATTENDANCE_DAYS} days* (${rows.length} school days recorded)`,
      `• Present: ${count('present')}`,
      `• Late: ${count('late')}`,
      `• Absent: ${count('absent')}`,
      `• Excused: ${count('excused')}`,
      ...(absent.length ? [`Days absent: ${absent.join(', ')}`] : []),
    ].join('\n'),
  );
}

function clip(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 40)}\n… (more at the school office)`;
}
