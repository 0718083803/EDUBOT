# Plan: connecting the school system (ESMS) to EDUBOT

**Status: DRAFT v2, awaiting approval.** Nothing in this plan is built yet.

| Item | Status (advisor review, 2026-12-18) |
|---|---|
| Overall architecture | Approved in principle |
| ESMS as source of truth | Approved |
| Outbound synchronisation | Approved in principle |
| Implementation plan | Awaiting review (this document) |
| Real student data | **Not approved** |

### Changes in v2 (from the advisor's review)
1. **Stage 0 (integration contract)** added before any code (see "Work, in stages").
2. **Transactional outbox** in ESMS made explicit: the outbox row is written in the **same
   database transaction** as the change it describes (D1).
3. **Permissions are explicit per child and per record category.** Being linked in ESMS grants
   nothing by itself; all three permissions default to *off* (D3a).
4. **Notifications name no one** by default, and failed notifications are tracked and reported,
   never silently dropped (D7).
5. **Durable storage**: managed PostgreSQL is now the recommended production database. SQLite stays
   for local development. The cost and effort are set out in D10.
6. **Reconciliation with the 13 approved Phase 3 decisions** added, so there is one verification,
   consent and authorisation system, not two (see "Reconciliation with Phase 3").

## Why

The school already keeps its learners, parents, marks, attendance and fees in the **EduVest
School Management System (ESMS)** (`C:\dev\eduvest-school-system`: Python/PySide6 desktop app
with SQLite, schema v22, plus a FastAPI teacher-sync API on the school network).

EDUBOT Phase 3 (built, off, synthetic data) can show a verified parent their child's published
records. Today staff would have to type the parents and records into EDUBOT separately. This
plan makes **ESMS the single source of truth** and **EDUBOT the WhatsApp channel**:

- parents and learners are registered once, in ESMS;
- the school decides in ESMS what is released to parents;
- EDUBOT answers parents' questions and sends notifications, re-checking access every time.

## What ESMS already has

| Need | ESMS today | Gap |
|---|---|---|
| Learners | `students` (admission no., first/last name, class, campus, status, `is_demo`) | none |
| Parents | `guardians` (name, `phone_number`), `student_guardians` (relationship) | phone is free text, not checked; no WhatsApp consent; no per-record permissions |
| Results | `assessments` (term, class, subject, `max_mark`) + `student_marks` | **no "released to parents" step**; marks are per assessment, not a term summary |
| Attendance | `attendance_sessions` (date, `is_complete`, `is_locked`) + `attendance_records` | none for reading; school must decide when an absence is final |
| Fees | `fee_obligations`, `payment_transactions`, allocations, receipts | balance is worked out by ESMS finance services; release rule to decide |
| Network | runs on one Windows PC in the school; API reachable on the school network only | the internet can't reach in, but it can call out |

## Decisions proposed

### D1. ESMS pushes to EDUBOT, never the other way, through a transactional outbox
ESMS makes outbound HTTPS calls to EDUBOT (`/integrations/esms/v1/…`). EDUBOT never connects into
the school network, so the school PC needs no open ports.

- **Transactional outbox:** when ESMS changes something that EDUBOT must know about (a link, a
  permission, a release, a withdrawal), it writes an outbox row **in the same SQLite transaction**
  as the change. Either both are saved or neither is, so no update can be lost between saving and sending.
- **Sender with a retry queue:** a background sender delivers outbox rows in order per learner and
  marks each as delivered only after EDUBOT confirms it (2xx). Failures are retried with growing
  gaps (1 min → 1 h, for up to 7 days). Items that keep failing go to a "needs attention" list
  that ESMS staff can see. Nothing is dropped silently.
- **EDUBOT side:** each accepted item is applied in one transaction, together with its idempotency
  key and a `sync_state` row (last sequence number per entity). An item older than what EDUBOT
  already holds is acknowledged but not applied, so late retries can't undo newer changes.

