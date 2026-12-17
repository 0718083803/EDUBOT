import { beforeEach, describe, expect, it } from 'vitest';
import { loadBotContext } from '../src/bot/content.js';
import { clearSession, freshState, loadSession, saveSession } from '../src/bot/session.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { setSetting } from '../src/db/settings.js';
import { TEST_PHONE } from './helpers.js';

let db: DB;
const t0 = new Date('2026-12-17T10:00:00.000Z');
const plus = (min: number) => new Date(t0.getTime() + min * 60_000);

beforeEach(() => {
  db = openDatabase(':memory:');
  runMigrations(db);
});

describe('sessions', () => {
  it('a missing session is new', () => {
    expect(loadSession(db, TEST_PHONE, t0)).toEqual({ state: freshState(), isNew: true });
  });

  it('round-trips within the timeout and expires after it', () => {
    const state = { ...freshState(), screen: 'faq' as const, faqId: 3, categoryId: 1, greeted: true, options: [{ id: 'menu', title: 'Main menu' }] };
    saveSession(db, TEST_PHONE, state, 30, t0);
    expect(loadSession(db, TEST_PHONE, plus(29))).toEqual({ state, isNew: false });
    expect(loadSession(db, TEST_PHONE, plus(30)).isNew).toBe(true);
  });

  it('corrupt or wrongly-shaped state starts fresh', () => {
    db.prepare("INSERT INTO sessions (phone, state_json, expires_at) VALUES (?, ?, ?)").run(TEST_PHONE, '{"v":2,"screen":"hack"}', plus(10).toISOString());
    expect(loadSession(db, TEST_PHONE, t0).isNew).toBe(true);
    db.prepare('UPDATE sessions SET state_json = ? WHERE phone = ?').run('{"v":1,"screen":"menu","options":"x","misses":0,"greeted":true}', TEST_PHONE);
    expect(loadSession(db, TEST_PHONE, t0).isNew).toBe(true);
  });

  it('refuses to persist an invalid state', () => {
    expect(() => saveSession(db, TEST_PHONE, { ...freshState(), screen: 'nope' as never }, 30, t0)).toThrow();
  });

  it('timeout comes from the session_timeout_minutes setting', () => {
    expect(loadBotContext(db, { schoolName: 'E', retentionDays: 90 }).sessionMinutes).toBe(30);
    setSetting(db, 'session_timeout_minutes', '12');
    expect(loadBotContext(db, { schoolName: 'E', retentionDays: 90 }).sessionMinutes).toBe(12);
    setSetting(db, 'session_timeout_minutes', 'garbage');
    expect(loadBotContext(db, { schoolName: 'E', retentionDays: 90 }).sessionMinutes).toBe(30);
  });

  it('clearSession removes it', () => {
    saveSession(db, TEST_PHONE, freshState(), 30, t0);
    clearSession(db, TEST_PHONE);
    expect(loadSession(db, TEST_PHONE, t0).isNew).toBe(true);
  });
});
