import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import { receiptsData, reportCardData } from '../src/documents/data.js';
import { pdfText, receiptPdf, reportCardPdf } from '../src/documents/pdf.js';
import { applyEvents } from '../src/esms/apply.js';
import { eventSchema } from '../src/esms/schemas.js';
import { childrenOf, findGuardian } from '../src/students/access.js';
import { seedSynthetic } from '../src/students/seed.js';
import { StudentServices } from '../src/students/service.js';
import { validateOutgoing } from '../src/whatsapp/limits.js';
import type { SimDocument, SimulatorProvider } from '../src/whatsapp/simulator.js';
import { makeTestContext } from './helpers.js';

const P1 = '+263770000001'; // seeded: Tariro + Kuda, everything allowed
const P2 = '+263770000002'; // seeded: Rufaro, results + attendance but NOT fees
const SECRET = 'test-secret-for-documents-1';
const NOW = new Date('2026-12-19T08:00:00Z');
const AT = '2026-12-19T08:00:00Z';

function setup() {
  const t = makeTestContext();
  applyContent(t.db, readContentFile('data/content/school-content.json'));
  const seeded = seedSynthetic(t.db, SECRET, NOW);
  const codes = Object.fromEntries(seeded.guardians.map((g) => [g.phone, g.code]));
  const deps = {
    db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: SECRET, retentionDays: 90,
    clock: () => NOW, students: new StudentServices(SECRET),
  };
  const sim = t.provider as SimulatorProvider;
  let n = 0;
  const say = async (from: string, text: string) => {
    const before = sim.transcript(from).length;
    await handleIncoming(deps, { id: `doc${++n}`, from, timestamp: '', type: 'text', text });
    const out = sim.transcript(from).slice(before).filter((m) => m.direction === 'outbound').map((m) => m.message);
    const docs = out.filter((m): m is SimDocument => m.type === 'document');
    const texts = out.filter((m) => m.type !== 'document').map((m) => (m as { text?: string; body?: string }).text ?? (m as { body?: string }).body ?? '').join('\n---\n');
    return { texts, docs };
  };
  const signIn = async (phone: string) => {
    await say(phone, "my child's results");
    await say(phone, codes[phone]!);
    return say(phone, 'yes');
  };
  const child = (phone: string, name: string) => {
    const g = findGuardian(t.db, phone)!;
    return childrenOf(t.db, g.id).find((c) => c.firstName.startsWith(name))!.studentId;
  };
  return { t, say, signIn, child };
}

function addReceipt(db: ReturnType<typeof setup>['t']['db'], studentId: number, number: string, issuedAt: string) {
  db.prepare(
    `INSERT INTO receipts (student_id, receipt_number, issued_at, period_ref, period_label, period_sort, currency, amount_minor, balance_after_minor,
                           payment_method, payment_reference, items_json, created_at, updated_at)
     VALUES (?, ?, ?, 'p:2026 Term 3', '2026 Term 3', '2026-3', 'USD', 4000, 6000, 'cash', NULL, ?, ?, ?)`,
  ).run(studentId, number, issuedAt, JSON.stringify([{ period_label: '2026 Term 3', fee_category: 'Tuition', amount_minor: 4000 }]), AT, AT);
}

const isPdf = (d: SimDocument) => Buffer.from(d.pdfBase64, 'base64').subarray(0, 5).toString('latin1') === '%PDF-';

