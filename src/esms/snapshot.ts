import type { z } from 'zod';
import type { DB } from '../db/index.js';
import { lastSequence, linkSubject } from './apply.js';
import { EsmsError } from './errors.js';
import type { linkSchema, snapshotSchema } from './schemas.js';

/**
 * Nightly full sync (contract §7). Parts are held up to 1 hour; when the last one arrives the
 * complete list is compared with every ESMS-owned link EDUBOT holds:
 *  - active links missing from the list are switched off,
 *  - permissions that differ are corrected,
 *  - unless an event NEWER than as_of_sequence already changed that link.
 * Links EDUBOT doesn't hold are reported back as unknown (never created from a snapshot).
 */
export const SNAPSHOT_PART_TTL_MS = 3_600_000;
type Link = z.infer<typeof linkSchema>;
type Part = z.infer<typeof snapshotSchema>;

export interface SnapshotResponse {
  snapshot_id: string;
  received_parts: number;
  complete: boolean;
  counts?: { unchanged: number; corrected: number; switched_off: number };
  unknown?: Array<{ guardian_ref: string; learner_ref: string }>;
}

export function receiveSnapshotPart(db: DB, part: Part, now: Date): SnapshotResponse {
  const nowIso = now.toISOString();
  db.prepare('DELETE FROM esms_snapshot_parts WHERE received_at < ?').run(new Date(now.getTime() - SNAPSHOT_PART_TTL_MS).toISOString());
  if (db.prepare('SELECT 1 FROM esms_snapshots WHERE snapshot_id = ?').get(part.snapshot_id)) {
    throw invalid('snapshot_id', 'snapshot_already_applied');
  }
  const other = db.prepare('SELECT parts, as_of_sequence FROM esms_snapshot_parts WHERE snapshot_id = ? LIMIT 1').get(part.snapshot_id) as
    | { parts: number; as_of_sequence: number }
    | undefined;
  if (other && (other.parts !== part.parts || other.as_of_sequence !== part.as_of_sequence)) throw invalid('parts', 'parts_do_not_match');
  db.prepare(
    `INSERT INTO esms_snapshot_parts (snapshot_id, part, parts, as_of_sequence, links_json, received_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (snapshot_id, part) DO UPDATE SET links_json = excluded.links_json, received_at = excluded.received_at`,
  ).run(part.snapshot_id, part.part, part.parts, part.as_of_sequence, JSON.stringify(part.links), nowIso);

  const stored = db.prepare('SELECT links_json FROM esms_snapshot_parts WHERE snapshot_id = ? ORDER BY part').all(part.snapshot_id) as Array<{ links_json: string }>;
  if (stored.length < part.parts) return { snapshot_id: part.snapshot_id, received_parts: stored.length, complete: false };

  const links = stored.flatMap((r) => JSON.parse(r.links_json) as Link[]);
  const result = applySnapshot(db, links, part.as_of_sequence, nowIso);
  db.prepare('DELETE FROM esms_snapshot_parts WHERE snapshot_id = ?').run(part.snapshot_id);
  db.prepare('INSERT INTO esms_snapshots (snapshot_id, completed_at, unchanged, corrected, switched_off, unknown) VALUES (?, ?, ?, ?, ?, ?)').run(
    part.snapshot_id,
    nowIso,
    result.counts.unchanged,
    result.counts.corrected,
    result.counts.switched_off,
    result.unknown.length,
  );
  return { snapshot_id: part.snapshot_id, received_parts: stored.length, complete: true, ...result };
}

function applySnapshot(db: DB, links: Link[], asOf: number, nowIso: string) {
  const wanted = new Map<string, Link>();
  for (const l of links) {
    const key = linkSubject(l.guardian_ref, l.learner_ref);
    if (wanted.has(key)) throw invalid('links', 'duplicate_link');
    wanted.set(key, l);
  }
  const held = db
    .prepare(
      `SELECT p.id, g.external_ref AS gref, s.external_ref AS sref, p.relationship,
              p.can_view_results AS results, p.can_view_fees AS fees, p.can_view_attendance AS attendance
         FROM guardian_permissions p JOIN guardians g ON g.id = p.guardian_id JOIN students s ON s.id = p.student_id
        WHERE p.source = 'esms' AND p.active = 1`,
    )
    .all() as Array<{ id: number; gref: string; sref: string; relationship: string; results: number; fees: number; attendance: number }>;

  const counts = { unchanged: 0, corrected: 0, switched_off: 0 };
  const seen = new Set<string>();
  for (const h of held) {
    const key = linkSubject(h.gref, h.sref);
    seen.add(key);
    const newer = lastSequence(db, key) > asOf; // an event after the snapshot was taken wins
    const w = wanted.get(key);
    if (!w) {
      if (newer) counts.unchanged++;
      else {
        db.prepare('UPDATE guardian_permissions SET active = 0, revoked_at = ?, updated_at = ? WHERE id = ?').run(nowIso, nowIso, h.id);
        counts.switched_off++;
      }
      continue;
    }
    const same =
      w.relationship === h.relationship && +w.permissions.results === h.results && +w.permissions.fees === h.fees && +w.permissions.attendance === h.attendance;
    if (same || newer) {
      counts.unchanged++;
      continue;
    }
    db.prepare(
      'UPDATE guardian_permissions SET relationship = ?, can_view_results = ?, can_view_fees = ?, can_view_attendance = ?, updated_at = ? WHERE id = ?',
    ).run(w.relationship, +w.permissions.results, +w.permissions.fees, +w.permissions.attendance, nowIso, h.id);
    counts.corrected++;
  }
  const unknown = [...wanted.entries()]
    .filter(([key]) => !seen.has(key) && lastSequence(db, key) <= asOf)
    .map(([, l]) => ({ guardian_ref: l.guardian_ref, learner_ref: l.learner_ref }));
  return { counts, unknown };
}

const invalid = (field: string, problem: string) =>
  new EsmsError(422, 'invalid_snapshot', 'The snapshot is invalid; nothing was applied.', [{ field, problem }]);
