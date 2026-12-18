# Plan: Stage B, the ESMS sending side

**Status: DRAFT, for review and approval. Nothing is built, and ESMS has not been changed.**
When approved, it is built **in the ESMS project** (`C:\dev\eduvest-school-system`), as separate
work, following that project's own conventions (`docs/development/CHANGELOG.md`,
`docs/development/TESTING.md`, pytest). It uses synthetic (`is_demo = 1`) data only.

Built against: [esms-contract.md](esms-contract.md) v1.1 (plus v1.2 if A2/A3 from
[stage-a-audit.md](stage-a-audit.md) are approved) and [esms-openapi.yaml](esms-openapi.yaml).

## Prerequisite: version control for ESMS

`C:\dev\eduvest-school-system` is **not a git repository**, so there is no history to review Stage B
against and no simple way to undo a change. Before any Stage B work: put ESMS under git (a private
repository, with the database, backups, `.venv`, certificates and settings files ignored) and commit
the current state as the baseline. **This needs your OK**, since it's your project.

## What ESMS is today (read, not changed)

- A Python and PySide6 desktop app with SQLite at schema **v22**. Upgrades run through
  `database/initialization.py`, which makes a **timestamped backup before migrating**.
- Staff roles: `director`, `administrator`, `bursar`, `receptionist`, `teacher`.
- `guardians` (name, free-text `phone_number`, `is_demo`) and `student_guardians` (relationship).
  There are no permissions and no consent.
- Marks per assessment (`assessments` + `student_marks`), with no "released to parents" step.
- Attendance sessions with `is_complete` / `is_locked`. Fees through `payment_service`
  (`get_student_balance`, by currency and period).
- A FastAPI teacher-sync server that runs on the school's main PC. Its settings live in JSON next to the database.
- Existing audit tables: `financial_audit_log`, `academic_audit_log`, `uniform_audit_log` and others.

## Design principles

1. **Off by default.** Nothing changes for staff until the integration is switched on in ESMS settings.
2. **Additive migration** (v22 → v23): new tables and new nullable or zero-default columns only.
   Existing screens, reports, the teacher app and its API keep working unchanged.
3. **Nothing is shared by default.** New permissions start off, and nothing is released until a person releases it.
4. **Every change and its outbox entry are saved together, in one transaction.**
5. **Three real-data gates:** ESMS won't queue non-demo people until its own "real data allowed"
   setting is on (director only, with a reference). EDUBOT refuses them too. Production EDUBOT
   needs both approval references.
6. **No school policy is invented.** Features that depend on open questions (Q1, Q2, Q8, Q9) ship
   switched off until the school answers. The choices are presented as settings, never assumed.

## B1. Guardian WhatsApp numbers: validation and normalisation

- New column `guardians.whatsapp_e164` (nullable, unique when set). The existing `phone_number`
  is kept as-is for reception and reports.
- A normaliser (`services/phone.py`) with a table of tested cases:
  `0771 234 567`, `0771-234-567`, `263771234567`, `+263 77 123 4567` → `+263771234567`.
  Other countries only when typed with `+` and a country code. Anything else is refused with a clear message.
- **Existing data isn't overwritten.** A "WhatsApp numbers to confirm" list shows each guardian's
  suggested number. Staff confirm or correct each one, and every confirmation is audited.
