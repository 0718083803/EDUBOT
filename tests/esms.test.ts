import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { purgeExpiredData } from '../src/db/retention.js';
import { signatureFor } from '../src/esms/auth.js';
import { ESMS_BASE } from '../src/esms/router.js';
import { addGuardian, holdAccess, revokeGuardian, unholdAccess } from '../src/students/admin.js';
import { linkGuardian, findStudentId } from '../src/students/admin.js';
import { makeTestContext } from './helpers.js';

const SECRET_B64 = Buffer.from('esms-test-secret-for-the-contract-tests-0001').toString('base64');
const OTHER_B64 = Buffer.from('another-esms-test-secret-used-for-rotation-02').toString('base64');
const PARENT = '+263770000011';
const STRANGER = '+263770000099';

function setup(env: Record<string, string> = {}) {
  const t = makeTestContext({
    STUDENT_SERVICES_ENABLED: 'true',
    ESMS_INTEGRATION_ENABLED: 'true',
    ESMS_KEYS: `k1:${SECRET_B64},k2:${OTHER_B64}`,
    ...env,
  });
  let seq = 0;
  const send = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    o: { key?: string; ts?: string; keyId?: string; secret?: string; tamper?: boolean; rawBody?: string } = {},
  ) => {
    const raw = o.rawBody ?? (body === undefined ? '' : JSON.stringify(body));
    const ts = o.ts ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const key = o.key ?? `k-${randomUUID()}`;
    const full = `${ESMS_BASE}${path}`;
    const sig = signatureFor(Buffer.from(o.secret ?? SECRET_B64, 'base64'), method, full, ts, key, raw);
    const req = (method === 'GET' ? request(t.app).get(full) : request(t.app).post(full))
      .set('X-ESMS-Key-Id', o.keyId ?? 'k1')
      .set('X-ESMS-Timestamp', ts)
      .set('Idempotency-Key', key)
      .set('X-ESMS-Signature', sig);
    if (method === 'GET') return req;
    return req.set('Content-Type', 'application/json').send(o.tamper ? raw.replace('s:41', 's:42') : raw);
  };
  const ev = (type: string, data: Record<string, unknown>, sequence = ++seq) => ({ sequence, type, occurred_at: '2027-01-20T07:14:58Z', data });
  const events = (list: unknown[], o: Parameters<typeof send>[3] = {}) => send('POST', '/events', { batch_id: `b-${randomUUID()}`, events: list }, o);
  const guardian = (ref = 'g:12', phone = PARENT, extra: Record<string, unknown> = {}) =>
    ev('guardian.upsert', { guardian_ref: ref, phone_e164: phone, status: 'active', contact_consent: { status: 'granted', source: 'paper_form' }, is_demo: true, ...extra });
  const learner = (ref = 's:41', first = 'Tariro', extra: Record<string, unknown> = {}) =>
    ev('learner.upsert', { learner_ref: ref, first_name: first, class_name: 'Form 2B', campus_ref: 'c:2', status: 'active', is_demo: true, ...extra });
  const link = (perms = { results: true, fees: true, attendance: true }, g = 'g:12', s = 's:41', sequence?: number) =>
    ev('link.upsert', { guardian_ref: g, learner_ref: s, relationship: 'mother', permissions: perms }, sequence);
  const results = (s = 's:41', score = 72) =>
    ev('results.release', {
      learner_ref: s,
      term: { ref: 't:7', label: 'Term 1 2027', sort_key: '2027-1' },
      subjects: [{ subject: 'English', percentage: score, grade: 'B' }, { subject: 'Mathematics', percentage: 64.5, grade: null }],
      released_at: '2027-04-10T10:00:00Z',
      released_by: 'u:3',
    });
  /** The parent's side, through the simulator. */
  let n = 0;
  const parent = async (text: string, from = PARENT) => {
    await request(t.app).post('/sim/send').send({ from, text, id: `p${++n}` });
    const res = await request(t.app).get(`/sim/conversations/${encodeURIComponent(from)}`);
    const out = (res.body.transcript as Array<{ direction: string; message: { text?: string; body?: string } }>).filter((m) => m.direction === 'outbound');
    return out.at(-1)?.message.text ?? out.at(-1)?.message.body ?? '';
  };
  const code = async (ref = 'g:12') => (await send('POST', `/guardians/${ref}/codes`, { issued_by: 'u:7' })).body.code as string;
  /** Registers the standard family and takes the parent through code + consent. */
  const family = async () => {
    expect((await events([guardian(), learner(), link(), results()])).status).toBe(200);
    const issued = await code(); // the office gives the parent the code first
    expect(await parent("my child's results")).toContain('6-digit code');
    await parent(issued);
    return parent('yes');
  };
  return { t, send, ev, events, guardian, learner, link, results, parent, code, family };
}

