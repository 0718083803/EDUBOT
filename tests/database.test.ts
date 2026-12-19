import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, pingDatabase, type DB } from '../src/db/index.js';
import { MIGRATIONS_DIR, runMigrations } from '../src/db/migrate.js';
import { purgeExpiredData } from '../src/db/retention.js';

const EXPECTED_TABLES = [
  'access_holds', 'admin_roles', 'admin_users', 'attendance', 'audit_log', 'broadcast_recipients', 'broadcasts',
  'consent_records', 'esms_feedback', 'esms_meta', 'esms_requests', 'esms_snapshot_parts', 'esms_snapshots', 'esms_sync_state', 'faq_categories', 'faqs', 'fees', 'guardian_permissions', 'guardian_verifications', 'guardians',
  'message_log', 'message_templates', 'receipts', 'record_access_log', 'report_summaries', 'results', 'schema_migrations', 'sessions', 'sqlite_sequence', 'students',
  'system_settings', 'teaching_suggestions', 'unanswered_questions', 'webhook_events',
];

function columns(db: DB, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
}

describe('database connection', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'edubot-db-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses WAL journal mode and enforces foreign keys on file databases', () => {
    const db = openDatabase(join(dir, 'nested', 'test.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(pingDatabase(db)).toBe(true);
    db.close();
    expect(pingDatabase(db)).toBe(false);
  });
});

