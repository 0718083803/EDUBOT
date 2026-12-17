-- EDUBOT migration 001: complete initial schema (used across Phases 1–7).
--
-- Conventions
--   * Timestamps are ISO-8601 UTC TEXT ('YYYY-MM-DDTHH:MM:SS.sssZ').
--   * Mutable records have created_at + updated_at; the application sets updated_at on change
--     (no SQLite-only triggers, to keep a future PostgreSQL migration simple).
--   * Immutable event records (consent_records, webhook_events, message_log, audit_log) have created_at only.
--   * Booleans are INTEGER 0/1 with CHECK constraints.
--   * Foreign keys use ON DELETE RESTRICT: records are deactivated/revoked, not hard-deleted.
--   * Money is stored as integer cents.
--   * Phone numbers are E.164 ('+' followed by 8–15 digits).

-- ───────────────────────────── Administration ─────────────────────────────

CREATE TABLE admin_roles (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL UNIQUE,
  description      TEXT,
  permissions_json TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(permissions_json)),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE admin_users (
  id            INTEGER PRIMARY KEY,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (email LIKE '%_@_%'),
  display_name  TEXT    NOT NULL,
  password_hash TEXT    NOT NULL,
  role_id       INTEGER NOT NULL REFERENCES admin_roles(id) ON DELETE RESTRICT,
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_login_at TEXT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_admin_users_role ON admin_users(role_id);

-- ───────────────────────────── Students & guardians ─────────────────────────────

CREATE TABLE students (
  id           INTEGER PRIMARY KEY,
  admission_no TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  full_name    TEXT    NOT NULL,
  class_name   TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'graduated', 'transferred', 'inactive')),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_students_class ON students(class_name, status);

CREATE TABLE guardians (
  id         INTEGER PRIMARY KEY,
  phone      TEXT    NOT NULL UNIQUE
               CHECK (phone GLOB '+[1-9]*' AND length(phone) BETWEEN 9 AND 16 AND substr(phone, 2) NOT GLOB '*[^0-9]*'),
  full_name  TEXT    NOT NULL,
  -- pending: registered by school, not yet verified on WhatsApp; verified: completed code check;
  -- suspended: temporarily blocked; revoked: access removed.
  status     TEXT    NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'verified', 'suspended', 'revoked')),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Which students a guardian may see, and which record types. One row per guardian/student pair.
CREATE TABLE guardian_permissions (
  id                  INTEGER PRIMARY KEY,
  guardian_id         INTEGER NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  student_id          INTEGER NOT NULL REFERENCES students(id)  ON DELETE RESTRICT,
  relationship        TEXT    NOT NULL DEFAULT 'guardian'
                        CHECK (relationship IN ('mother', 'father', 'guardian', 'sponsor', 'other')),
  can_view_results    INTEGER NOT NULL DEFAULT 0 CHECK (can_view_results    IN (0, 1)),
  can_view_fees       INTEGER NOT NULL DEFAULT 0 CHECK (can_view_fees       IN (0, 1)),
  can_view_attendance INTEGER NOT NULL DEFAULT 0 CHECK (can_view_attendance IN (0, 1)),
  active              INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  granted_by_admin_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  last_verified_at    TEXT,
  revoked_at          TEXT,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (guardian_id, student_id),
  CHECK (revoked_at IS NULL OR active = 0)
);
CREATE INDEX idx_guardian_permissions_student ON guardian_permissions(student_id);