describe('ESMS integration: signed requests', () => {
  it('accepts a correctly signed request and matches the contract test vector', async () => {
    const { send } = setup();
    expect((await send('GET', '/status')).status).toBe(200);
    // docs/esms-contract.md §3 test vector
    const v = signatureFor(
      Buffer.from('ZWR1Ym90LWVzbXMtdGVzdC12ZWN0b3Itb25seS0wMDAwMDA=', 'base64'),
      'POST',
      '/integrations/esms/v1/events',
      '2027-01-20T07:15:03Z',
      'test-key-0000000001',
      '{"batch_id":"b-test-1","events":[{"sequence":1,"type":"learner.remove","occurred_at":"2027-01-20T07:14:58Z","data":{"learner_ref":"s:41"}}]}',
    );
    expect(v).toBe('v1=721bfb1bdb36ea69dca8eb9bb3043132063a586fbbfa63e0caed6d7030bd2acd');
  });

  it('refuses a wrong signature, unknown key, old timestamp, changed body or missing header, and writes nothing', async () => {
    const { t, events, learner, send } = setup();
    const old = new Date(Date.now() - 6 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const cases = [
      [await events([learner()], { secret: Buffer.from('wrong-secret-wrong-secret-wrong-secret!!').toString('base64') }), 'bad_signature'],
      [await events([learner()], { keyId: 'k9' }), 'unknown_key'],
      [await events([learner()], { ts: old }), 'stale_timestamp'],
      [await events([learner()], { tamper: true }), 'bad_signature'],
    ] as const;
    for (const [res, code] of cases) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe(code);
    }
    const missing = await request(t.app).get(`${ESMS_BASE}/status`);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('missing_header');
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM students WHERE source = 'esms'").get()).toEqual({ n: 0 });
    void send;
  });

  it('the second key works too (rotation)', async () => {
    const { send } = setup();
    expect((await send('GET', '/status', undefined, { keyId: 'k2', secret: OTHER_B64 })).status).toBe(200);
  });

  it('is switched off by default (503), and refused with the PC WhatsApp mode or without keys', async () => {
    const t = makeTestContext();
    const res = await request(t.app).get(`${ESMS_BASE}/status`);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('integration_disabled');
    expect(() => loadConfig({ NODE_ENV: 'test', STUDENT_SERVICES_ENABLED: 'true', ESMS_INTEGRATION_ENABLED: 'true' })).toThrow(/ESMS_KEYS/);
    expect(() => loadConfig({ NODE_ENV: 'test', ESMS_INTEGRATION_ENABLED: 'true', ESMS_KEYS: `k1:${SECRET_B64}` })).toThrow(/STUDENT_SERVICES_ENABLED/);
    expect(() => loadConfig({ NODE_ENV: 'test', WHATSAPP_PROVIDER: 'linked', ESMS_INTEGRATION_ENABLED: 'true', ESMS_KEYS: `k1:${SECRET_B64}` })).toThrow(/linked/);
    expect(() => loadConfig({ NODE_ENV: 'test', ESMS_KEYS: 'k1:c2hvcnQ=' })).toThrow(/32 bytes/);
  });

  it('rate-limits at 60 requests a minute per key', async () => {
    const { send } = setup();
    for (let i = 0; i < 60; i++) await send('GET', '/status');
    const res = await send('GET', '/status');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
  });
});

