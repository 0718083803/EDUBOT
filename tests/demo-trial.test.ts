import { describe, expect, it } from 'vitest';
import { handleIncoming } from '../src/bot/pipeline.js';
import { loadConfig, realDataAllowed } from '../src/config.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import { addGuardian, addStudent } from '../src/students/admin.js';
import { canView, childrenOf, findGuardian } from '../src/students/access.js';
import { seedSynthetic } from '../src/students/seed.js';
import { StudentServices } from '../src/students/service.js';
import type { SimulatorProvider } from '../src/whatsapp/simulator.js';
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

  it('the PC linked mode still refuses student services, trial or not', () => {
    expect(() => loadConfig({ WHATSAPP_PROVIDER: 'linked', STUDENT_SERVICES_ENABLED: 'true', DEMO_TRIAL_REF: 'x' })).toThrow(/linked/);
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
