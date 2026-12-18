-- Questions the bot could not answer, so the school knows what information to add.
-- Approved by the school on 2026-12-18. Deliberately NOT linked to any phone number (not even
-- a hash); numbers and email addresses are removed before saving; deleted after 30 days.
CREATE TABLE unanswered_questions (
  id         INTEGER PRIMARY KEY,
  question   TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 300),
  -- The question's content words, used to group the same question asked in different ways.
  match_key  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_unanswered_created ON unanswered_questions(created_at);
CREATE INDEX idx_unanswered_key ON unanswered_questions(match_key);
