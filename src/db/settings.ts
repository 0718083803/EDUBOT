import type { DB } from './index.js';

/** Typed access to the system_settings key/value table. */

export function getSetting(db: DB, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function getSettings(db: DB, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (keys.length === 0) return out;
  const rows = db
    .prepare(`SELECT key, value FROM system_settings WHERE key IN (${keys.map(() => '?').join(',')})`)
    .all(...keys) as Array<{ key: string; value: string }>;
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/** Inserts or updates a setting. Returns true if the stored value changed. */
export function setSetting(db: DB, key: string, value: string, now: Date = new Date()): boolean {
  if (getSetting(db, key) === value) return false;
  db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now.toISOString());
  return true;
}

/** Reads an integer setting, falling back when missing or invalid. */
export function getIntSetting(db: DB, key: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const raw = getSetting(db, key);
  const n = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}
