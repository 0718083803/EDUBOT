import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { loadConfig } from '../src/config.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import { purgeExpiredData } from '../src/db/retention.js';
import { listSuggestions } from '../src/content/suggestions.js';
import { Teaching } from '../src/bot/teaching.js';
import { addGuardian, findGuardianId, issueGuardianCode, linkGuardian, revokeGuardian, findStudentId } from '../src/students/admin.js';
import { assertSafeForSynthetic, seedSynthetic } from '../src/students/seed.js';
import { StudentServices } from '../src/students/service.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { makeTestContext } from './helpers.js';

const P1 = '+263770000001'; // Tariro + Kuda, everything
const P2 = '+263770000002'; // Rufaro: results + attendance, NOT fees
const P3 = '+263770000003'; // registered, no learners
const STRANGER = '+263770000009';
const SECRET = 'test-secret-for-students-123';

function setup(opts: { enabled?: boolean; teaching?: boolean } = {}) {
  const t = makeTestContext();
  applyContent(t.db, readContentFile('data/content/school-content.json'));
  let clock = new Date('2026-12-18T08:00:00Z');
  const seeded = seedSynthetic(t.db, SECRET, clock);
  const codes = Object.fromEntries(seeded.guardians.map((g) => [g.phone, g.code]));
  const deps = {
    db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: SECRET, retentionDays: 90,
    clock: () => clock,
    ...(opts.enabled === false ? {} : { students: new StudentServices(SECRET) }),
    ...(opts.teaching ? { teaching: new Teaching('all', SECRET) } : {}),
  };
  let n = 0;
  const sim = t.provider as SimulatorProvider;
  const say = async (from: string, text: string) => {
    const before = sim.transcript(from).length;
    await handleIncoming(deps, { id: `s${++n}`, from, timestamp: '', type: 'text', text });
    return sim
      .transcript(from)
      .slice(before)
      .filter((m) => m.direction === 'outbound')
      .map((m) => (m.message as { text?: string; body?: string }).text ?? (m.message as { body?: string }).body ?? '')
      .join('\n---\n');
  };
  const later = (days: number) => { clock = new Date(clock.getTime() + days * 86_400_000); };
  const access = () => t.db.prepare('SELECT guardian_id, student_id, record_type, outcome FROM record_access_log ORDER BY id').all() as Array<Record<string, unknown>>;
  /** Verify + consent for a parent, ending at the "which child / what record" step. */
  const signIn = async (phone: string) => {
    await say(phone, "my child's results");
    await say(phone, codes[phone]!);
    return say(phone, 'yes');
  };
  return { t, say, later, codes, access, signIn };
}

