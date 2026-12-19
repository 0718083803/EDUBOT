import { pathToFileURL } from 'node:url';
import type { DB } from '../db/index.js';
import { addGuardian, addStudent, issueGuardianCode, linkGuardian } from './admin.js';

/**
 * SYNTHETIC learners and guardians for developing and testing Phase 3 (approved plan: no real
 * student data). Everyone is obviously made up: admission numbers start "SYN-", surnames are
 * "Synthetic", guardian numbers are the simulator's test numbers.
 *
 * Refuses to run in production, on the PC WhatsApp database or with the linked provider.
 */
export const SYNTHETIC_PREFIX = 'SYN-';
const BY = 'synthetic seed';

export function assertSafeForSynthetic(env: { NODE_ENV: string; DATABASE_PATH: string; WHATSAPP_PROVIDER: string }): void {
  if (env.NODE_ENV === 'production') throw new Error('Refusing: synthetic data is never loaded in production.');
  if (env.WHATSAPP_PROVIDER === 'linked' || /whatsapp/i.test(env.DATABASE_PATH)) {
    throw new Error('Refusing: this is the real WhatsApp database. Use the test chat (simulator) database.');
  }
}

/** Removes previous synthetic learners and guardians (and only those). */
export function removeSynthetic(db: DB): void {
  db.transaction(() => {
    const students = `SELECT id FROM students WHERE admission_no LIKE '${SYNTHETIC_PREFIX}%'`;
    const guardians = "SELECT id FROM guardians WHERE full_name LIKE '%(synthetic)'";
    for (const t of ['results', 'fees', 'attendance', 'report_summaries', 'receipts']) db.prepare(`DELETE FROM ${t} WHERE student_id IN (${students})`).run();
    db.prepare(`DELETE FROM guardian_permissions WHERE student_id IN (${students}) OR guardian_id IN (${guardians})`).run();
    db.prepare(`DELETE FROM guardian_verifications WHERE guardian_id IN (${guardians})`).run();
    db.prepare(`DELETE FROM consent_records WHERE guardian_id IN (${guardians})`).run();
    db.prepare(`UPDATE record_access_log SET guardian_id = NULL WHERE guardian_id IN (${guardians})`).run();
    db.prepare(`UPDATE record_access_log SET student_id = NULL WHERE student_id IN (${students})`).run();
    db.prepare(`DELETE FROM students WHERE id IN (${students})`).run();
    db.prepare(`DELETE FROM guardians WHERE id IN (${guardians})`).run();
  })();
}

export interface SeedResult {
  guardians: Array<{ phone: string; name: string; code: string | null; note: string }>;
}

export function seedSynthetic(db: DB, secret: string, now = new Date()): SeedResult {
  removeSynthetic(db);
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  return db.transaction(() => {
    const tariro = addStudent(db, { admissionNo: 'SYN-1001', name: 'Tariro Synthetic', className: 'Form 2B', by: BY, demo: true }, now);
    const kuda = addStudent(db, { admissionNo: 'SYN-1002', name: 'Kuda Synthetic', className: 'Grade 4', by: BY, demo: true }, now);
    const rufaro = addStudent(db, { admissionNo: 'SYN-1003', name: 'Rufaro Synthetic', className: 'Form 5 Sciences', by: BY, demo: true }, now);

    const results = db.prepare('INSERT INTO results (student_id, term, subject, score, grade, published, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const pub = now.toISOString();
    for (const [subject, score, grade] of [['English', 72, 'B'], ['Mathematics', 65, 'C'], ['Shona', 81, 'A'], ['Science', 58, 'C']] as const) {
      results.run(tariro, '2026-T3', subject, score, grade, 1, pub);
      results.run(tariro, '2027-T1', subject, 99, 'A', 0, null); // NOT published: must never be shown
    }
    for (const [subject, score, grade] of [['English', 88, 'A'], ['Mathematics', 79, 'B']] as const) results.run(kuda, '2026-T3', subject, score, grade, 1, pub);
    for (const [subject, score, grade] of [['Physics', 61, 'C'], ['Chemistry', 70, 'B'], ['Biology', 74, 'B']] as const) results.run(rufaro, '2026-T3', subject, score, grade, 1, pub);

    const fees = db.prepare('INSERT INTO fees (student_id, term, amount_billed_cents, amount_paid_cents, published, published_at) VALUES (?, ?, ?, ?, 1, ?)');
    fees.run(tariro, '2026-T3', 36000, 24000, pub);
    fees.run(kuda, '2026-T3', 27000, 27000, pub);
    fees.run(rufaro, '2026-T3', 39000, 13000, pub);

    const att = db.prepare('INSERT INTO attendance (student_id, date, status, published, published_at) VALUES (?, ?, ?, 1, ?)');
    for (let d = 1; d <= 20; d++) {
      att.run(tariro, day(d), d === 3 || d === 9 ? 'absent' : d === 5 ? 'late' : 'present', pub);
      att.run(kuda, day(d), 'present', pub);
    }
    // Rufaro: no attendance published.

    const g1 = addGuardian(db, { phone: '+263770000001', name: 'Parent One (synthetic)', by: BY, demo: true }, now);
    linkGuardian(db, { guardianId: g1, studentId: tariro, relationship: 'mother', results: true, fees: true, attendance: true, by: BY }, now);
    linkGuardian(db, { guardianId: g1, studentId: kuda, relationship: 'mother', results: true, fees: true, attendance: true, by: BY }, now);
    const g2 = addGuardian(db, { phone: '+263770000002', name: 'Parent Two (synthetic)', by: BY, demo: true }, now);
    linkGuardian(db, { guardianId: g2, studentId: rufaro, relationship: 'sponsor', results: true, fees: false, attendance: true, by: BY }, now);
    addGuardian(db, { phone: '+263770000003', name: 'Parent Three (synthetic)', by: BY, demo: true }, now); // no learners linked

    return {
      guardians: [
        { phone: '+263770000001', name: 'Parent One', code: issueGuardianCode(db, secret, { guardianId: g1, by: BY }, now), note: 'Tariro (Form 2B) + Kuda (Grade 4): everything' },
        { phone: '+263770000002', name: 'Parent Two', code: issueGuardianCode(db, secret, { guardianId: g2, by: BY }, now), note: 'Rufaro (Form 5): results + attendance, NOT fees' },
        { phone: '+263770000004', name: '(not registered)', code: null, note: 'any other number: "not registered" message' },
      ],
    };
  })();
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('../db/index.js');
  const { runMigrations } = await import('../db/migrate.js');
  const cfg = loadConfig();
  try {
    assertSafeForSynthetic(cfg);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  const db = openDatabase(cfg.DATABASE_PATH);
  runMigrations(db);
  const r = seedSynthetic(db, cfg.PHONE_HASH_SECRET);
  db.close();
  console.log('SYNTHETIC learners and guardians loaded (made up; not real people).\n');
  console.log('In the test chat (simulator), use these numbers and codes:\n');
  for (const g of r.guardians) console.log(`  ${g.phone}  ${g.name.padEnd(17)} code: ${g.code ?? '—'}   ${g.note}`);
  console.log('\nThen type e.g. "my child\'s results". Codes are valid 72 hours; run this again for new ones.');
}