-- One-time verification codes issued by the school out-of-band. Only a hash is stored.
CREATE TABLE guardian_verifications (
  id                 INTEGER PRIMARY KEY,
  guardian_id        INTEGER NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  code_hash          TEXT    NOT NULL,
  expires_at         TEXT    NOT NULL,
  attempts           INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts       INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  issued_by_admin_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  verified_at        TEXT,
  revoked_at         TEXT,
  created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (verified_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX idx_guardian_verifications_guardian ON guardian_verifications(guardian_id, created_at);

-- Append-only consent history. Current consent = latest row per (guardian, consent_type).
CREATE TABLE consent_records (
  id                   INTEGER PRIMARY KEY,
  guardian_id          INTEGER NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  consent_type         TEXT    NOT NULL CHECK (consent_type IN ('announcements', 'student_services')),
  status               TEXT    NOT NULL CHECK (status IN ('granted', 'withdrawn')),
  source               TEXT    NOT NULL CHECK (source IN ('whatsapp', 'admin', 'paper_form', 'import')),
  recorded_by_admin_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  note                 TEXT,
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_consent_records_lookup ON consent_records(guardian_id, consent_type, created_at);

-- ───────────────────────────── Student records ─────────────────────────────
-- The bot only ever shows rows with published = 1 (confirmed by the school).

CREATE TABLE results (
  id           INTEGER PRIMARY KEY,
  student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  term         TEXT    NOT NULL,              -- e.g. '2026-T3'
  subject      TEXT    NOT NULL,
  score        REAL    CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  grade        TEXT,
  comment      TEXT,
  published    INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  published_at TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_id, term, subject),
  CHECK (score IS NOT NULL OR grade IS NOT NULL)
);

CREATE TABLE fees (
  id                  INTEGER PRIMARY KEY,
  student_id          INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  term                TEXT    NOT NULL,
  currency            TEXT    NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  amount_billed_cents INTEGER NOT NULL CHECK (amount_billed_cents >= 0),
  amount_paid_cents   INTEGER NOT NULL DEFAULT 0 CHECK (amount_paid_cents >= 0),
  published           INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  published_at        TEXT,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_id, term, currency)
);

CREATE TABLE attendance (
  id           INTEGER PRIMARY KEY,
  student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  date         TEXT    NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status       TEXT    NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  published    INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  published_at TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_id, date)
);

-- ───────────────────────────── School information ─────────────────────────────

CREATE TABLE faqs (
  id         INTEGER PRIMARY KEY,
  category   TEXT    NOT NULL,
  question   TEXT    NOT NULL,
  answer     TEXT    NOT NULL,
  keywords   TEXT    NOT NULL DEFAULT '',   -- comma-separated, lower-case
  sort_order INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (category, question)
);
CREATE INDEX idx_faqs_category ON faqs(active, category, sort_order);

-- ───────────────────────────── Conversations ─────────────────────────────

CREATE TABLE sessions (
  phone      TEXT PRIMARY KEY,
  state_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state_json)),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- Metadata only: never message bodies. phone_hash is an HMAC of the phone number.