describe('ESMS integration: events', () => {
  it('same key + same body → same answer, applied once; same key + different body → 409', async () => {
    const { t, send, learner } = setup();
    const body = { batch_id: 'b-1', events: [learner()] };
    const first = await send('POST', '/events', body, { key: 'same-key-000000001' });
    const again = await send('POST', '/events', body, { key: 'same-key-000000001' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM students WHERE source = 'esms'").get()).toEqual({ n: 1 });
    const other = await send('POST', '/events', { batch_id: 'b-2', events: [learner('s:42')] }, { key: 'same-key-000000001' });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('idempotency_conflict');
  });

  it('one invalid event → 422 with its index; nothing in the batch is applied', async () => {
    const { t, events, guardian, learner, link } = setup();
    const res = await events([guardian(), learner(), link({ results: true, fees: true } as never)]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('invalid_event');
    expect(res.body.error.details).toContainEqual({ index: 2, field: 'data.permissions.attendance', problem: 'required' });
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM guardians WHERE source = 'esms'").get()).toEqual({ n: 0 });
  });

  it('unknown fields are refused, so extra personal data cannot slip through', async () => {
    const { events, learner } = setup();
    // v1.3 allows last_name on learners only; anything else unlisted is still refused.
    const res = await events([learner('s:41', 'Tariro', { date_of_birth: '2010-01-01' })]);
    expect(res.status).toBe(422);
    expect(res.body.error.details[0]).toMatchObject({ index: 0, problem: 'unknown_field' });
    expect(JSON.stringify(res.body)).not.toContain('2010-01-01');
  });

  it('a link to a learner EDUBOT never received → 422 unknown_reference, nothing applied', async () => {
    const { t, events, guardian, link } = setup();
    const res = await events([guardian(), link()]);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'unknown_reference', details: [{ index: 1, field: 'data.learner_ref' }] });
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM guardians WHERE source = 'esms'").get()).toEqual({ n: 0 });
  });

  it('real (non-demo) people are refused while the real-data gate is closed', async () => {
    const { t, events, learner } = setup();
    const res = await events([learner('s:41', 'Tariro', { is_demo: false })]);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('real_data_not_permitted');
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM students WHERE source = 'esms'").get()).toEqual({ n: 0 });
    const open = setup({ STUDENT_DATA_APPROVAL_REF: 'Head, letter 2027-01-10', SECURITY_REVIEW_REF: 'Phase 6 review 2027-02-01' });
    expect((await open.events([open.learner('s:41', 'Tariro', { is_demo: false })])).status).toBe(200);
  });

  it('an older event never undoes a newer one (superseded)', async () => {
    const { t, events, guardian, learner, link } = setup();
    await events([guardian(), learner()]);
    expect((await events([link({ results: true, fees: false, attendance: false }, 'g:12', 's:41', 12)])).status).toBe(200);
    const late = await events([link({ results: true, fees: true, attendance: true }, 'g:12', 's:41', 10)]);
    expect(late.status).toBe(200);
    expect(late.body.superseded).toEqual([10]);
    expect(t.db.prepare('SELECT can_view_fees AS fees FROM guardian_permissions').get()).toEqual({ fees: 0 });
  });

  it('events in a batch must be in increasing sequence order', async () => {
    const { events, learner } = setup();
    const res = await events([learner('s:41', 'A', {}), { ...learner('s:42'), sequence: 1 }].map((e, i) => ({ ...e, sequence: i === 0 ? 5 : 3 })));
    expect(res.status).toBe(422);
    expect(res.body.error.details[0]).toMatchObject({ index: 1, problem: 'sequence_not_increasing' });
  });

  it('one WhatsApp number can belong to only one guardian', async () => {
    const { events, guardian } = setup();
    await events([guardian('g:12')]);
    const res = await events([guardian('g:13')]);
    expect(res.status).toBe(422);
    expect(res.body.error.details[0]).toMatchObject({ field: 'data.phone_e164', problem: 'phone_in_use' });
  });
});

describe('ESMS integration: what the parent sees on WhatsApp', () => {
  it('a family registered in ESMS verifies with an ESMS-issued code and sees released results only', async () => {
    const { family, parent } = setup();
    const shown = await family();
    expect(shown).toContain('Tariro (Form 2B)');
    expect(shown).toContain('Results, Term 1 2027');
    expect(shown).toContain('English: 72 (B)');
    expect(shown).toContain('Mathematics: 64.5');
    expect(await parent('attendance')).toContain('no attendance has been published yet');
  });

  it('fees use the balance worked out by ESMS', async () => {
    const { family, events, ev, parent } = setup();
    await family();
    await events([
      ev('fees.summary', {
        learner_ref: 's:41', period: { ref: 'p:2027-T1', label: 'Term 1 2027', sort_key: '2027-1' }, currency: 'USD',
        billed_minor: 36000, paid_minor: 40000, balance_minor: -4000, as_of: '2027-02-01T09:00:00Z',
      }),
    ]);
    const fees = await parent('fees');
    expect(fees).toContain('Fees, Term 1 2027');
    expect(fees).toContain('In credit: $40');
  });

  it('results.withdraw → the parent sees "not published yet" and nothing else', async () => {
    const { family, events, ev, parent } = setup();
    await family();
    await events([ev('results.withdraw', { learner_ref: 's:41', term_ref: 't:7' })]);
    const reply = await parent('results');
    expect(reply).toContain('no results has been published yet');
    expect(reply).not.toContain('English');
  });

  it('a permission switched off in ESMS is refused on the very next message', async () => {
    const { family, events, link, parent } = setup();
    await family();
    await events([link({ results: false, fees: true, attendance: true })]);
    expect(await parent('results')).toContain("Your access doesn't include results");
  });

  it('a changed phone number must verify and agree again; the old number gets nothing', async () => {
    const { family, events, guardian, parent, code } = setup();
    await family();
    await events([guardian('g:12', '+263770000012')]);
    expect(await parent('results')).toContain("isn't registered");
    expect(await parent("my child's results", '+263770000012')).toContain('verification code from the school office');
    const fresh = await code();
    await parent(fresh, '+263770000012'); // typed straight away, without asking first
    expect(await parent('results', '+263770000012')).toContain('Reply *YES*');
  });

  it('a removed guardian or learner loses access at once and the records are deleted', async () => {
    const { t, family, events, ev, parent } = setup();
    await family();
    await events([ev('learner.remove', { learner_ref: 's:41' })]);
    expect(await parent('results')).toContain('No learners are linked');
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM results').get()).toEqual({ n: 0 });
    await events([ev('guardian.remove', { guardian_ref: 'g:12' })]);
    expect(await parent("my child's results")).toContain("isn't registered");
  });
});

describe('ESMS integration: nightly snapshot', () => {
  it('a link missing from the snapshot is switched off → the parent is refused next time', async () => {
    const { send, family, parent, events, learner, ev } = setup();
    await family();
    await events([learner('s:50', 'Kuda'), ev('link.upsert', { guardian_ref: 'g:12', learner_ref: 's:50', relationship: 'mother', permissions: { results: true, fees: false, attendance: false } })]);
    const res = await send('POST', '/snapshots', {
      snapshot_id: 'snap-1', part: 1, parts: 1, as_of_sequence: 100,
      links: [{ guardian_ref: 'g:12', learner_ref: 's:50', relationship: 'mother', permissions: { results: true, fees: false, attendance: false } }],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ complete: true, counts: { switched_off: 1, unchanged: 1, corrected: 0 }, unknown: [] });
    const reply = await parent('results');
    expect(reply).not.toContain('Tariro');
  });

  it('waits for all parts, corrects permissions, reports unknown links, and respects newer events', async () => {
    const { t, send, events, guardian, learner, link } = setup();
    await events([guardian(), learner(), learner('s:50', 'Kuda'), link({ results: true, fees: true, attendance: true }, 'g:12', 's:41', 200)]);
    await events([link({ results: true, fees: true, attendance: true }, 'g:12', 's:50', 201)]);
    const part1 = await send('POST', '/snapshots', {
      snapshot_id: 'snap-2', part: 1, parts: 2, as_of_sequence: 200,
      links: [{ guardian_ref: 'g:12', learner_ref: 's:41', relationship: 'mother', permissions: { results: true, fees: false, attendance: true } }],
    });
    expect(part1.body).toMatchObject({ complete: false, received_parts: 1 });
    const part2 = await send('POST', '/snapshots', {
      snapshot_id: 'snap-2', part: 2, parts: 2, as_of_sequence: 200,
      links: [{ guardian_ref: 'g:99', learner_ref: 's:41', relationship: 'father', permissions: { results: true, fees: false, attendance: false } }],
    });
    // s:41 corrected (fees off); s:50 changed by event 201 > 200 → kept; g:99 unknown
    expect(part2.body).toMatchObject({ complete: true, counts: { corrected: 1, unchanged: 1, switched_off: 0 }, unknown: [{ guardian_ref: 'g:99', learner_ref: 's:41' }] });
    expect(t.db.prepare('SELECT can_view_fees AS f FROM guardian_permissions p JOIN students s ON s.id = p.student_id WHERE s.external_ref = ?').get('s:41')).toEqual({ f: 0 });
    const status = await send('GET', '/status');
    expect(status.body).toMatchObject({ enabled: true, real_data_allowed: false, last_snapshot: { id: 'snap-2', complete: true } });
  });
});

describe('ESMS integration: codes and feedback', () => {
  it('a code is returned once, stored only as a hash, never replayed; ineligible guardians are refused', async () => {
    const { t, send, events, guardian, learner, link } = setup();
    await events([guardian()]);
    const none = await send('POST', '/guardians/g:12/codes', { issued_by: 'u:7' });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('not_eligible');
    await events([learner(), link()]);
    const ok = await send('POST', '/guardians/g:12/codes', { issued_by: 'u:7' }, { key: 'code-key-000000001' });
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body.code).toMatch(/^\d{6}$/);
    const stored = JSON.stringify(t.db.prepare('SELECT * FROM guardian_verifications').all()) + JSON.stringify(t.db.prepare('SELECT * FROM esms_requests').all());
    expect(stored).not.toContain(ok.body.code);
    const replay = await send('POST', '/guardians/g:12/codes', { issued_by: 'u:7' }, { key: 'code-key-000000001' });
    expect(replay.status).toBe(409);
    expect(JSON.stringify(replay.body)).not.toMatch(/\d{6}/);
    expect(JSON.stringify(t.db.prepare("SELECT details_json FROM audit_log WHERE action = 'code.issue'").all())).toContain('u:7');
  });

  it('verification, YES and "stop records" appear in /feedback for ESMS, with refs only', async () => {
    const { send, family, parent } = setup();
    await family();
    await parent('stop records');
    const res = await send('GET', '/feedback?after=0');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { type: string; data: { status?: string } }) => `${i.type}:${i.data.status ?? ''}`)).toEqual([
      'guardian.verified:',
      'consent.changed:granted',
      'consent.changed:withdrawn',
    ]);
    expect(res.body.items[0].data.guardian_ref).toBe('g:12');
    expect(JSON.stringify(res.body)).not.toContain(PARENT);
    const next = await send('GET', `/feedback?after=${res.body.next_cursor}`);
    expect(next.body.items).toEqual([]);
  });
});