describe('Phase 3: verification', () => {
  it('asks for the code, verifies, asks consent, then shows ONLY the chosen child\'s published results', async () => {
    const { say, codes } = setup();
    expect(await say(P1, "Can I see my child's results?")).toContain('6-digit code');
    const verified = await say(P1, codes[P1]!.replace(/(\d{3})/, '$1 ')); // "482 917" also works
    expect(verified).toContain("you're verified for 90 days");
    expect(verified).toContain('Reply *YES*');
    const choose = await say(P1, 'YES');
    expect(choose).toContain('Which child?');
    expect(choose).toContain('Kuda (Grade 4)');
    expect(choose).toContain('Tariro (Form 2B)');
    expect(choose).not.toContain('Synthetic'); // first names only
    const results = await say(P1, '2'); // alphabetical: 1 Kuda, 2 Tariro
    expect(results).toContain('Tariro (Form 2B)');
    expect(results).toContain('Results, Term 3 2026');
    expect(results).toContain('English: 72 (B)');
    expect(results).not.toContain('99'); // the 2027 term is NOT published
  });

  it('then fees and attendance for the same child, and "other child"', async () => {
    const { say, signIn } = setup();
    await signIn(P1);
    await say(P1, '2');
    const fees = await say(P1, 'fees');
    expect(fees).toContain('Billed: $360');
    expect(fees).toContain('Paid: $240');
    expect(fees).toContain('Balance due: $120');
    const att = await say(P1, 'attendance');
    expect(att).toContain('Absent: 2');
    expect(att).toContain('Late: 1');
    expect(await say(P1, 'other child')).toContain('Which child?');
    expect(await say(P1, '1')).toContain('What would you like to see for Kuda?');
  });

  it('wrong code: tries left, then locked after 5; a new code from the office works', async () => {
    const { t, say, codes } = setup();
    await say(P1, "my child's results");
    const wrong = codes[P1] === '000000' ? '111111' : '000000';
    expect(await say(P1, wrong)).toContain('4 tries left');
    for (let i = 0; i < 3; i++) await say(P1, wrong);
    expect(await say(P1, wrong)).toContain('locked');
    expect(await say(P1, codes[P1]!)).not.toContain('verified'); // even the right code: locked
    await say(P1, "my child's results");
    const fresh = issueGuardianCode(t.db, SECRET, { guardianId: findGuardianId(t.db, P1), by: 'Office' }, new Date('2026-12-18T08:10:00Z'));
    await say(P1, "my child's results");
    expect(await say(P1, fresh)).toContain('verified');
  });

  it('an expired code is refused; issuing a new code cancels the old one', async () => {
    const { t, say, codes, later } = setup();
    later(4); // 96 h > 72 h
    await say(P1, "my child's results");
    expect(await say(P1, codes[P1]!)).not.toContain('verified');
    const s2 = setup();
    const newer = issueGuardianCode(s2.t.db, SECRET, { guardianId: findGuardianId(s2.t.db, P1), by: 'Office' }, new Date('2026-12-18T08:00:00Z'));
    await s2.say(P1, "my child's results");
    expect(await s2.say(P1, s2.codes[P1]!)).not.toContain('verified'); // old one cancelled
    expect(await s2.say(P1, newer)).toContain('verified');
    void t;
  });

  it('verification lasts 90 days, then a new code is needed', async () => {
    const { say, signIn, later } = setup();
    await signIn(P1);
    later(89);
    expect(await say(P1, "my child's fees balance")).toContain('Which child?');
    later(2);
    expect(await say(P1, "my child's fees balance")).toContain('verification code from the school office');
  });

  it('an unregistered number gets one generic message that reveals nothing', async () => {
    const { say, access } = setup();
    const reply = await say(STRANGER, "my child's results");
    expect(reply).toContain("isn't registered for student services");
    expect(reply).not.toMatch(/Tariro|Kuda|Rufaro|Form 2B/);
    expect(access().at(-1)).toMatchObject({ guardian_id: null, outcome: 'unregistered' });
  });

  it('a registered guardian with no learners linked is told to contact the office', async () => {
    const { t, say } = setup();
    const code = issueGuardianCode(t.db, SECRET, { guardianId: findGuardianId(t.db, P3), by: 'Office' }, new Date('2026-12-18T08:00:00Z'));
    await say(P3, "my child's results");
    await say(P3, code);
    expect(await say(P3, 'yes')).toContain('No learners are linked');
  });
});

describe('Phase 3: shortcuts parents actually use', () => {
  it('typing the office code straight away works, for the number it was issued to only', async () => {
    const { say, codes } = setup();
    expect(await say(STRANGER, codes[P1]!)).not.toContain('verified'); // someone else's number: nothing
    const reply = await say(P1, codes[P1]!);
    expect(reply).toContain("you're verified");
    expect(reply).toContain('Reply *YES*');
  });

  it('a bare "results" (no FAQ answer) starts the verified flow, not "coming soon"', async () => {
    const { say, signIn, later } = setup();
    await signIn(P1);
    later(1); // the conversation has expired; verification has not
    const reply = await say(P1, 'results');
    expect(reply).not.toContain('coming soon');
    expect(reply).toContain('Which child?');
  });
});

