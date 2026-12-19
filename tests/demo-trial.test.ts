import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { loadConfig, realDataAllowed } from '../src/config.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import { addGuardian, addStudent } from '../src/students/admin.js';
import { canView, childrenOf, findGuardian } from '../src/students/access.js';
import { seedSynthetic } from '../src/students/seed.js';
import { StudentServices } from '../src/students/service.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
import { toIncomingLinked } from '../src/whatsapp/linkedMapping.js';
import { makeTestContext } from './helpers.js';

const P1 = '+263770000001'; // seeded: Tariro + Kuda
const SECRET = 'test-secret-for-demo-trial-1';

/** A production Meta configuration with student services on (values are fake). */
const prodStudents = {
  NODE_ENV: 'production',
  WHATSAPP_PROVIDER: 'meta',
  PHONE_HASH_SECRET: 'a-real-production-secret-value',
  META_ACCESS_TOKEN: 'fake-token',
  META_PHONE_NUMBER_ID: '123456789012345',
  META_APP_SECRET: 'fake-app-secret',
  META_VERIFY_TOKEN: 'a-long-enough-verify-token',
  STUDENT_SERVICES_ENABLED: 'true',
};

function setup(realData: boolean) {
  const t = makeTestContext();
  applyContent(t.db, readContentFile('data/content/school-content.json'));
  const clock = new Date('2026-12-18T08:00:00Z');
  const seeded = seedSynthetic(t.db, SECRET, clock);
  const codes = Object.fromEntries(seeded.guardians.map((g) => [g.phone, g.code]));
  const deps = {
    db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: SECRET, retentionDays: 90,
    clock: () => clock,
    students: new StudentServices(SECRET, { realDataAllowed: realData }),
  };
  let n = 0;
  const sim = t.provider as SimulatorProvider;
  const say = async (from: string, text: string) => {
    const before = sim.transcript(from).length;
    await handleIncoming(deps, { id: `d${++n}`, from, timestamp: '', type: 'text', text });
    return sim.transcript(from).slice(before).filter((m) => m.direction === 'outbound')
      .map((m) => (m.message as { text?: string; body?: string }).text ?? (m.message as { body?: string }).body ?? '').join('\n---\n');
  };
  const signIn = async (phone: string) => {
    await say(phone, "my child's results");
    await say(phone, codes[phone]!);
    return say(phone, 'yes');
  };
  return { t, say, signIn, clock };
}

describe('demo-only trial: configuration', () => {
  it('production student services start with DEMO_TRIAL_REF instead of the real-data approval', () => {
    expect(() => loadConfig(prodStudents)).toThrow(/STUDENT_DATA_APPROVAL_REF.*DEMO_TRIAL_REF/);
    const cfg = loadConfig({ ...prodStudents, DEMO_TRIAL_REF: 'School go-ahead 2026-12-19' });
    expect(cfg.DEMO_TRIAL_REF).toBe('School go-ahead 2026-12-19');
    expect(realDataAllowed(cfg)).toBe(false); // a trial never opens the real-data gate
  });

  it('the real-data gate needs BOTH the approval and the security review; the trial reference adds nothing', () => {
    expect(realDataAllowed({ STUDENT_DATA_APPROVAL_REF: 'A-1', SECURITY_REVIEW_REF: undefined })).toBe(false);
    expect(realDataAllowed({ STUDENT_DATA_APPROVAL_REF: undefined, SECURITY_REVIEW_REF: 'S-1' })).toBe(false);
    expect(realDataAllowed({ STUDENT_DATA_APPROVAL_REF: 'A-1', SECURITY_REVIEW_REF: 'S-1' })).toBe(true);
    const both = loadConfig({ ...prodStudents, DEMO_TRIAL_REF: 'x', STUDENT_DATA_APPROVAL_REF: 'A-1', SECURITY_REVIEW_REF: 'S-1' });
    expect(realDataAllowed(both)).toBe(true);
  });

  it('the PC linked mode runs records ONLY for a demo-only trial', () => {
    const linked = { WHATSAPP_PROVIDER: 'linked', STUDENT_SERVICES_ENABLED: 'true' };
    expect(() => loadConfig(linked)).toThrow(/linked.*demo-only trial/);
    const trial = loadConfig({ ...linked, DEMO_TRIAL_REF: 'x', ESMS_INTEGRATION_ENABLED: 'true', ESMS_KEYS: 'k1:' + 'A'.repeat(44) });
    expect(trial.STUDENT_SERVICES_ENABLED).toBe(true);
    // real data allowed → the PC mode is refused again, trial reference or not
    expect(() => loadConfig({ ...linked, DEMO_TRIAL_REF: 'x', STUDENT_DATA_APPROVAL_REF: 'A-1', SECURITY_REVIEW_REF: 'S-1' })).toThrow(/linked/);
    expect(() => loadConfig({ WHATSAPP_PROVIDER: 'linked', STUDENT_SERVICES_ENABLED: 'true', ESMS_INTEGRATION_ENABLED: 'true', ESMS_KEYS: 'k1:' + 'A'.repeat(44) })).toThrow(/ESMS_INTEGRATION_ENABLED/);
  });
});