describe('ESMS integration: privacy and housekeeping', () => {
  it('after a full run, the log holds no phone, name, mark, balance or code', async () => {
    const { t, family, code, parent } = setup();
    await family();
    await parent('fees');
    const issued = await code();
    for (const secret of [PARENT, PARENT.slice(1), 'Tariro', 'English', '72 (B)', '$360', issued, SECRET_B64]) expect(t.output.text).not.toContain(secret);
  });

  it('refused requests are logged with their reason, never their content', async () => {
    const { t, events, learner } = setup();
    await events([learner('s:41', 'Tariro', { is_demo: false })]);
    const rec = t.output.records.find((r) => r.msg === 'esms request refused');
    expect(rec).toMatchObject({ esms: 'events', status: 403, reason: 'real_data_not_permitted' });
    expect(t.output.text).not.toContain('Tariro');
  });

  it('the staff command refuses to change ESMS-owned records (except emergency revoke)', async () => {
    const { t, events, guardian, learner } = setup();
    await events([guardian(), learner()]);
    const gid = (t.db.prepare("SELECT id FROM guardians WHERE external_ref = 'g:12'").get() as { id: number }).id;
    const local = addGuardian(t.db, { phone: STRANGER, name: 'Local', by: 'Office' });
    expect(() => linkGuardian(t.db, { guardianId: gid, studentId: findStudentId(t.db, 'ESMS-s:41'), results: true, fees: true, attendance: true, by: 'Office' })).toThrow(/ESMS/);
    expect(() => linkGuardian(t.db, { guardianId: local, studentId: findStudentId(t.db, 'ESMS-s:41'), results: true, fees: true, attendance: true, by: 'Office' })).toThrow(/ESMS/);
  });

  it('old request keys, feedback and unfinished snapshot parts are cleaned up', async () => {
    const { t, family, send } = setup();
    await family();
    await send('POST', '/snapshots', { snapshot_id: 'half', part: 1, parts: 2, as_of_sequence: 1, links: [] });
    const purged = purgeExpiredData(t.db, 90, new Date(Date.now() + 40 * 86_400_000));
    expect(purged.esms).toBeGreaterThanOrEqual(3);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM esms_requests').get()).toEqual({ n: 0 });
  });
});