describe('Phase 3: one family can never see another family\'s records', () => {
  it('only their own children are listed, and typing another number does not reach other learners', async () => {
    const { say, signIn } = setup();
    expect(await signIn(P2)).toContain('Rufaro (Form 5 Sciences)'); // one child: shown directly
    await signIn(P1);
    expect(await say(P1, '3')).not.toMatch(/Rufaro/); // only 2 children were offered
    expect(await say(P1, 'Rufaro')).not.toMatch(/Physics/);
  });

  it('a permission that is off is refused for that record type only', async () => {
    const { say, signIn, access } = setup();
    await signIn(P2);
    const fees = await say(P2, 'fees');
    expect(fees).toContain("Your access doesn't include fee balance for Rufaro");
    expect(fees).not.toContain('$');
    expect(access().at(-1)).toMatchObject({ record_type: 'fees', outcome: 'no_permission' });
    expect(await say(P2, 'attendance')).toContain('no attendance has been published yet');
    expect(await say(P2, 'results')).toContain('Chemistry: 70 (B)');
  });

  it('revoking takes effect on the very next message, even mid-conversation', async () => {
    const { t, say, signIn } = setup();
    await signIn(P1);
    await say(P1, '2');
    revokeGuardian(t.db, { guardianId: findGuardianId(t.db, P1), studentId: findStudentId(t.db, 'SYN-1001'), by: 'Office' }, new Date());
    const reply = await say(P1, 'results');
    expect(reply).not.toContain('English: 72');
    revokeGuardian(t.db, { guardianId: findGuardianId(t.db, P1), by: 'Office' }, new Date());
    expect(await say(P1, "my child's results")).toContain("isn't registered");
  });

  it('the session is never proof: a verified session on another phone shows nothing', async () => {
    const { t, say, signIn } = setup();
    await signIn(P1);
    // Copy P1's session to a stranger's number (as if forged): the stranger still gets nothing.
    t.db.prepare("INSERT INTO sessions (phone, state_json, expires_at) SELECT ?, state_json, expires_at FROM sessions WHERE phone = ?").run(STRANGER, P1);
    expect(await say(STRANGER, 'results')).not.toMatch(/English|Tariro|Kuda/);
    expect(await say(STRANGER, '1')).not.toMatch(/English|Tariro|Kuda/);
  });
});

describe('Phase 3: consent', () => {
  it('nothing is shown before YES; NO shows nothing; "stop records" withdraws it', async () => {
    const { say, codes, access } = setup();
    await say(P2, "my child's results");
    await say(P2, codes[P2]!);
    expect(await say(P2, 'no')).toContain('no records will be shown');
    expect(await say(P2, "my child's results")).toContain('Reply *YES*');
    expect(await say(P2, 'yes')).toContain('Physics');
    expect(await say(P2, 'stop records')).toContain('no student records will be shown');
    expect(access().some((r) => r.outcome === 'consent_withdrawn')).toBe(true);
    expect(await say(P2, "my child's results")).toContain('Reply *YES*');
  });
});

