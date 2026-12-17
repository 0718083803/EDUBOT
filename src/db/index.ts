import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

/**
 * Opens the SQLite database with the settings EDUBOT relies on:
 *  - WAL journal (concurrent reads while writing) — not applicable to :memory:
 *  - foreign_keys ON (SQLite defaults to OFF!)
 *  - busy_timeout so brief lock contention waits instead of failing
 *
 * Keep SQL in this project portable (no SQLite-only tricks in app queries) so a later
 * PostgreSQL migration stays straightforward.
 */
export function openDatabase(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** Runs fn inside a transaction; rolls back if it throws. */
export function withTransaction<T>(db: DB, fn: () => T): T {
  return db.transaction(fn)();
}

/** Cheap connectivity check used by /health. */
export function pingDatabase(db: DB): boolean {
  try {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}