describe('documents stage: contract v1.3 events', () => {
  const ev = (sequence: number, type: string, data: unknown) => eventSchema.parse({ sequence, type, occurred_at: AT, data });
  const learner = (extra: Record<string, unknown> = {}) =>
    ev(1, 'learner.upsert', { learner_ref: 's:41', first_name: 'Tari', class_name: 'Form 4', campus_ref: 'c:1', status: 'active', is_demo: true, ...extra });
  const release = (extra: Record<string, unknown> = {}, subject: Record<string, unknown> = {}) => ({
    learner_ref: 's:41',
    term: { ref: 't:3', label: 'Term 3 2026', sort_key: '2026-3' },
    subjects: [{ subject: 'Mathematics', percentage: 73.3, grade: 'A', mark: 110, out_of: 150, remark: 'Test remark A', ...subject }],
    released_at: AT,
    released_by: 'u:1',
    ...extra,
  });
  const report = { title: 'MID-TERM ASSESSMENT REPORT', average: 73.3, subjects_passed: 1, subjects_total: 1, class_teacher_remark: '{name} test bank comment, {name} again.', principal_remark: null };
  const receipt = {
    learner_ref: 's:41', receipt_number: 'EV-20261219-8FD20113', issued_at: AT, period: { ref: 'p:2026 Term 3', label: '2026 Term 3', sort_key: '2026-3' },
    currency: 'USD', amount_minor: 4000, balance_after_minor: 6000, payment_method: 'mobile_money', payment_reference: 'TX-1',
    items: [{ period_label: '2026 Term 3', fee_category: 'Tuition', amount_minor: 4000 }],
  };

  it('accepts the new fields and events, and still refuses anything unlisted', () => {
    expect(() => learner({ last_name: 'Test' })).not.toThrow();
    expect(() => ev(2, 'results.release', release({ report }))).not.toThrow();
    expect(() => ev(3, 'receipt.issued', receipt)).not.toThrow();
    expect(() => ev(3, 'receipt.issued', { ...receipt, recorded_by: 'someone' })).toThrow(); // staff names never travel
    expect(() => ev(2, 'results.release', release({}, { comment: 'typed by a teacher' }))).toThrow(); // free-typed comments stay out
    expect(() => ev(2, 'results.release', release({}, { mark: 160 }))).toThrow(); // mark above the possible mark
    expect(() => ev(2, 'results.release', release({}, { out_of: undefined }))).toThrow(); // mark without out_of
    expect(() => ev(2, 'results.release', release({ report: { ...report, subjects_passed: 2 } }))).toThrow();
    expect(() => ev(3, 'receipt.issued', { ...receipt, receipt_number: '../x' })).toThrow();
    expect(() => ev(2, 'results.release', release({ report: { ...report, class_teacher_remark: 'x'.repeat(400) } }))).not.toThrow();
    expect(() => ev(2, 'results.release', release({ report: { ...report, class_teacher_remark: 'x'.repeat(401) } }))).toThrow();
    expect(() => learner({ date_of_birth: '2010-01-01' })).toThrow();
  });

  it('stores them, and withdrawals take them away again', () => {
    const { t } = setup();
    const g = ev(1, 'guardian.upsert', { guardian_ref: 'g:9', phone_e164: '+263770000009', status: 'active', contact_consent: { status: 'granted' }, is_demo: true });
    applyEvents(t.db, [g, { ...learner({ last_name: 'Test' }), sequence: 2 }, ev(3, 'results.release', release({ report })), ev(4, 'receipt.issued', receipt)], NOW);
    const id = (t.db.prepare("SELECT id FROM students WHERE external_ref = 's:41'").get() as { id: number }).id;
    const card = reportCardData(t.db, id, NOW)!;
    expect(card).toMatchObject({ fullName: 'Tari Test', termLabel: 'Term 3 2026', title: 'MID-TERM ASSESSMENT REPORT', subjectsPassed: 1, subjectsTotal: 1, classTeacherRemark: 'Tari test bank comment, Tari again.', principalRemark: null });
    expect(card.subjects).toEqual([{ subject: 'Mathematics', percentage: 73.3, mark: 110, outOf: 150, grade: 'A', remark: 'Test remark A' }]);
    expect(receiptsData(t.db, id, NOW).map((r) => [r.receiptNumber, r.paymentMethod, r.amountMinor])).toEqual([['EV-20261219-8FD20113', 'mobile_money', 4000]]);

    // a release without report rules: no summary, blank grade and remark (nothing invented)
    applyEvents(t.db, [ev(5, 'results.release', release({}, { grade: null, remark: undefined }))], NOW);
    expect(reportCardData(t.db, id, NOW)).toMatchObject({ title: null, subjectsPassed: null, classTeacherRemark: null, subjects: [{ grade: null, remark: null }] });

    applyEvents(t.db, [ev(6, 'receipt.withdraw', { learner_ref: 's:41', receipt_number: receipt.receipt_number }), ev(7, 'results.withdraw', { learner_ref: 's:41', term_ref: 't:3' })], NOW);
    expect(receiptsData(t.db, id, NOW)).toEqual([]);
    expect(reportCardData(t.db, id, NOW)).toBeNull();

    applyEvents(t.db, [ev(8, 'results.release', release({ report })), ev(9, 'receipt.issued', receipt), ev(10, 'learner.remove', { learner_ref: 's:41' })], NOW);
    expect(t.db.prepare('SELECT (SELECT COUNT(*) FROM receipts) + (SELECT COUNT(*) FROM report_summaries) AS n').get()).toEqual({ n: 0 });
    expect(t.db.prepare('SELECT last_name FROM students WHERE id = ?').get(id)).toEqual({ last_name: null });
  });
});