### D2. Every call is signed, fresh and not repeatable
- HTTPS only.
- HMAC-SHA256 signature over method, path, timestamp and body, using a shared secret
  (`ESMS_SHARED_SECRET`, at least 32 random bytes, kept in Render's settings and in the ESMS
  host's protected settings, never in git).
- The timestamp must be within 5 minutes.
- Every request carries an idempotency key, and a repeated key is ignored.
- Rate-limited. Request bodies are capped at 256 KB.
- A bad signature gets a 401 and a log line with no body.
- Separate secrets for test and production. The secret can be rotated (two valid secrets during the switch).

### D3. EDUBOT gets the minimum it needs
| Sent | Not sent |
|---|---|
| ESMS guardian id, phone in +263… form, relationship | guardian name, address, ID numbers |
| ESMS student id, **first name**, class, campus, active/withdrawn | last name, date of birth, admission number |
| Per guardian, per learner: may see results / fees / attendance | other families' links |
| **Released** results: term, subject, percentage, grade | draft marks, teacher comments (unless the school chooses to release them) |
| Fee summary per term: billed, paid, balance, currency (worked out by ESMS) | individual receipts, payment methods |
| Attendance: date and status, for completed and locked sessions only | registers still being edited |

EDUBOT's Phase 3 tables get an `external_ref` and a `source` column (migration 007). Rows that come
from ESMS are read-only in EDUBOT: `npm run guardians` refuses to edit them.

### D3a. Permissions are explicit, per child and per record category
A guardian appearing in ESMS, or being linked to a learner, **does not** authorise anything by itself.
- Each guardian–learner link carries three separate permissions: results, fees and attendance.
  **All default to off**, and staff switch each one on deliberately (e.g. a sponsor: fees only).
- EDUBOT stores exactly what ESMS sends and enforces it on **every** request, through the
  existing single check point `canView()` (Phase 3 D4). Notifications use the same check (D7).
- Taking a permission away in ESMS is pushed at once, and the parent's next message is refused.

### D4. ESMS stays the authority
- **Changes** are pushed as they happen, through the outbox.
- **A nightly full sync** sends the complete list of current guardian–learner links. Anything
  EDUBOT holds from ESMS that isn't in that list is switched off, which catches missed deletions.
- **When a parent is removed, a learner withdraws or a permission is taken away**, the next
  message that parent sends is refused, as in Phase 3.

### D5. Nothing reaches parents until the school releases it
ESMS gets a **"Release to parents"** step:
- **Results:** released per class and term by a campus admin or the director. Only then are the
  term summaries pushed. "Withdraw release" removes them from EDUBOT.
- **Attendance:** only completed and locked sessions.
- **Fees:** the school must decide whether balances go out automatically after each payment and
  billing, or only when released per term (**open question Q1**).

### D6. The parent's WhatsApp number is still confirmed with a code
ESMS phone numbers are typed by staff and can be wrong. A wrong digit would send a child's
records to a stranger. So:
- ESMS checks that numbers are in international format and records **WhatsApp consent** (paper
  form or verbal, who recorded it, when).
- A staff member clicks **"Issue WhatsApp code"** in ESMS. ESMS asks EDUBOT for a code, shows or
  prints it **once**, and never stores it. EDUBOT keeps only the hash, as in Phase 3.
- **Who may issue codes** is decided by ESMS roles (receptionist, campus admin, director; **open question Q2**).
- The parent enters the code on WhatsApp and agrees (YES). Only then can records be shown or
  notifications with personal content be sent to that number.

### D7. Notifications (this becomes Phase 5)
- **Types for the first release**, each one on or off in ESMS settings:
  - results released;
  - payment received;
  - absence today (**open question Q3**);
  - fee balance reminder (later).
- **WhatsApp rules:** a message the school starts must use a template Meta has approved, in the
  *utility* category, and Meta charges per message. The parent must have agreed to WhatsApp
  messages from the school.
- **Recommended wording: no names, no record details.** For example: "There is a new update for you
  from EduVest. Reply *VIEW* to see it." A phone can be seen by others, so even a child's name or
  "results"/"balance" says more than needed. The parent's *VIEW* reply goes through the full Phase 3
  checks (verified in date, consent, permission for that child and type, released) before anything
  is shown. Adding the child's first name, or the record details, is a school decision (**Q4**).
- **When the parent replies VIEW**, EDUBOT re-checks everything at that moment, not when the
  notification was sent. If access was revoked in between, nothing is shown.
- **Who receives them:** only guardians who are verified, have current consent, have permission
  for that record type and have that notification type turned on.
- **Sending:**
  - quiet hours (no sends 20:00–07:00, configurable);
  - a send queue in EDUBOT with retries, never inside a database transaction;
  - a daily limit per parent.
- **Stopping:** *STOP* turns off notifications and *START* turns them back on. This uses the
  reserved words already held back for Phase 5, and each change is recorded as consent.
- **Delivery is tracked, never silent.** Each notification has a status: queued → sent → delivered /
  read (from Meta's status updates) → or failed with the reason (e.g. not on WhatsApp, template
  rejected, outside policy). Failed ones are retried where that makes sense, then reported to staff
  (daily summary, and later the Phase 4 dashboard) so the office can contact the parent another way.
- **Meta number only.** The PC WhatsApp copy stays refused, because bulk sending could get the SIM banned.

### D8. Logs and records
- EDUBOT logs the call type, counts and outcome only. It never logs bodies, phones, names, marks
  or codes.
- The `record_access_log` gains outcomes for notifications sent, skipped and failed (IDs only).
- ESMS records in its own audit tables who released what, who issued codes and what was pushed.

### D9. Switches and the real-data gate
- `ESMS_INTEGRATION_ENABLED=false` by default in EDUBOT. Refused with the linked provider, like
  student services.
- **Real data still needs:**
  - the school's written approval (`STUDENT_DATA_APPROVAL_REF`);
  - the Phase 6 security review;
  - a permanent database (D10).
- During development, ESMS pushes only `is_demo = 1` records, and EDUBOT rejects pushes of
  non-demo records until the gate is open.

### D10. Durable production storage: managed PostgreSQL recommended (decision for you)
EDUBOT on Render's **free plan has no permanent disk**: the database is wiped on every restart or
update. These must survive restarts: guardian verification, consent records, permissions and
revocations, integration sync state, audit and access logs, and notification delivery records.

| Option | What it means | Trade-off |
|---|---|---|
| **A. Managed PostgreSQL (recommended for production)** | Render's managed Postgres (Render is already approved) with daily backups. SQLite stays for local development and tests. | EDUBOT's data layer is written for SQLite's synchronous transactions (the message pipeline does dedupe → session → route → save in one synchronous transaction). Moving to Postgres means an **async data layer with the same transaction guarantees**, SQL dialect changes and running every test against both. This is a stage of its own (**Stage P**), with its own plan and approval. Monthly cost for the database. |
| B. SQLite on a paid Render persistent disk | Smallest code change. | One server only, the backups are ours to run, and a less standard setup for school-critical records. |

Recommendation: **A**, done as Stage P **before Stage C** and before any real data. Stage 0 and
Stage A can be built on SQLite with synthetic data meanwhile, with all SQL kept in the data layer
so it can be moved. Paying for the database is **your decision (Q5)**.

## Reconciliation with Phase 3 (the 13 approved decisions)
One verification, consent and authorisation system. ESMS supplies the people and records; EDUBOT's
Phase 3 code keeps doing the checking.

| Phase 3 decision | With ESMS connected |
|---|---|
| D1 Number + office code | **Kept.** The number now comes from ESMS (checked format). The code is issued from ESMS's "Issue WhatsApp code" button, which calls EDUBOT; the code is made and hashed by EDUBOT's existing code service. There is one code system, not two. |
| D2 Code rules (HMAC, 72 h, 5 tries, reissue cancels) | **Kept unchanged.** ESMS never stores the code. Revoking a guardian in ESMS cancels pending codes too. |
| D3 Verification lasts 90 days; revocation on next message | **Kept.** Revocations arrive from ESMS through the outbox (D1) and the nightly full sync (D4). |
| D4 Sessions never proof; every request re-checked | **Kept and extended**: `canView()` is also run for each notification and again on *VIEW*. |
| D5 Children by first name and class | **Kept.** ESMS sends first name and class only (D3). |
| D6 What is shown; only published rows | **Kept.** "Published" now means "released in ESMS" (D5). Results are term summaries computed by ESMS from its per-assessment marks. *Note:* the Phase 3 build shows no admission number at all, which is stricter than D6's masked number, and ESMS doesn't send it. |
| D7 Consent YES / stop records | **Kept, with two layers that are recorded separately:** (1) *WhatsApp contact consent* recorded at the office in ESMS (paper or verbal), needed before any notification; (2) the parent's own *YES* on WhatsApp, needed before any record is shown, as in Phase 3. *stop records* and *STOP* are recorded in EDUBOT and pushed back to ESMS so both agree. |
| D8 Switch off by default; refused on PC link; approval reference | **Kept**, plus `ESMS_INTEGRATION_ENABLED` with the same refusals, and non-demo records refused until the real-data gate opens (D9). |
| D9 No personal data in logs | **Kept**, applied to integration calls too (D8). |
| D10 `record_access_log`, 1 year | **Kept**, with outcomes added for notifications and sync refusals. |
| D11 Same message for unregistered numbers | **Kept.** |
| D12 Never to unanswered list or teaching | **Kept**, and *VIEW* replies are included. |
| D13 `npm run guardians` | **Narrowed:** stays for synthetic testing and emergencies (e.g. revoke). It refuses to edit rows owned by ESMS. ESMS becomes where staff manage guardians. |

## Work, in stages
Each stage needs its own approval. Stage B is in a different project.

| Stage | Where | What |
|---|---|---|
| **0. Integration contract** (drafted: [esms-contract.md](esms-contract.md), [esms-openapi.yaml](esms-openapi.yaml)) | both, documents only | Agree on: endpoint list and JSON schemas (an OpenAPI file); identifiers (ESMS ids as `external_ref`, never names); signing, timestamps, idempotency keys and secret rotation; ordering and sequence numbers; nightly full-sync format; error codes and retry rules; which ESMS events create outbox rows; size limits. **No code changes.** |

| Stage | Where | What |
|---|---|---|
| **A. Receiving side** (built, `src/esms/`, off by default) | EDUBOT | Migration 007 (external refs, source, notification preferences, send queue). Signed endpoints: sync guardians, learners and links; upsert and remove released records; issue code; nightly full sync. CLI refuses ESMS-owned rows. Tests with synthetic data. |
| **B. Sending side** | ESMS (separate session in that project) | Phone format and WhatsApp consent fields. Per-record permissions on `student_guardians`. "Release to parents" for results (and fees if Q1 says so). Outbox and pusher with retries. "Issue WhatsApp code" button. EDUBOT URL and secret settings. Its own tests. |
| **P. Durable storage** | EDUBOT | Only if Q5 = PostgreSQL: async data layer with the same transaction guarantees, Postgres migrations, tests against both databases, backups and restore test. Before Stage C and before any real data. |
| **C. Notifications (Phase 5)** | EDUBOT + Meta | Template texts drafted for school approval. **You** submit them in Meta Business Manager. Send queue, quiet hours, STOP/START, preferences. |
| **D. End-to-end test** | both | ESMS demo data → EDUBOT running locally in the simulator: register, issue code, verify, release results, notification, VIEW, revoke. Then the same on Render with demo data only. |

Phase 4 (dashboard) shrinks: guardian and learner management lives in ESMS. The EDUBOT dashboard
covers FAQ content, unanswered questions, tester suggestions, the access log and notification
reports.

## Tests planned (Stage A)
- A bad signature, an old timestamp or a repeated idempotency key is refused, and nothing is written.
- Non-demo records are refused while the real-data gate is closed.
- A learner removed in the nightly full sync loses access on the parent's next message.
- Withdrawing a release removes the records from what parents can see.
- The CLI refuses to edit rows that came from ESMS.
- Logs contain no phone numbers, names, marks or codes after a full sync.
- Code issue over the API returns the code once; only the hash is stored.

## Open questions for the school
| # | Question |
|---|---|
| Q1 | Fee balances: sent automatically after each payment and billing, or only when released per term? |
| Q2 | Which ESMS roles may issue WhatsApp codes and release results? |
| Q3 | Absence alerts: yes or no? If yes, when (e.g. after the morning register is locked)? |
| Q4 | Notifications: "new update for you, reply VIEW" with no names (recommended), add the child's first name, or include details for verified parents? |
| Q5 | Production database: managed PostgreSQL (recommended; monthly cost plus Stage P work) or SQLite on a paid persistent disk? |
| Q6 | Release teacher comments to parents, or keep them internal? |
| Q7 | Should learners (e.g. Form 3–6) get their own access? (Not in this plan.) |

## What approval of this plan means
It approves the design and **Stage 0 only** (the written contract). Stages A, B, P, C and D each
come back for approval and are built on synthetic data. No real data is used until the school's written approval, the Phase 6 security
review and Q5 are done.
