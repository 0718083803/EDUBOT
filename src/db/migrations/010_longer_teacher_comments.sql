-- Class teacher's comments from the school's comment bank can be up to 400 characters (contract v1.3,
-- with "{name}" filled in by EDUBOT when drawing the PDF). SQLite can't change a CHECK, so the table
-- is rebuilt with its rows.
CREATE TABLE report_summaries_new (
  student_id           INTEGER NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  term_ref             TEXT    NOT NULL,
  term                 TEXT    NOT NULL,
  title                TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 40),
  average              REAL    NOT NULL CHECK (average >= 0 AND average <= 100),
  subjects_passed      INTEGER NOT NULL CHECK (subjects_passed >= 0),
  subjects_total       INTEGER NOT NULL CHECK (subjects_total >= 1 AND subjects_passed <= subjects_total),
  class_teacher_remark TEXT    CHECK (class_teacher_remark IS NULL OR length(class_teacher_remark) <= 400),
  principal_remark     TEXT    CHECK (principal_remark IS NULL OR length(principal_remark) <= 200),
  released_at          TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (student_id, term_ref)
);
INSERT INTO report_summaries_new SELECT * FROM report_summaries;
DROP TABLE report_summaries;
ALTER TABLE report_summaries_new RENAME TO report_summaries;
