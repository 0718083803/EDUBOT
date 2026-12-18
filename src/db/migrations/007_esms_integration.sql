-- Stage A of the ESMS integration (docs/esms-contract.md). ESMS is the source of truth; rows it
-- owns are marked source = 'esms' and carry its reference (e.g. 'g:12', 's:41'). No names of
-- guardians are stored for ESMS rows, and learners only by first name.

ALTER TABLE guardians ADD COLUMN external_ref TEXT;
ALTER TABLE guardians ADD COLUMN source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'esms'));
ALTER TABLE guardians ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1));
ALTER TABLE guardians ADD COLUMN contact_consent TEXT NOT NULL DEFAULT 'none'
  CHECK (contact_consent IN ('granted', 'withdrawn', 'none'));
CREATE UNIQUE INDEX idx_guardians_external_ref ON guardians(external_ref) WHERE external_ref IS NOT NULL;

ALTER TABLE students ADD COLUMN external_ref TEXT;
ALTER TABLE students ADD COLUMN source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'esms'));
ALTER TABLE students ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1));
ALTER TABLE students ADD COLUMN campus_ref TEXT;
CREATE UNIQUE INDEX idx_students_external_ref ON students(external_ref) WHERE external_ref IS NOT NULL;

ALTER TABLE guardian_permissions ADD COLUMN source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'esms'));

-- Term / period labels and references from ESMS ("Term 3 2026", 't:3'); term holds the sort key.
ALTER TABLE results ADD COLUMN term_label TEXT;
ALTER TABLE results ADD COLUMN term_ref TEXT;
ALTER TABLE fees ADD COLUMN term_label TEXT;
ALTER TABLE fees ADD COLUMN term_ref TEXT;
-- ESMS works out the balance (credits etc.); when present it is shown instead of billed - paid.
ALTER TABLE fees ADD COLUMN balance_cents INTEGER;

-- Accepted requests, so a retry with the same Idempotency-Key gets the same answer (kept 8 days).
CREATE TABLE esms_requests (
  idempotency_key TEXT PRIMARY KEY,
  endpoint        TEXT NOT NULL,
  body_sha256     TEXT NOT NULL,
  response_json   TEXT,            -- NULL for code requests: a code is never stored
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_esms_requests_created ON esms_requests(created_at);

-- Highest ESMS sequence applied per subject ('link:g:12|s:41'), so late retries can't undo newer changes.
CREATE TABLE esms_sync_state (
  subject       TEXT PRIMARY KEY,
  last_sequence INTEGER NOT NULL,
  updated_at    TEXT NOT NULL
);

-- Nightly snapshot parts, held until all parts arrive (at most 1 hour).
CREATE TABLE esms_snapshot_parts (
  snapshot_id    TEXT NOT NULL,
  part           INTEGER NOT NULL,
  parts          INTEGER NOT NULL,
  as_of_sequence INTEGER NOT NULL,
  links_json     TEXT NOT NULL,
  received_at    TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, part)
);

CREATE TABLE esms_snapshots (
  snapshot_id  TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  unchanged    INTEGER NOT NULL,
  corrected    INTEGER NOT NULL,
  switched_off INTEGER NOT NULL,
  unknown      INTEGER NOT NULL
);

-- Things ESMS must learn from EDUBOT (consent changes, verification, sync problems). Refs only. Kept 30 days.
CREATE TABLE esms_feedback (
  cursor     INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL CHECK (type IN ('consent.changed', 'guardian.verified', 'sync.problem')),
  data_json  TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_esms_feedback_created ON esms_feedback(created_at);