describe('Phase 3: switch, logs, records of access', () => {
  it('switched off: the old "coming soon" reply, nothing read', async () => {
    const { say, access } = setup({ enabled: false });
    expect(await say(P1, "my child's results")).toContain('coming soon');
    expect(access()).toEqual([]);
  });

  it('refuses to start on the PC WhatsApp link, and in production without a written approval reference', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', WHATSAPP_PROVIDER: 'linked', STUDENT_SERVICES_ENABLED: 'true' })).toThrow(/linked WhatsApp/);
    const prod = { NODE_ENV: 'production', WHATSAPP_PROVIDER: 'meta', PHONE_HASH_SECRET: 'x'.repeat(30), META_ACCESS_TOKEN: 'a', META_PHONE_NUMBER_ID: '12345678', META_APP_SECRET: 'b', META_VERIFY_TOKEN: 'c'.repeat(20), STUDENT_SERVICES_ENABLED: 'true' };
    expect(() => loadConfig(prod)).toThrow(/STUDENT_DATA_APPROVAL_REF/);
    expect(() => loadConfig({ ...prod, STUDENT_DATA_APPROVAL_REF: 'Letter from the Head, 2027-01-10' })).not.toThrow();
  });

  it('every look-up and verification attempt is recorded with IDs and outcome only', async () => {
    const { say, signIn, access } = setup();
    await signIn(P1);
    await say(P1, '2');
    const rows = access();
    expect(rows.map((r) => r.outcome)).toEqual(['code_ok', 'consent_granted', 'shown']);
    expect(rows.at(-1)).toMatchObject({ record_type: 'results' });
    expect(Object.keys(rows[0]!).sort()).toEqual(['guardian_id', 'outcome', 'record_type', 'student_id']);
  });

  it('logs contain no codes, names, admission numbers, scores or balances', async () => {
    const { t, say, signIn, codes } = setup();
    await signIn(P1);
    await say(P1, '2');
    await say(P1, 'fees');
    await say(P1, 'attendance');
    const log = t.output.text;
    for (const secret of [codes[P1]!, 'Tariro', 'Kuda', 'SYN-1001', 'English', '$120', 'Synthetic', P1, P1.slice(1)]) {
      expect(log).not.toContain(secret);
    }
  });

  it('codes and student-services messages never reach the unanswered list or tester teaching', async () => {
    const { t, say, codes } = setup({ teaching: true });
    await say(P1, "my child's results");
    await say(P1, codes[P1]!);
    await say(P1, 'teach: something');
    const unanswered = t.db.prepare('SELECT question FROM unanswered_questions').all();
    expect(JSON.stringify(unanswered)).not.toContain(codes[P1]!);
    expect(listSuggestions(t.db)).toEqual([]);
  });

  it('a normal question in the middle of the flow still gets its normal answer', async () => {
    const { say } = setup();
    await say(P1, "my child's results");
    expect(await say(P1, 'where is campus 3')).toContain('Glen View 7');
  });

  it('access records are kept 1 year; expired unused codes are cleaned up', async () => {
    const { t, signIn } = setup();
    await signIn(P1);
    const purged = purgeExpiredData(t.db, 90, new Date('2028-01-01T00:00:00Z'));
    expect(purged.accessLog).toBe(2);
    expect(purged.codes).toBeGreaterThanOrEqual(1); // Parent Two's unused code
  });
});

describe('Phase 3: synthetic data and staff actions', () => {
  it('the seeder refuses production and the real WhatsApp database', () => {
    expect(() => assertSafeForSynthetic({ NODE_ENV: 'production', DATABASE_PATH: 'x.db', WHATSAPP_PROVIDER: 'meta' })).toThrow(/production/);
    expect(() => assertSafeForSynthetic({ NODE_ENV: 'development', DATABASE_PATH: './data/edubot-whatsapp.db', WHATSAPP_PROVIDER: 'simulator' })).toThrow(/WhatsApp database/);
    expect(() => assertSafeForSynthetic({ NODE_ENV: 'development', DATABASE_PATH: './data/edubot.db', WHATSAPP_PROVIDER: 'linked' })).toThrow();
    expect(() => assertSafeForSynthetic({ NODE_ENV: 'development', DATABASE_PATH: './data/edubot.db', WHATSAPP_PROVIDER: 'simulator' })).not.toThrow();
  });

  it('codes are stored only as a hash; staff actions are audited without personal data', () => {
    const { t, codes } = setup();
    const stored = JSON.stringify(t.db.prepare('SELECT * FROM guardian_verifications').all());
    expect(stored).not.toContain(codes[P1]!);
    const audit = JSON.stringify(t.db.prepare('SELECT * FROM audit_log').all());
    expect(audit).toContain('code.issue');
    for (const p of [codes[P1]!, P1, 'Tariro', 'Parent One']) expect(audit).not.toContain(p);
  });

  it('staff actions need a staff name, and a phone number in international format', () => {
    const { t } = setup();
    expect(() => addGuardian(t.db, { phone: '+263771234567', name: 'X', by: '' })).toThrow(/staff name/);
    expect(() => addGuardian(t.db, { phone: '0771234567', name: 'X', by: 'Office' })).toThrow(/international format/);
    const id = addGuardian(t.db, { phone: '+263 77 123 4567', name: 'New Parent', by: 'Office' });
    linkGuardian(t.db, { guardianId: id, studentId: findStudentId(t.db, 'SYN-1002'), results: true, fees: false, attendance: false, by: 'Office' });
    expect(() => issueGuardianCode(t.db, SECRET, { guardianId: id, by: '' })).toThrow();
  });
});
