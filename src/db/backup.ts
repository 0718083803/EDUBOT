import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DB } from './index.js';

/**
 * Online SQLite backup (safe while the bot is running — uses SQLite's backup API, not a file copy).
 * Keeps the newest `keep` backups and deletes older ones.
 *
 *   node dist/db/backup.js [backupDir] [keep]      (default: <db folder>/backups, 14)
 */
export async function backupDatabase(db: DB, dir: string, keep = 14, now = new Date()): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `edubot-${stamp}.db`);
  await db.backup(file);
  const old = readdirSync(dir)
    .filter((f) => /^edubot-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(join(dir, f));
  return file;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ quiet: true });
  const { loadConfig } = await import('../config.js');
  const { openDatabase } = await import('./index.js');
  const { dirname } = await import('node:path');
  const cfg = loadConfig();
  const dir = resolve(process.argv[2] ?? join(dirname(resolve(cfg.DATABASE_PATH)), 'backups'));
  const keep = Number(process.argv[3] ?? 14);
  const db = openDatabase(cfg.DATABASE_PATH);
  try {
    console.log(`Backup written: ${await backupDatabase(db, dir, keep)}`);
  } finally {
    db.close();
  }
}