CREATE TABLE message_log (
  id         INTEGER PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  direction  TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  kind       TEXT NOT NULL CHECK (kind IN ('text', 'interactive', 'template', 'status', 'other')),
  provider   TEXT NOT NULL CHECK (provider IN ('simulator', 'meta')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_message_log_created ON message_log(created_at);
CREATE INDEX idx_message_log_phone ON message_log(phone_hash, created_at);

-- ───────────────────────────── Announcements ─────────────────────────────

CREATE TABLE message_templates (
  id              INTEGER PRIMARY KEY,
  name            TEXT    NOT NULL CHECK (name GLOB '[a-z0-9_]*' AND length(name) BETWEEN 1 AND 512),
  language        TEXT    NOT NULL DEFAULT 'en',
  category        TEXT    NOT NULL CHECK (category IN ('utility', 'marketing', 'authentication')),
  body_preview    TEXT    NOT NULL,
  param_count     INTEGER NOT NULL DEFAULT 0 CHECK (param_count >= 0),
  approval_status TEXT    NOT NULL DEFAULT 'draft'
                    CHECK (approval_status IN ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (name, language)
);

CREATE TABLE broadcasts (
  id                   INTEGER PRIMARY KEY,
  title                TEXT    NOT NULL,
  message_type         TEXT    NOT NULL CHECK (message_type IN ('text', 'template')),
  body                 TEXT,
  template_id          INTEGER REFERENCES message_templates(id) ON DELETE RESTRICT,
  template_params_json TEXT    CHECK (template_params_json IS NULL OR json_valid(template_params_json)),
  audience_filter_json TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(audience_filter_json)),
  status               TEXT    NOT NULL DEFAULT 'draft'
                         CHECK (status IN ('draft', 'confirmed', 'sending', 'completed', 'cancelled', 'failed')),
  recipient_count      INTEGER NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  created_by_admin_id  INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  confirmed_by_admin_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  confirmed_at         TEXT,
  completed_at         TEXT,
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((message_type = 'text' AND body IS NOT NULL AND template_id IS NULL)
      OR (message_type = 'template' AND template_id IS NOT NULL))
);
CREATE INDEX idx_broadcasts_status ON broadcasts(status, created_at);

CREATE TABLE broadcast_recipients (
  id              INTEGER PRIMARY KEY,
  broadcast_id    INTEGER NOT NULL REFERENCES broadcasts(id) ON DELETE RESTRICT,
  guardian_id     INTEGER REFERENCES guardians(id) ON DELETE RESTRICT,
  phone           TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  wa_message_id   TEXT    UNIQUE,
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT,
  error_code      TEXT,
  error_message   TEXT,
  sent_at         TEXT,
  delivered_at    TEXT,
  read_at         TEXT,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (broadcast_id, phone)
);
CREATE INDEX idx_broadcast_recipients_queue ON broadcast_recipients(status, next_attempt_at);
CREATE INDEX idx_broadcast_recipients_guardian ON broadcast_recipients(guardian_id);

-- ───────────────────────────── Webhooks, audit, settings ─────────────────────────────

-- Duplicate-delivery protection: a webhook event id is processed at most once.
CREATE TABLE webhook_events (
  id         INTEGER PRIMARY KEY,
  provider   TEXT NOT NULL CHECK (provider IN ('simulator', 'meta')),
  event_id   TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('message', 'status', 'other')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, event_id)
);
CREATE INDEX idx_webhook_events_created ON webhook_events(created_at);

CREATE TABLE audit_log (
  id            INTEGER PRIMARY KEY,
  admin_user_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  action        TEXT    NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  details_json  TEXT    CHECK (details_json IS NULL OR json_valid(details_json)),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_audit_log_created ON audit_log(created_at);
CREATE INDEX idx_audit_log_admin ON audit_log(admin_user_id, created_at);

CREATE TABLE system_settings (
  key                 TEXT PRIMARY KEY,
  value               TEXT NOT NULL,
  description         TEXT,
  updated_by_admin_id INTEGER REFERENCES admin_users(id) ON DELETE RESTRICT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ───────────────────────────── Defaults ─────────────────────────────

INSERT INTO admin_roles (name, description, permissions_json) VALUES
  ('super_admin',  'Full access, manages staff accounts',          '["*"]'),
  ('office_staff', 'Manages FAQs, guardians, students, broadcasts', '["faqs:write","guardians:write","students:write","broadcasts:write","records:read"]'),
  ('viewer',       'Read-only access to dashboards',                '["dashboard:read"]');

INSERT INTO system_settings (key, value, description) VALUES
  ('broadcast_rate_per_second', '10',  'Maximum outbound broadcast messages per second (match the Meta messaging tier)'),
  ('broadcast_max_attempts',    '5',   'Maximum delivery attempts per broadcast recipient'),
  ('session_timeout_minutes',   '30',  'Conversation inactivity timeout'),
  ('verification_code_ttl_minutes', '1440', 'How long a guardian verification code stays valid'),
  ('office_phone',              '',    'School office phone number shown to parents'),
  ('office_hours',              'Mon–Fri 07:30–16:30', 'School office hours shown to parents');
