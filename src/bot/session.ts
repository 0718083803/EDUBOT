import { z } from 'zod';
import type { DB } from '../db/index.js';

/**
 * Conversation sessions: where a user is in the conversation, nothing more.
 *
 * ⚠️ A session is NAVIGATION STATE ONLY. It must never be used as proof of identity or to
 * authorize access to student records (Phase 3 must verify guardians separately).
 * It never contains message text.
 */

export const SCREENS = [
  'none', 'welcome', 'menu', 'topics', 'category', 'faq', 'clarify', 'contact', 'students', 'help', 'fallback', 'reserved', 'unsupported',
] as const;
export type Screen = (typeof SCREENS)[number];

const optionSchema = z.object({ id: z.string().max(64), title: z.string().max(24) });

export const sessionStateSchema = z.object({
  v: z.literal(1),
  screen: z.enum(SCREENS),
  categoryId: z.number().int().positive().optional(),
  faqId: z.number().int().positive().optional(),
  page: z.number().int().positive().optional(),
  /** A clarification is waiting: the FAQ IDs offered, in the order they were numbered. IDs only, never text. */
  pending: z.array(z.number().int().positive()).max(5).optional(),
  /** Reply IDs offered on the current screen — the only taps that will be honoured. */
  options: z.array(optionSchema).max(13),
  /** Consecutive "couldn't find an answer" replies. */
  misses: z.number().int().min(0).max(1000),
  greeted: z.boolean(),
  /**
   * Student services (Phase 3): which step the guardian is on and which learner they chose.
   * IDs and step only, never codes or record content. NEVER proof of access: every record
   * request re-checks permission (students/access.ts).
   */
  stu: z
    .object({
      step: z.enum(['code', 'consent', 'child', 'record']),
      want: z.enum(['results', 'fees', 'attendance']).optional(),
      childId: z.number().int().positive().optional(),
      offered: z.array(z.number().int().positive()).max(10).optional(),
    })
    .optional(),
});

export type SessionState = z.infer<typeof sessionStateSchema>;
export type ScreenOption = z.infer<typeof optionSchema>;

export function freshState(): SessionState {
  return { v: 1, screen: 'none', options: [], misses: 0, greeted: false };
}

export interface LoadedSession {
  state: SessionState;
  /** True when there was no valid, unexpired session (new conversation). */
  isNew: boolean;
}

export function loadSession(db: DB, phone: string, now: Date): LoadedSession {
  const row = db.prepare('SELECT state_json, expires_at FROM sessions WHERE phone = ?').get(phone) as
    | { state_json: string; expires_at: string }
    | undefined;
  if (!row || row.expires_at <= now.toISOString()) return { state: freshState(), isNew: true };
  try {
    const parsed = sessionStateSchema.safeParse(JSON.parse(row.state_json));
    if (parsed.success) return { state: parsed.data, isNew: false };
  } catch {
    /* corrupt JSON → fresh session */
  }
  return { state: freshState(), isNew: true };
}

export function saveSession(db: DB, phone: string, state: SessionState, ttlMinutes: number, now: Date): void {
  const valid = sessionStateSchema.parse(state); // never persist an invalid shape
  const nowIso = now.toISOString();
  const expires = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();
  db.prepare(
    `INSERT INTO sessions (phone, state_json, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET state_json = excluded.state_json, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
  ).run(phone, JSON.stringify(valid), expires, nowIso, nowIso);
}

export function clearSession(db: DB, phone: string): void {
  db.prepare('DELETE FROM sessions WHERE phone = ?').run(phone);
}
