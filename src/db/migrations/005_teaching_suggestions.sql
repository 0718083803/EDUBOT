-- Answers suggested by the school's testers with "teach: ...". NEVER used in replies: a suggestion
-- only becomes an answer when the school approves it (npm run suggestions), which copies it into
-- the content file; approving or rejecting deletes the row. Only the tester's NAME is kept, not
-- their number. Undecided suggestions are deleted after 60 days.
CREATE TABLE teaching_suggestions (
  id         INTEGER PRIMARY KEY,
  question   TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 300),
  answer     TEXT NOT NULL CHECK (length(answer) BETWEEN 1 AND 880),
  tester     TEXT NOT NULL CHECK (length(tester) BETWEEN 1 AND 30),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
