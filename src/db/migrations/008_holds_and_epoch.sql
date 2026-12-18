-- Stage A.1 (docs/stage-a-audit.md A1, A2, A3).

-- A1: an emergency hold placed by school staff in EDUBOT. Synchronisation from ESMS can't lift it;
-- only staff can (npm run guardians -- unhold). student_id NULL = the whole guardian.
CREATE TABLE access_holds (
  id          INTEGER PRIMARY KEY,
  guardian_id INTEGER NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  student_id  INTEGER REFERENCES students(id) ON DELETE RESTRICT,
  held_by     TEXT NOT NULL,
  held_at     TEXT NOT NULL,
  released_by TEXT,
  released_at TEXT,
  CHECK ((released_at IS NULL) = (released_by IS NULL))
);
CREATE INDEX idx_access_holds_active ON access_holds(guardian_id, student_id) WHERE released_at IS NULL;

-- A2: identity of this database. A new database (e.g. after a free-plan restart) gets a new epoch,
-- so ESMS can tell EDUBOT lost its data and re-send everything.
CREATE TABLE esms_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO esms_meta (key, value) VALUES ('data_epoch', lower(hex(randomblob(16))));

-- A3: 'sync.problem' removed from the contract; 'guardian.held' added. Rebuild to change the CHECK.
CREATE TABLE esms_feedback_new (
  cursor     INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL CHECK (type IN ('consent.changed', 'guardian.verified', 'guardian.held')),
  data_json  TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at TEXT NOT NULL
);
INSERT INTO esms_feedback_new (cursor, type, data_json, created_at)
  SELECT cursor, type, data_json, created_at FROM esms_feedback WHERE type <> 'sync.problem';
DROP TABLE esms_feedback;
ALTER TABLE esms_feedback_new RENAME TO esms_feedback;
CREATE INDEX idx_esms_feedback_created ON esms_feedback(created_at);
