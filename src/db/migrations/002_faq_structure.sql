-- EDUBOT migration 002: FAQ topics, stable FAQ keys and WhatsApp length limits (Phase 2).
--
-- faqs is rebuilt (SQLite cannot add a foreign key to an existing column). The table is
-- empty in every database created by Phase 1, so no data is copied.
-- Length limits mirror WhatsApp interactive-message limits and src/content/schema.ts.

CREATE TABLE faq_categories (
  id          INTEGER PRIMARY KEY,
  slug        TEXT    NOT NULL UNIQUE CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 50),
  title       TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 24),
  description TEXT             CHECK (description IS NULL OR length(description) <= 72),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_faq_categories_active ON faq_categories(active, sort_order);

DROP TABLE faqs;

CREATE TABLE faqs (
  id          INTEGER PRIMARY KEY,
  slug        TEXT    NOT NULL UNIQUE CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 80),
  category_id INTEGER NOT NULL REFERENCES faq_categories(id) ON DELETE RESTRICT,
  title       TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 24),     -- list row label
  question    TEXT    NOT NULL CHECK (length(question) BETWEEN 1 AND 120),
  answer      TEXT    NOT NULL CHECK (length(answer) BETWEEN 1 AND 880),   -- fits a 1024-char interactive body
  keywords    TEXT    NOT NULL DEFAULT '',                                  -- comma-separated, lower-case words/phrases
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_faqs_category ON faqs(category_id, active, sort_order);

INSERT OR IGNORE INTO system_settings (key, value, description) VALUES
  ('office_email',      '', 'School office email address shown to parents'),
  ('school_address',    '', 'School physical address shown to parents'),
  ('school_website',    '', 'School website shown to parents'),
  ('content_is_sample', '0', '1 while sample (non-official) content is loaded; adds a warning to every reply');