describe('demo-only trial: only made-up people are ever shown', () => {
  it('the synthetic seed marks its people as demo', () => {
    const { t } = setup(false);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM guardians WHERE is_demo = 0').get()).toEqual({ n: 0 });
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM students WHERE is_demo = 0').get()).toEqual({ n: 0 });
  });

  it('demo parents still work end to end in demo-only mode', async () => {
    const { signIn, say } = setup(false);
    await signIn(P1);
    expect(await say(P1, '1')).not.toContain("isn't registered");
  });

  it('a parent NOT marked demo is refused, even when verified, agreed and linked (inserted directly)', async () => {
    const { t, signIn, say, clock } = setup(false);
    await signIn(P1);
    t.db.prepare('UPDATE guardians SET is_demo = 0 WHERE phone = ?').run(P1);
    const reply = await say(P1, "my child's results");
    expect(reply).toContain("isn't registered");
    expect(reply).not.toMatch(/Tariro|Kuda/);
    const kuda = (t.db.prepare("SELECT id FROM students WHERE admission_no = 'SYN-1002'").get() as { id: number }).id;
    expect(canView(t.db, P1, kuda, 'results', clock)).toMatchObject({ ok: false, reason: 'unregistered' });
    expect(findGuardian(t.db, P1)).toBeNull();
  });

  it('a learner NOT marked demo is never listed or shown, while the demo sibling still is', async () => {
    const { t, signIn, say, clock } = setup(false);
    t.db.prepare("UPDATE students SET is_demo = 0 WHERE admission_no = 'SYN-1002'").run(); // Kuda
    const kuda = (t.db.prepare("SELECT id FROM students WHERE admission_no = 'SYN-1002'").get() as { id: number }).id;
    const reply = (await signIn(P1)) + (await say(P1, "my child's results")) + (await say(P1, 'other child'));
    expect(reply).not.toContain('Kuda');
    const g = (t.db.prepare('SELECT id FROM guardians WHERE phone = ?').get(P1) as { id: number }).id;
    expect(childrenOf(t.db, g).map((c) => c.firstName)).toEqual(['Tariro']);
    expect(canView(t.db, P1, kuda, 'results', clock).ok).toBe(false);
  });

  it('the same people ARE shown once the real-data gate is open (the check works both ways)', async () => {
    const { t, signIn, say } = setup(true);
    t.db.prepare('UPDATE guardians SET is_demo = 0 WHERE phone = ?').run(P1);
    t.db.prepare("UPDATE students SET is_demo = 0 WHERE admission_no = 'SYN-1002'").run();
    await signIn(P1);
    const g = (t.db.prepare('SELECT id FROM guardians WHERE phone = ?').get(P1) as { id: number }).id;
    expect(childrenOf(t.db, g, { realDataAllowed: true }).map((c) => c.firstName).sort()).toEqual(['Kuda', 'Tariro']);
    expect(await say(P1, "my child's results")).not.toContain("isn't registered");
  });

  it('the staff command records people as demo when asked (the CLI does this whenever real data is not allowed)', () => {
    const { t } = setup(false);
    addGuardian(t.db, { phone: '+263771111111', name: 'Trial parent', by: 'Office', demo: true });
    addStudent(t.db, { admissionNo: 'TRIAL-1', name: 'Trial learner', className: 'Form 1', by: 'Office', demo: true });
    expect(t.db.prepare("SELECT is_demo FROM guardians WHERE phone = '+263771111111'").get()).toEqual({ is_demo: 1 });
    expect(t.db.prepare("SELECT is_demo FROM students WHERE admission_no = 'TRIAL-1'").get()).toEqual({ is_demo: 1 });
    addGuardian(t.db, { phone: '+263772222222', name: 'Unmarked', by: 'Office' });
    expect(findGuardian(t.db, '+263772222222')).toBeNull(); // unmarked = treated as real = refused in demo-only mode
  });
});

