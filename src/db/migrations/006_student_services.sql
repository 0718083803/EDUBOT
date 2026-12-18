-- Phase 3: student services. Every record look-up and verification attempt is recorded with
-- IDs and an outcome only — never record content, names, numbers or codes.
CREATE TABLE record_access_log (
  id          INTEGER PRIMARY KEY,
  guardian_id INTEGER REFERENCES guardians(id) ON DELETE SET NULL,
  student_id  INTEGER REFERENCES students(id)  ON DELETE SET NULL,
  record_type TEXT NOT NULL CHECK (record_type IN ('results', 'fees', 'attendance', 'verification', 'consent', 'access')),
  outcome     TEXT NOT NULL CHECK (outcome IN (
                'shown', 'not_published', 'no_permission', 'unregistered', 'not_verified',
                'code_ok', 'code_wrong', 'code_locked', 'code_expired', 'no_code',
                'consent_granted', 'consent_withdrawn')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_record_access_created ON record_access_log(created_at);
CREATE INDEX idx_record_access_guardian ON record_access_log(guardian_id, created_at);

-- Approved plan: codes valid 72 hours (was 24), verification lasts 90 days, access log kept 1 year.
UPDATE system_settings SET value = '4320', description = 'How long a guardian verification code stays valid (minutes)'
  WHERE key = 'verification_code_ttl_minutes' AND value = '1440';
INSERT OR IGNORE INTO system_settings (key, value, description) VALUES
  ('verification_valid_days', '90', 'Days a verified guardian stays verified before a new code is needed'),
  ('access_log_retention_days', '365', 'Days the record access log is kept');
