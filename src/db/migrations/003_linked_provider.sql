-- Allow the 'linked' provider (temporary WhatsApp Web-style link, docs/linked-whatsapp.md).
-- SQLite can't change a CHECK constraint, so both tables are rebuilt with their data.
-- Neither table is referenced by a foreign key.

CREATE TABLE message_log_new (
  id         INTEGER PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  direction  TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  kind       TEXT NOT NULL CHECK (kind IN ('text', 'interactive', 'template', 'status', 'other')),
  provider   TEXT NOT NULL CHECK (provider IN ('simulator', 'meta', 'linked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO message_log_new (id, phone_hash, direction, kind, provider, created_at)
  SELECT id, phone_hash, direction, kind, provider, created_at FROM message_log;
DROP TABLE message_log;
ALTER TABLE message_log_new RENAME TO message_log;
CREATE INDEX idx_message_log_created ON message_log(created_at);
CREATE INDEX idx_message_log_phone ON message_log(phone_hash, created_at);

CREATE TABLE webhook_events_new (
  id         INTEGER PRIMARY KEY,
  provider   TEXT NOT NULL CHECK (provider IN ('simulator', 'meta', 'linked')),
  event_id   TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('message', 'status', 'other')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, event_id)
);
INSERT INTO webhook_events_new (id, provider, event_id, event_type, created_at)
  SELECT id, provider, event_id, event_type, created_at FROM webhook_events;
DROP TABLE webhook_events;
ALTER TABLE webhook_events_new RENAME TO webhook_events;
CREATE INDEX idx_webhook_events_created ON webhook_events(created_at);