describe('documents stage: drawing', () => {
  const card = {
    fullName: 'Test Learner', className: 'Form 4', termLabel: 'Term 3 2026', termSort: '2026-3', title: null,
    subjects: Array.from({ length: 30 }, (_, i) => ({ subject: `Subject ${i + 1}`, percentage: 50, mark: null, outOf: null, grade: null, remark: null })),
    subjectsPassed: null, subjectsTotal: null, classTeacherRemark: null, principalRemark: null, sentOn: NOW,
  };

  it('draws valid PDFs in memory, even with 30 subjects and nothing from the report rules', async () => {
    const pdf = await reportCardPdf(card);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeLessThan(5 * 1024 * 1024);
    const r = await receiptPdf({
      receiptNumber: 'EV-1', issuedAt: AT, fullName: 'Test Learner', className: 'Form 4', periodLabel: '2026 Term 3', currency: 'USD',
      amountMinor: 100, balanceAfterMinor: 0, paymentMethod: 'cash', paymentReference: null, items: [{ periodLabel: '2026 Term 3', feeCategory: 'Tuition', amountMinor: 100 }], sentOn: NOW,
    });
    expect(validateOutgoing({ to: P1, type: 'document', mimeType: 'application/pdf', fileName: 'EduVest receipt EV-1.pdf', data: r })).toEqual([]);
  });

  it('keeps text inside what the PDF fonts can show', () => {
    expect(pdfText('Tafadzwa Chirwa')).toBe('Tafadzwa Chirwa');
    expect(pdfText('Zoë Ndlovu\u0007 漢')).toBe('Zoë Ndlovu  ?');
  });

  it('a non-PDF or badly named document is refused before sending', () => {
    expect(validateOutgoing({ to: P1, type: 'document', mimeType: 'application/pdf', fileName: '../x.pdf', data: Buffer.from('%PDF-1.3') })).toContain('fileName is invalid');
    expect(validateOutgoing({ to: P1, type: 'document', mimeType: 'application/pdf', fileName: 'x.pdf', data: Buffer.from('hello') })).toContain('document is not a PDF');
  });

  it('nothing in the document path writes to disk', () => {
    const sources = [
      ...readdirSync('src/documents').filter((f) => f.endsWith('.ts')).map((f) => `src/documents/${f}`),
      'src/bot/pipeline.ts', 'src/whatsapp/simulator.ts',
    ].map((f) => readFileSync(f, 'utf8'));
    // The PC connection keeps its WhatsApp login on disk, but its send path writes nothing.
    const linked = readFileSync('src/whatsapp/linked.ts', 'utf8');
    sources.push(linked.slice(linked.indexOf('async send('), linked.indexOf('parseWebhook(')));
    for (const s of sources) expect(s).not.toMatch(/writeFile|createWriteStream|appendFile|\.pipe\(/);
  });
});

describe('documents stage: the parent asks for PDFs', () => {
  it('results → "pdf" sends the report card of the child being looked at', async () => {
    const { t, say, signIn, child } = setup();
    await signIn(P1);
    const shown = await say(P1, 'tariro'); // Tariro
    expect(shown.texts).toContain('Reply *pdf* to get the report card as a PDF.');
    const before = t.db.prepare("SELECT COUNT(*) AS n FROM record_access_log WHERE outcome = 'shown' AND student_id = ?").get(child(P1, 'Tariro')) as { n: number };
    const got = await say(P1, 'pdf');
    expect(got.texts).toMatch(/Here is Tariro's report card for Term 3 2026 as a PDF/);
    expect(got.docs).toHaveLength(1);
    expect(got.docs[0]!.fileName).toBe('EduVest report Term 3 2026.pdf');
    expect(isPdf(got.docs[0]!)).toBe(true);
    // the access check ran again for THIS child, and was recorded
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM record_access_log WHERE outcome = 'shown' AND student_id = ?").get(child(P1, 'Tariro'))).toEqual({ n: before.n + 1 });
    // a log-free check: never a name, mark or number in the logs
    expect(t.output.text).not.toMatch(/Tariro|Kuda|263770000001|report Term/);
  });

  it('withdrawn results are never drawn', async () => {
    const { t, say, signIn, child } = setup();
    await signIn(P1);
    await say(P1, 'tariro');
    t.db.prepare('UPDATE results SET published = 0 WHERE student_id = ?').run(child(P1, 'Tariro'));
    const got = await say(P1, 'pdf');
    expect(got.docs).toHaveLength(0);
    expect(got.texts).toMatch(/no results has been published yet/);
  });

  it('fees → "receipts" sends the latest receipts; a reversed (withdrawn) receipt is gone', async () => {
    const { t, say, signIn, child } = setup();
    const tariro = child(P1, 'Tariro');
    for (let i = 1; i <= 4; i++) addReceipt(t.db, tariro, `EV-2026121${i}-AAAA000${i}`, `2026-12-1${i}T08:00:00Z`);
    await signIn(P1);
    await say(P1, 'tariro');
    const fees = await say(P1, 'fees');
    expect(fees.texts).toContain('Reply *receipts* to get your latest payment receipts as PDFs.');
    const got = await say(P1, 'send my receipts');
    expect(got.docs.map((d) => d.fileName)).toEqual(['EduVest receipt EV-20261212-AAAA0002.pdf', 'EduVest receipt EV-20261213-AAAA0003.pdf', 'EduVest receipt EV-20261214-AAAA0004.pdf']);
    expect(got.docs.every(isPdf)).toBe(true);
    t.db.prepare('DELETE FROM receipts WHERE student_id = ?').run(tariro); // as receipt.withdraw does
    const none = await say(P1, 'receipts');
    expect(none.docs).toHaveLength(0);
    expect(none.texts).toMatch(/no payment receipts for Tariro/);
    expect(t.output.text).not.toMatch(/EV-2026|AAAA/);
  });

  it('another family, or a child without fee access, gets no receipt', async () => {
    const { t, say, signIn, child } = setup();
    addReceipt(t.db, child(P1, 'Tariro'), 'EV-20261211-AAAA0001', '2026-12-11T08:00:00Z');
    addReceipt(t.db, child(P2, 'Rufaro'), 'EV-20261211-BBBB0001', '2026-12-11T08:00:00Z');
    await signIn(P2);
    await say(P2, 'results');
    const got = await say(P2, 'receipts'); // Rufaro's guardian may not see fees
    expect(got.docs).toHaveLength(0);
    expect(got.texts).toMatch(/doesn't include fee balance for Rufaro/);
  });

  it('on a connection that cannot send documents (Meta for now), no PDF is offered or sent', async () => {
    const { t, say, signIn } = setup();
    Object.defineProperty(t.provider, 'supportsDocuments', { value: false });
    await signIn(P1);
    const shown = await say(P1, 'tariro');
    expect(shown.texts).not.toMatch(/Reply \*pdf\*/);
    const got = await say(P1, 'pdf');
    expect(got.docs).toHaveLength(0);
    expect(got.texts).toMatch(/PDF copies aren't available on this WhatsApp number yet/);
  });

  it('"pdf" means nothing before verification: no documents for an unverified number', async () => {
    const { say } = setup();
    const got = await say(P1, 'pdf');
    expect(got.docs).toHaveLength(0);
  });
});