describe('PC linked mode: records only for a number WhatsApp confirmed', () => {
  it('maps a hidden-number sender as unconfirmed and a real number as confirmed', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    const m = { key: { id: 'A1', remoteJid: '123456789012345@lid' }, messageTimestamp: now / 1000, message: { conversation: 'hi' } };
    expect(toIncomingLinked(m, '+123456789012345', now, false)).toMatchObject({ senderUnconfirmed: true });
    const real = toIncomingLinked({ ...m, key: { id: 'A2', remoteJid: '263770000001@s.whatsapp.net' } }, '+263770000001', now, true);
    expect(real).not.toHaveProperty('senderUnconfirmed');
  });

  it('an unconfirmed sender whose stand-in id EQUALS a registered parent gets nothing: no code check, no consent, no records', async () => {
    const t = makeTestContext();
    applyContent(t.db, readContentFile('data/content/school-content.json'));
    const clock = new Date('2026-12-18T08:00:00Z');
    const seeded = seedSynthetic(t.db, SECRET, clock);
    const code = seeded.guardians.find((g) => g.phone === P1)!.code;
    const deps = {
      db: t.db, provider: t.provider, logger: t.logger, schoolName: 'EduVest', phoneHashSecret: SECRET, retentionDays: 90,
      clock: () => clock, students: new StudentServices(SECRET, { realDataAllowed: false }),
    };
    const sim = t.provider as SimulatorProvider;
    let n = 0;
    const sayAs = async (text: string) => {
      const before = sim.transcript(P1).length;
      await handleIncoming(deps, { id: `u${++n}`, from: P1, timestamp: '', type: 'text', text, senderUnconfirmed: true });
      return sim.transcript(P1).slice(before).filter((m) => m.direction === 'outbound')
        .map((m) => (m.message as { text?: string; body?: string }).text ?? (m.message as { body?: string }).body ?? '').join('\n');
    };
    expect(await sayAs("my child's results")).toContain("can't confirm your WhatsApp number");
    expect(await sayAs(code)).not.toContain('verified');
    expect(await sayAs('yes')).not.toMatch(/Tariro|Kuda/);
    const after = (await sayAs("my child's results")) + (await sayAs('1'));
    expect(after).not.toMatch(/Tariro|Kuda|Mathematics/);
    // the code was never tried and is still usable from a confirmed sender; no consent recorded
    expect(t.db.prepare('SELECT SUM(attempts) AS a FROM guardian_verifications').get()).toEqual({ a: 0 });
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM consent_records').get()).toEqual({ n: 0 });
    expect(t.db.prepare("SELECT status FROM guardians WHERE phone = ?").get(P1)).not.toEqual({ status: 'verified' });
  });

  it('the same parent from a confirmed number works normally', async () => {
    const { signIn, say } = setup(false);
    await signIn(P1);
    expect(await say(P1, "my child's results")).not.toContain("can't confirm");
  });
});