describe('Stage A.1: emergency hold (audit A1)', () => {
  const gid = (t: ReturnType<typeof setup>['t']) => (t.db.prepare("SELECT id FROM guardians WHERE external_ref = 'g:12'").get() as { id: number }).id;
  const sid = (t: ReturnType<typeof setup>['t']) => (t.db.prepare("SELECT id FROM students WHERE external_ref = 's:41'").get() as { id: number }).id;

  it('a hold on one learner survives the nightly snapshot and a re-sent link from ESMS', async () => {
    const { t, family, send, events, link, parent } = setup();
    await family();
    holdAccess(t.db, { guardianId: gid(t), studentId: sid(t), by: 'Office' });
    expect(await parent('results')).not.toContain('English');
    await send('POST', '/snapshots', {
      snapshot_id: 'snap-h', part: 1, parts: 1, as_of_sequence: 1000,
      links: [{ guardian_ref: 'g:12', learner_ref: 's:41', relationship: 'mother', permissions: { results: true, fees: true, attendance: true } }],
    });
    await events([link({ results: true, fees: true, attendance: true }, 'g:12', 's:41', 2000)]);
    expect(await parent('results')).not.toContain('English');
    expect(unholdAccess(t.db, { guardianId: gid(t), studentId: sid(t), by: 'Office' })).toBe(true);
    expect(await parent("my child's results")).toContain('English: 72 (B)');
  });

  it('a hold on the whole guardian survives guardian updates, blocks codes, and tells ESMS', async () => {
    const { t, family, events, guardian, parent, send } = setup();
    await family();
    expect(revokeGuardian(t.db, { guardianId: gid(t), by: 'Office' })).toBe('held'); // ESMS record → hold
    await events([guardian()]);
    expect(await parent("my child's results")).toContain("isn't registered");
    const code = await send('POST', '/guardians/g:12/codes', { issued_by: 'u:7' });
    expect(code.status).toBe(409);
    expect(code.body.error.message).toContain('on hold');
    unholdAccess(t.db, { guardianId: gid(t), by: 'Office' });
    const fb = await send('GET', '/feedback?after=0');
    const held = fb.body.items.filter((i: { type: string }) => i.type === 'guardian.held').map((i: { data: unknown }) => i.data);
    expect(held).toEqual([
      { guardian_ref: 'g:12', learner_ref: null, held: true, at: expect.any(String) },
      { guardian_ref: 'g:12', learner_ref: null, held: false, at: expect.any(String) },
    ]);
    expect(JSON.stringify(t.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'guardian.%hold'").all())).toContain('guardian.unhold');
  });
});

describe('Stage A.1: data epoch, contract tidy-up, limits (audit A2-A5)', () => {
  it('/status gives a data_epoch that stays the same, and differs for a new database', async () => {
    const a = setup();
    const b = setup();
    const e1 = (await a.send('GET', '/status')).body.data_epoch;
    expect(e1).toMatch(/^[0-9a-f]{32}$/);
    expect((await a.send('GET', '/status')).body.data_epoch).toBe(e1);
    expect((await b.send('GET', '/status')).body.data_epoch).not.toBe(e1);
  });

  it('sync.problem no longer exists as a feedback type', () => {
    const { t } = setup();
    expect(() => t.db.prepare("INSERT INTO esms_feedback (type, data_json, created_at) VALUES ('sync.problem', '{}', 'x')").run()).toThrow(/CHECK/);
  });

  it('+999 numbers are refused (they are never real)', async () => {
    const { events, guardian } = setup();
    const res = await events([guardian('g:12', '+999000000000012')]);
    expect(res.status).toBe(422);
    expect(res.body.error.details[0]).toMatchObject({ field: 'data.phone_e164' });
  });

  it('too many bad signatures from one address get 429, but a correctly signed request still works', async () => {
    const { t, send, events, learner } = setup();
    const bad = Buffer.from('wrong-secret-wrong-secret-wrong-secret!!').toString('base64');
    for (let i = 0; i < 20; i++) expect((await events([learner()], { secret: bad })).status).toBe(401);
    expect((await events([learner()], { secret: bad })).status).toBe(429);
    expect((await send('GET', '/status')).status).toBe(200);
    expect(t.output.records.filter((r) => r.msg === 'esms request refused').length).toBe(20); // no log flood
  });
});

describe('Stage A.1: the four event types that had no tests (audit A6)', () => {
  it('attendance.day and attendance.withdraw', async () => {
    const { family, events, ev, parent } = setup();
    await family();
    const today = new Date();
    const day = (n: number) => new Date(today.getTime() - n * 86_400_000).toISOString().slice(0, 10);
    await events([ev('attendance.day', { learner_ref: 's:41', date: day(2), status: 'absent' }), ev('attendance.day', { learner_ref: 's:41', date: day(1), status: 'present' })]);
    const att = await parent('attendance');
    expect(att).toContain('Absent: 1');
    expect(att).toContain(`Days absent: ${day(2)}`);
    await events([ev('attendance.withdraw', { learner_ref: 's:41', date: day(2) })]);
    const after = await parent('attendance');
    expect(after).toContain('Absent: 0');
    expect(after).not.toContain(day(2));
  });

  it('fees.withdraw', async () => {
    const { family, events, ev, parent } = setup();
    await family();
    await events([ev('fees.summary', { learner_ref: 's:41', period: { ref: 'p:2027-T1', label: 'Term 1 2027', sort_key: '2027-1' }, currency: 'USD', billed_minor: 36000, paid_minor: 0, balance_minor: 36000, as_of: '2027-02-01T09:00:00Z' })]);
    expect(await parent('fees')).toContain('Balance due: $360');
    await events([ev('fees.withdraw', { learner_ref: 's:41', period_ref: 'p:2027-T1' })]);
    const fees = await parent('fees');
    expect(fees).toContain('no fee balance has been published yet');
    expect(fees).not.toContain('$360');
  });

  it('link.remove', async () => {
    const { family, events, ev, parent } = setup();
    await family();
    await events([ev('link.remove', { guardian_ref: 'g:12', learner_ref: 's:41' })]);
    const reply = await parent('results');
    expect(reply).not.toContain('English');
  });
});
