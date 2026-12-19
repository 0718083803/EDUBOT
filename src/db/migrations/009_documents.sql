-- Documents stage (contract v1.3, docs/documents-stage-plan.md): PDF report cards and receipts.
-- Everything here arrives from ESMS; grades and remarks are generated there from the school's own
-- report rules (no free-typed teacher comments). Nothing is drawn or stored as a file: PDFs are made
-- in memory when a verified parent asks.

-- The learner's surname, only for the full name on report cards.
ALTER TABLE students ADD COLUMN last_name TEXT;

-- Per subject: the mark and possible mark behind the percentage, and the generated subject remark.
ALTER TABLE results ADD COLUMN mark REAL CHECK (mark IS NULL OR mark >= 0);
ALTER TABLE results ADD COLUMN out_of REAL CHECK (out_of IS NULL OR out_of > 0);
ALTER TABLE results ADD COLUMN remark TEXT CHECK (remark IS NULL OR length(remark) <= 80);

-- One per learner and term, only when the school's report rules were saved in ESMS.
CREATE TABLE report_summaries (
  student_id           INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  term_ref             TEXT    NOT NULL,
  term                 TEXT    NOT NULL,
  title                TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 40),
  average              REAL    NOT NULL CHECK (average >= 0 AND average <= 100),
  subjects_passed      INTEGER NOT NULL CHECK (subjects_passed >= 0),
  subjects_total       INTEGER NOT NULL CHECK (subjects_total >= 1 AND subjects_passed <= subjects_total),
  class_teacher_remark TEXT    CHECK (class_teacher_remark IS NULL OR length(class_teacher_remark) <= 200),
  principal_remark     TEXT    CHECK (principal_remark IS NULL OR length(principal_remark) <= 200),
  released_at          TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (student_id, term_ref)
);

-- Payment receipts as ESMS issued them. No staff names.
CREATE TABLE receipts (
  id                  INTEGER PRIMARY KEY,
  student_id          INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  receipt_number      TEXT    NOT NULL CHECK (length(receipt_number) BETWEEN 1 AND 40),
  issued_at           TEXT    NOT NULL,
  period_ref          TEXT    NOT NULL,
  period_label        TEXT    NOT NULL,
  period_sort         TEXT    NOT NULL,
  currency            TEXT    NOT NULL CHECK (length(currency) = 3),
  amount_minor        INTEGER NOT NULL CHECK (amount_minor > 0),
  balance_after_minor INTEGER NOT NULL CHECK (balance_after_minor >= 0),
  payment_method      TEXT    NOT NULL CHECK (payment_method IN ('cash', 'bank_transfer', 'card', 'mobile_money', 'other')),
  payment_reference   TEXT,
  items_json          TEXT    NOT NULL CHECK (json_valid(items_json)),
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL,
  UNIQUE (student_id, receipt_number)
);
CREATE INDEX idx_receipts_student ON receipts(student_id, issued_at);