- **One WhatsApp number = one guardian** (contract #3). ESMS blocks a duplicate with "This number
  is already the WhatsApp number of another guardian", so EDUBOT never has to refuse it.
- **Changing a confirmed number** warns staff that the parent will need a new code and must agree again (contract #4).

## B2. WhatsApp consent

- New append-only table `guardian_contact_consent` (guardian, `granted`/`withdrawn`, source
  `paper_form`/`verbal`/`other`, recorded_by, recorded_at, note). Triggers block UPDATE and DELETE,
  as in the existing audit tables. The current state is the latest row.
- **Paper consent form:** a printable form. **The school must approve its wording**, and none is invented here.
- **Consent changes reported by EDUBOT** (`consent.changed`, `guardian.verified`) go into a separate
  append-only table `guardian_whatsapp_status`. The guardian screen shows "WhatsApp verified until …"
  and "Agreed to records on WhatsApp: yes/no (date)".
- Without contact consent, ESMS doesn't offer "Issue WhatsApp code".

## B3. Guardian-to-learner permissions

- Three new columns on `student_guardians`: `can_view_results`, `can_view_fees`,
  `can_view_attendance` (default **0**), plus `permissions_updated_by` and `permissions_updated_at`.
- **Existing links get all three switched off:** being linked shares nothing (plan D3a).
- Shown in the guardian–learner screen as three tick boxes, editable by the roles the school
  chooses (**Q2**; proposed: director and administrator, with the bursar for fees only).
- Every change is audited and queues a `link.upsert` with all three values.

## B4. Release controls

| Record | Rule in ESMS | Depends on |
|---|---|---|
| **Results** | New `results_releases` table (term, class, released_by, released_at, withdrawn_by, withdrawn_at). "Release to parents" per class and term queues one `results.release` per learner. "Withdraw release" queues `results.withdraw`. Changing marks after release asks staff to release again. | **Q9:** how per-assessment marks become one term percentage and grade per subject. Implemented as a setting with the school's chosen rule. **Releasing stays switched off until the school chooses.** Teacher comments are never sent (Q6). |
| **Attendance** | Only **completed and locked** sessions queue `attendance.day`. An audited correction queues the new status or `attendance.withdraw`. | **Q8:** which session decides the day. Off until answered. |
| **Fees** | `fees.summary` per learner and period, built from `payment_service` (billed, paid, and the balance ESMS works out, per currency). | **Q1:** automatically after each obligation or payment change, or only on "Release fees" per term. Off until answered. |

## B5. Transactional outbox

- New table `integration_outbox`: `outbox_id` (AUTOINCREMENT, used as the contract's `sequence`),
  `event_type`, `subject`, `payload_json`, `idempotency_key`, `state`
  (`pending`/`delivered`/`needs_attention`), `attempts`, `next_attempt_at`, `last_error`, `created_at`, `delivered_at`.
- `outbox.enqueue(connection, …)` is called **inside the same transaction** as the change, in
  `student_service`, `academic_service`, `payment_service` and the guardian and permission services.
  If the change rolls back, the outbox row rolls back too.
- **The payload is a full copy of the subject at that moment** (contract §5), built from the database inside the transaction.
- **Minimum data only** (contract §4): first name, class, references and released summaries. Never
  surnames, dates of birth, admission numbers or guardian names. A unit test checks every payload type against the contract schema.
- Queued only when the integration is on, and only for `is_demo = 1` people unless the real-data setting is on (principle 5).

## B6. Sender, retries and failure recovery

- **Where it runs:** a background worker inside the existing **managed API server process** on
  the school's main PC, which is always on, with a fallback in the desktop app while it's open.
  Only one sender runs at a time (a lock row in the database).
- **Batches:** up to 100 pending events in `outbox_id` order, signed per contract §3. The
  contract's test vector is part of the unit tests.
- **Responses** (contract §6):
  - `200`: mark delivered; record `superseded` sequences as delivered too.
  - `401`: pause all sending; "needs attention: check the clock and the key".
  - `403`, `409`, `413`, `422`: mark those events `needs_attention` with the reason. For a `422`,
    re-send the batch without the events named in `details`.
  - `429`, `5xx`, timeout (90 s): retry the same request with the same key after 1, 2, 5, 15, 30, then 60 minutes,
    for up to 7 days, then `needs_attention`.
- **"Needs attention" screen** (director and administrator): shows reason codes and references,
  never personal data. Offers "Retry now" and "Mark resolved", both audited.
- **Nightly snapshot** at 02:00: the full list of links in parts of up to 1,000. Links reported
  `unknown` are queued again as `guardian.upsert` + `learner.upsert` + `link.upsert`.
- **Feedback poll** every 5 minutes, with the cursor stored in the database.
- **Clock check:** compares `/status.server_time` and warns when the PC clock is more than 2 minutes out.
- **Recovery from EDUBOT data loss** (if audit A2 is approved): ESMS stores `/status.data_epoch`.
  If it changes, or `last_sequence` is below what ESMS has delivered, ESMS queues a **full re-send**
  of everything currently shareable (guardians with confirmed numbers, learners, links, current
  releases and fee summaries) and shows "EDUBOT was reset: parents must verify again".

## B7. Secure code issuance

- A **"Issue WhatsApp code"** button on the guardian screen, for the roles in **Q2** (proposed:
  receptionist, administrator, director). It's available only when the guardian has a confirmed
  number, contact consent and at least one permission switched on.
- It calls `POST /guardians/{ref}/codes` once. **It never retries automatically**, because a retry
  would cancel the code just shown.
- The code is shown in a dialog in large digits, with **"Print slip"** (the school's wording; the
  slip says the code expires in 72 hours and to message EDUBOT).
- **The code is never written to the database, logs, settings, crash reports or the clipboard.**
  Tests check the database file and the logs after issuing one.
- Audit: "WhatsApp code issued for guardian X by user Y at time T", without the code.

## B8. Settings and secrets

- New settings screen (director only): switched on/off, EDUBOT address (must be `https://`),
  key id, signing secret, "real data allowed" (needs a reference), and test connection (`/status`).
- **Where the secret is kept:** Windows Credential Manager, through the `keyring` Python package,
  so it is never in the JSON settings or the database. **This adds a new dependency: decision for you.**
  The alternative is an environment variable on the main PC, which is weaker because it is easier to copy.
- Key rotation, following contract §3: add the new key in EDUBOT, switch it in ESMS, test, then remove the old key in EDUBOT.

## B9. Audit logging

New append-only `integration_audit_log` (triggers block UPDATE and DELETE). It records: number
confirmed or changed, contact consent recorded, permissions changed, release and withdraw, code
issued, needs-attention resolved, settings changed (never the secret), real-data switch changed,
and full re-send started. Each row holds the user, time, action and references only. **It never
holds codes, secrets or record contents.**

## B10. Migration and backward compatibility

- **Schema v23**, using ESMS's existing upgrade path, which makes a **backup before migrating**.
  Only additions: new tables, new columns with defaults (permissions 0, `whatsapp_e164` NULL).
- Nothing changes for staff while the integration is off. The teacher app and its API are
  untouched, and the existing tests must still pass.
- **Rollback:** switch the integration off, which stops sending, and if needed restore the
  pre-migration backup using the existing documented procedure (`docs/BACKUP_AND_RESTORE.md`).
- The demo seed adds synthetic guardians with test WhatsApp numbers (`+26377000xxxx`), permissions and released demo results.

## B11. Tests (pytest, synthetic data only)

| Area | Tests |
|---|---|
| Phone | Normaliser table (valid, invalid, foreign), duplicate number refused, number change warning |
| Consent | Append-only (UPDATE and DELETE refused), current state, code button hidden without consent |
| Permissions | Existing links default to off after migration; each change audited and queued with all three values |
| Outbox | **Same transaction:** a change that fails leaves no outbox row; an outbox failure rolls back the change. Payloads match the contract schema; no surnames, dates of birth or admission numbers in any payload |
| Real-data gate | Non-demo people are not queued while the setting is off |
| Sender | Against a **fake EDUBOT** that checks signatures: 200, superseded, 401 pause, 422 partial re-send, 409, 429 and timeout retries with the same key, 7-day cap → needs attention. Contract test vector reproduced |
| Snapshot | Parts of 1,000, `unknown` re-queued |
| Feedback | Cursor stored; verification and consent shown on the guardian |
| Codes | One call, no retry; the code is absent from the database file, logs and settings afterwards; audit row has no code |
| Releases | Release and withdraw queue the right events; releasing is blocked while Q9 is unanswered |
| Recovery | Epoch change, or `last_sequence` going backwards → full re-send queued (if A2 is approved) |
| Migration | v22 demo database → v23: backup created, data unchanged, existing tests pass |

**Stage D** (separate approval) then runs ESMS and a local EDUBOT together end to end.

## B12. Order of work (each step ends with tests passing)

1. Migration v23, phone normaliser, number confirmation list, consent, permissions, audit table.
2. Outbox, events queued from services, settings and secret storage, real-data gate.
3. Sender with retries, needs-attention screen, clock check, feedback poll.
4. Code issuance and slip.
5. Nightly snapshot and data-loss recovery (A2).
6. Release controls, which stay switched off until Q1, Q8 and Q9 are answered.

## Decisions needed before or during Stage B

| # | Decision | Blocks |
|---|---|---|
| A1 | EDUBOT "hold" for emergency revocation (audit) | Emergency revocation that actually lasts |
| A2 | Data epoch and full re-send (contract v1.2) | B6 recovery |
| A3 | Drop `sync.problem` from the contract | Contract tidy-up |
| Q1 | Fee release: automatic, or per term | B4 fees |
| Q2 | Roles for permissions, releases and codes | B3, B4, B7 |
| Q6 | Teacher comments to parents (default: no) | none (excluded) |
| Q8 | Which register decides the day's attendance | B4 attendance |
| Q9 | How marks become a term percentage and grade | B4 results |
| B8 | `keyring` dependency for storing the secret | B8 |
| — | Consent form and code slip wording (the school writes or approves it) | B2, B7 printing |

## Out of scope
Notifications and Meta templates (Stage C), PostgreSQL (Stage P), real data, and any change to EDUBOT apart from the A.1 items if approved.