describe('migrations', () => {
  let db: DB;
  beforeEach(() => {
    db = openDatabase(':memory:');
  });
  afterEach(() => db.close());

  it('applies all migrations on a fresh database and creates every table', () => {
    const result = runMigrations(db);
    expect(result.applied).toEqual(['001_initial.sql', '002_faq_structure.sql', '003_linked_provider.sql', '004_unanswered_questions.sql', '005_teaching_suggestions.sql', '006_student_services.sql', '007_esms_integration.sql', '008_holds_and_epoch.sql', '009_documents.sql', '010_longer_teacher_comments.sql']);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
      .map((t) => t.name);
    expect(tables).toEqual(EXPECTED_TABLES);
  });

  it('is idempotent: a second run applies nothing', () => {
    runMigrations(db);
    const second = runMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(['001_initial.sql', '002_faq_structure.sql', '003_linked_provider.sql', '004_unanswered_questions.sql', '005_teaching_suggestions.sql', '006_student_services.sql', '007_esms_integration.sql', '008_holds_and_epoch.sql', '009_documents.sql', '010_longer_teacher_comments.sql']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({ n: 10 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM admin_roles').get()).toEqual({ n: 3 });
  });

  it('rolls back a failing migration completely', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edubot-mig-'));
    try {
      writeFileSync(join(dir, '001_ok.sql'), 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
      writeFileSync(join(dir, '002_bad.sql'), 'CREATE TABLE b (id INTEGER PRIMARY KEY); INSERT INTO nope VALUES (1);');
      expect(() => runMigrations(db, dir)).toThrow();
      const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
      expect(names).toContain('a');
      expect(names).not.toContain('b');
      expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: '001' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships migration files from the expected directory', () => {
    expect(MIGRATIONS_DIR.replace(/\\/g, '/')).toMatch(/db\/migrations$/);
  });
});

describe('schema constraints', () => {
  let db: DB;
  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db);
    db.prepare("INSERT INTO students (id, admission_no, full_name, class_name) VALUES (1, 'EV-0001', 'Test Student', 'Form 1A')").run();
    db.prepare("INSERT INTO guardians (id, phone, full_name) VALUES (1, '+263770000001', 'Test Guardian')").run();
  });
  afterEach(() => db.close());

  it('enforces unique admission numbers (case-insensitive) and guardian phones', () => {
    expect(() => db.prepare("INSERT INTO students (admission_no, full_name, class_name) VALUES ('ev-0001', 'X', 'Y')").run()).toThrow(/UNIQUE/);
    expect(() => db.prepare("INSERT INTO guardians (phone, full_name) VALUES ('+263770000001', 'X')").run()).toThrow(/UNIQUE/);
  });

  it.each(['0770000001', '+0770000001', '+26377abc0001', '+1234'])('rejects non-E.164 phone %s', (phone) => {
    expect(() => db.prepare('INSERT INTO guardians (phone, full_name) VALUES (?, ?)').run(phone, 'X')).toThrow(/CHECK/);
  });

  it('enforces foreign keys and RESTRICT deletes', () => {
    expect(() => db.prepare('INSERT INTO guardian_permissions (guardian_id, student_id) VALUES (1, 999)').run()).toThrow(/FOREIGN KEY/);
    db.prepare('INSERT INTO guardian_permissions (guardian_id, student_id) VALUES (1, 1)').run();
    expect(() => db.prepare('DELETE FROM students WHERE id = 1').run()).toThrow(/FOREIGN KEY/);
  });

  it('enforces unique relationship combinations', () => {
    db.prepare('INSERT INTO guardian_permissions (guardian_id, student_id) VALUES (1, 1)').run();
    expect(() => db.prepare('INSERT INTO guardian_permissions (guardian_id, student_id) VALUES (1, 1)').run()).toThrow(/UNIQUE/);

    db.prepare("INSERT INTO results (student_id, term, subject, score) VALUES (1, '2026-T3', 'Maths', 70)").run();
    expect(() => db.prepare("INSERT INTO results (student_id, term, subject, score) VALUES (1, '2026-T3', 'Maths', 80)").run()).toThrow(/UNIQUE/);

    db.prepare("INSERT INTO attendance (student_id, date, status) VALUES (1, '2026-12-01', 'present')").run();
    expect(() => db.prepare("INSERT INTO attendance (student_id, date, status) VALUES (1, '2026-12-01', 'absent')").run()).toThrow(/UNIQUE/);
  });

  it('enforces CHECK constraints on enums, booleans and amounts', () => {
    expect(() => db.prepare("INSERT INTO attendance (student_id, date, status) VALUES (1, '2026-12-02', 'sick')").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO attendance (student_id, date, status) VALUES (1, '02/12/2026', 'present')").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO fees (student_id, term, amount_billed_cents) VALUES (1, 'T1', -5)").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO results (student_id, term, subject, score) VALUES (1, 'T1', 'Art', 120)").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO results (student_id, term, subject) VALUES (1, 'T1', 'Art')").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO guardian_permissions (guardian_id, student_id, can_view_fees) VALUES (1, 1, 2)").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO broadcasts (title, message_type) VALUES ('x', 'text')").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO consent_records (guardian_id, consent_type, status, source) VALUES (1, 'announcements', 'maybe', 'whatsapp')").run()).toThrow(/CHECK/);
  });

  it('gives immutable event tables created_at only', () => {
    for (const table of ['consent_records', 'webhook_events', 'message_log', 'audit_log']) {
      const cols = columns(db, table);
      expect(cols).toContain('created_at');
      expect(cols).not.toContain('updated_at');
    }
    for (const table of ['students', 'guardians', 'guardian_permissions', 'faqs', 'broadcasts', 'broadcast_recipients']) {
      expect(columns(db, table)).toEqual(expect.arrayContaining(['created_at', 'updated_at']));
    }
  });

  it('never stores message bodies or raw phone numbers in message_log', () => {
    const cols = columns(db, 'message_log');
    expect(cols).not.toContain('body');
    expect(cols).not.toContain('phone');
    expect(cols).toContain('phone_hash');
  });
});

describe('retention purge', () => {
  it('deletes only data past its retention period', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const now = new Date('2026-12-17T12:00:00.000Z');
    const insertLog = db.prepare("INSERT INTO message_log (phone_hash, direction, kind, provider, created_at) VALUES ('h', 'inbound', 'text', 'simulator', ?)");
    insertLog.run('2026-01-01T00:00:00.000Z'); // old
    insertLog.run('2026-12-16T00:00:00.000Z'); // recent
    const insertSession = db.prepare("INSERT INTO sessions (phone, expires_at) VALUES (?, ?)");
    insertSession.run('+263770000001', '2026-12-17T11:00:00.000Z'); // expired
    insertSession.run('+263770000002', '2026-12-17T13:00:00.000Z'); // active

    const result = purgeExpiredData(db, 90, now);
    expect(result).toEqual({ messageLog: 1, sessions: 1, webhookEvents: 0, unanswered: 0, suggestions: 0, accessLog: 0, codes: 0, esms: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM message_log').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT phone FROM sessions').all()).toEqual([{ phone: '+263770000002' }]);
    db.close();
  });
});
