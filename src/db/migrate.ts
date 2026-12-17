import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DB } from './index.js';

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

const FILE_PATTERN = /^(\d{3})_[a-z0-9_]+\.sql$/;

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Applies versioned migrations (NNN_name.sql) in order.
 * - Each file runs in its own transaction together with its schema_migrations row,
 *   so a failing migration leaves no partial schema behind.
 * - Already-applied versions are skipped, making the command idempotent.
 */
export function runMigrations(db: DB, dir: string = MIGRATIONS_DIR): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);

  const files = readdirSync(dir).filter((f) => FILE_PATTERN.test(f)).sort();
  const versions = files.map((f) => f.slice(0, 3));
  if (new Set(versions).size !== versions.length) {
    throw new Error('Duplicate migration version numbers found');
  }

  const isApplied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?');
  const record = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of files) {
    const version = file.slice(0, 3);
    if (isApplied.get(version)) {
      result.skipped.push(file);
      continue;
    }
    const sql = readFileSync(join(dir, file), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      record.run(version, file);
    })();
    result.applied.push(file);
  }
  return result;
}

// CLI entry: `npm run migrate`
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('./index.js');
  const cfg = loadConfig();
  const db = openDatabase(cfg.DATABASE_PATH);
  try {
    const { applied, skipped } = runMigrations(db);
    console.log(`Migrations applied: ${applied.length ? applied.join(', ') : 'none'}`);
    console.log(`Already up to date: ${skipped.length ? skipped.join(', ') : 'none'}`);
  } finally {
    db.close();
  }
}
