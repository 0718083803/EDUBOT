# ESMS → EDUBOT integration contract (Stage 0)

**Status: v1.3. v1 approved 2026-12-18; v1.2 approved with Stage A.1 ("just do stages A.1 and B");
v1.3 approved 2026-12-19 with the documents stage (docs/documents-stage-plan.md).
v1.3 changes are listed first, then v1.2 and v1.1.**

### v1.3 changes (documents stage: PDF report cards and receipts)
All additions are **optional fields or new event types**, so a v1.2 sender stays valid.
**Deploy EDUBOT first**: a v1.2 EDUBOT rejects the new fields (`422 unknown_field`).
1. **`learner.upsert` adds optional `last_name`** (≤ 40), only for the full name on report cards.
2. **`results.release` subjects add optional `mark` and `out_of`** (0–10000, at most 1 decimal; `mark ≤ out_of`;
   sent together) and **`remark`** (≤ 80 or `null`). `grade` is no longer always `null`.
3. **`results.release` adds optional `report`**: `title` (≤ 40), `average` (0–100, 1 decimal),
   `subjects_passed`, `subjects_total` (1–30), `class_teacher_remark` and `principal_remark` (≤ 200 or `null`).
4. **Grades and remarks come ONLY from the school's report rules.** A director saves mark bands, a pass mark and a
   report title in ESMS, with the reference of the school's written decision. Remarks are **generated from those
   bands**; free-typed teacher comments are still never sent (`comment` stays forbidden). Without saved rules,
   `grade` is `null`, and `remark` and `report` are left out.
5. **New `receipt.issued`** (subject: learner + receipt) with:
   - `learner_ref`, `receipt_number` (`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`), `issued_at`;
   - `period` {`ref`, `label`, `sort_key`}, `currency`, `amount_minor` (≥ 1), `balance_after_minor` (≥ 0);
   - `payment_method` (`cash` | `bank_transfer` | `card` | `mobile_money` | `other`), optional `payment_reference` (≤ 40);
   - `items` [1–20 × {`period_label`, `fee_category`, `amount_minor`}].

   **Never sent:** the staff member who recorded it, notes, and the admission number.
   Receipts follow the fee rule (Q1): sent with the learner's fee balances, and skipped for withheld terms.
6. **New `receipt.withdraw`** {`learner_ref`, `receipt_number`}. It is always sent when the payment is reversed,
   whatever the fee rule, and with `fees.withdraw` for the receipt's term.
7. **EDUBOT draws PDFs on request only.** Report cards (approved layout, docs/report-card/) and receipts are
   drawn when a verified parent asks, after the same access check as the text reply. They are sent as a
   WhatsApp document and never written to disk.

### v1.2 changes (from the Stage A audit, docs/stage-a-audit.md)
1. **`GET /status` returns `data_epoch`** (32 lowercase hex characters, created once with EDUBOT's
   database). **Recovery rule:** ESMS stores it. If it changes, or `last_sequence` is lower than
   ESMS's highest delivered sequence, EDUBOT has lost its data. ESMS then queues a **full re-send** of
   everything currently shareable as new events (guardians with confirmed numbers, learners,
   links, current releases and fee summaries), and tells staff "EDUBOT was reset: parents must verify again" (§10).
2. **Emergency hold:** school staff can place a hold in EDUBOT on a guardian or on one guardian–learner
   link. **No ESMS event or snapshot lifts it**; only staff in EDUBOT can. While a guardian hold is on,
   code requests get `409 not_eligible`. EDUBOT reports holds placed and lifted as the new feedback
   type `guardian.held` (§9). This replaces v1.1 #9.
3. **Feedback type `sync.problem` removed.** ESMS learns about problems from the immediate response (§6).
4. **`+999` numbers are refused** in `phone_e164` (never real; EDUBOT uses them internally).
5. **Too many failed signatures from one address** (more than 20 a minute) get `429`. A correctly
   signed request is never refused because of this.

**Earlier status line:** v1.1. The v1.1 clarifications below were found while building
Stage A and need confirming at the Stage A review.** This document and [esms-openapi.yaml](esms-openapi.yaml)
are the contract. EDUBOT's side is built (Stage A, `src/esms/`).

### v1.1 clarifications (from building Stage A; #9 replaced by v1.2 #2)
1. **`billed_minor` and `paid_minor` can't be negative** (0 to 100,000,000); only `balance_minor` can.
2. **Events within one batch must have increasing `sequence`**, otherwise `422` with problem `sequence_not_increasing`.
3. **One WhatsApp number = one guardian.** A `guardian.upsert` with a number another guardian
   already has gets `422` with problem `phone_in_use`. If two parents share a phone, the school
   must choose which guardian record carries it in ESMS.
4. **A phone number change, or a return from `suspended`/`revoked`,** puts the guardian back to
   "not verified" and withdraws their WhatsApp YES. The person holding the number must use a new
   code and agree again before seeing anything.
5. **Removes and withdrawals of things EDUBOT doesn't hold are accepted and do nothing.** Only
   upserts, releases and summaries that refer to an unknown guardian or learner are `422 unknown_reference`.
6. **`learner.remove` deletes that learner's results, fees and attendance in EDUBOT**, and
   `guardian.remove` frees the phone number. Their ids stay in the access log.
7. **Code requests can't be replayed:** repeating a code request's `Idempotency-Key` gets
   `409 idempotency_conflict` (never the code), because EDUBOT never stores codes.
8. **Snapshots:** a repeated `snapshot_id` after it has been applied gets `422`
   (`snapshot_already_applied`). A link listed twice in one snapshot gets `422` (`duplicate_link`).
9. **The staff command (`npm run guardians`)** refuses to link, restore or issue codes for
   ESMS-owned records. Its emergency `revoke` still works, but the next ESMS event or snapshot
   restores what ESMS says, so the change must also be made in ESMS.
10. **The real-data gate** is open only when EDUBOT has both `STUDENT_DATA_APPROVAL_REF` and
    `SECURITY_REVIEW_REF` set. Both sides will be built against this contract
(EDUBOT in Stage A, ESMS in Stage B), so any change to it later needs a new version and approval.

Background and decisions: [esms-integration-plan.md](esms-integration-plan.md) (v2). Approved Phase 3
rules (codes, consent, `canView()`) are unchanged: this contract only supplies them with data.

## 1. Roles

| | ESMS (school PC) | EDUBOT (cloud) |
|---|---|---|
| Owns | guardians, learners, links, permissions, released records, WhatsApp contact consent | WhatsApp conversations, code verification, parent's YES/stop consent, access log, notifications |
| Calls | EDUBOT, outbound HTTPS only | nobody; it only answers |
| Learns about the other side by | polling `GET /feedback` | receiving events |

## 2. Transport and base URL

- Base: `https://<edubot-host>/integrations/esms/v1`. **HTTPS only**; plain HTTP is refused.
- JSON bodies, UTF-8, `Content-Type: application/json`. Body limit: **256 KB**.
- Every endpoint, `GET /status` and `GET /feedback` included, needs the signature in §3.
- Disabled unless EDUBOT has `ESMS_INTEGRATION_ENABLED=true`; otherwise every call gets `503 integration_disabled`.
  The switch is refused with the linked (PC) WhatsApp provider, like student services.

## 3. Authentication: signed requests

Headers on **every** request:

| Header | Value |
|---|---|
| `X-ESMS-Key-Id` | Which shared secret signed it, e.g. `k1`. EDUBOT accepts at most **two** active keys at once, so secrets can be rotated without downtime. |
| `X-ESMS-Timestamp` | Request time in UTC, RFC 3339, e.g. `2027-01-20T07:15:03Z`. Must be within **±300 seconds** of EDUBOT's clock. The school PC must keep its clock synchronised automatically. |
| `Idempotency-Key` | 16–64 characters `[A-Za-z0-9_-]`, unique per request (ESMS uses its outbox row's stored key, so a retry sends the same key). Required on `POST`; on `GET` use a fresh random value. |
| `X-ESMS-Signature` | `v1=` + lowercase hex HMAC-SHA256 of the string below, keyed with the secret named by `X-ESMS-Key-Id`. |

String that is signed (lines joined with `\n`, no trailing newline):

```
v1
<HTTP method, upper case>
<path including the query string, exactly as sent, e.g. /integrations/esms/v1/feedback?after=120>
<X-ESMS-Timestamp>
<Idempotency-Key>
<lowercase hex SHA-256 of the raw body bytes; for an empty body, the SHA-256 of an empty string>
```

The HMAC key is the **base64-decoded bytes** of the secret.

**Test vector** (checked with both Node.js and Python; this secret is for tests only and must never be used):

| Input | Value |
|---|---|
| Secret (base64) | `ZWR1Ym90LWVzbXMtdGVzdC12ZWN0b3Itb25seS0wMDAwMDA=` |
| Method, path | `POST`, `/integrations/esms/v1/events` |
| Timestamp | `2027-01-20T07:15:03Z` |
| Idempotency-Key | `test-key-0000000001` |
| Body (exact bytes) | `{"batch_id":"b-test-1","events":[{"sequence":1,"type":"learner.remove","occurred_at":"2027-01-20T07:14:58Z","data":{"learner_ref":"s:41"}}]}` |
| Body SHA-256 | `f666971df042db26aa7455b3c83a81286e038048c81a3732897fafd173de22a5` |
| `X-ESMS-Signature` | `v1=721bfb1bdb36ea69dca8eb9bb3043132063a586fbbfa63e0caed6d7030bd2acd` |

EDUBOT checks: key id known → timestamp fresh → signature equal (constant-time comparison) →
idempotency key (§6). Any failure returns `401` and changes nothing; EDUBOT logs only the reason
code, never headers or body.

**Secrets:** at least 32 random bytes each, base64. They are kept in Render's environment settings
(`ESMS_KEYS=k1:<base64>,k2:<base64>`) and in the ESMS host's protected settings. They are never
committed, logged or shown again. Test and production use different secrets.
**Rotation:** add `k2` to EDUBOT, switch ESMS to `k2`, confirm `GET /status`, remove `k1`.

## 4. Identifiers and what personal data travels

- References are ESMS's own numeric ids with a type prefix, as strings:
  `g:<guardian_id>`, `s:<student_id>`, `c:<campus_id>`, `t:<term_id>`, `p:<academic_period>`, `u:<user_id>`.
  They are never names or admission numbers. EDUBOT stores them as `external_ref`.
- **Personal data that is sent:** the guardian's phone (E.164, e.g. `+263771234567`), the learner's
  **first name**, **surname** (v1.3) and class, released records (§5) including generated grades and remarks
  and payment receipts (v1.3), and consent states.
- **Never sent:** guardian names, dates of birth, admission numbers, addresses, free-typed teacher
  comments (`comment` stays rejected), staff names (staff are `u:<id>`).
- **Demo flag:** every guardian and learner carries `is_demo` (from ESMS `is_demo`). While EDUBOT's
  real-data gate is closed (no `STUDENT_DATA_APPROVAL_REF`, Phase 6 review not done), any event
  about a non-demo person is refused with `403 real_data_not_permitted`, and nothing in that batch is applied.

## 5. Events (`POST /events`)

ESMS sends a batch of **1–100 events**, in outbox order:

```json
{
  "batch_id": "b-20270120-0007",
  "events": [
    { "sequence": 1041, "type": "link.upsert", "occurred_at": "2027-01-20T07:14:58Z",
      "data": { "guardian_ref": "g:12", "learner_ref": "s:41", "relationship": "mother",
                "permissions": { "results": true, "fees": true, "attendance": false } } }
  ]
}
```

- `sequence`: ESMS outbox row id. It is a positive integer that only grows, and is unique per ESMS install.
- **Each batch is atomic:** `200` means every event was applied (or skipped as superseded, see §6).
  Any invalid event means `422` and **nothing** in the batch is applied, matching the ESMS marks API.
- **Every event is a full snapshot of its subject, never a patch.** Missing required fields are
  invalid. Permissions in particular have **no defaults** (plan D3a): all three must be sent as `true`/`false`.

| Type | Subject (ordering key) | `data` |
|---|---|---|
| `guardian.upsert` | guardian | `guardian_ref`, `phone_e164`, `status` (`active` \| `suspended` \| `revoked`), `contact_consent` {`status`: `granted` \| `withdrawn` \| `none`, `source`: `paper_form` \| `verbal` \| `other`, `recorded_at`, `recorded_by`: `u:<id>`}, `is_demo` |
| `guardian.remove` | guardian | `guardian_ref` (EDUBOT revokes access and pending codes; the access log keeps the id) |
| `learner.upsert` | learner | `learner_ref`, `first_name` (≤ 40), `class_name` (≤ 40), `campus_ref`, `status` (`active` \| `pending` \| `withdrawn`), `is_demo` |
| `learner.remove` | learner | `learner_ref` |
| `link.upsert` | guardian + learner | `guardian_ref`, `learner_ref`, `relationship` (`mother` \| `father` \| `guardian` \| `sponsor` \| `other`), `permissions` {`results`, `fees`, `attendance`} (all required booleans) |
| `link.remove` | guardian + learner | `guardian_ref`, `learner_ref` |
| `results.release` | learner + term | `learner_ref`, `term` {`ref`, `label` e.g. "Term 3 2026", `sort_key` e.g. "2026-3"}, `subjects` [1–30 × {`subject` ≤ 40, `percentage` 0–100 with at most 1 decimal, `grade` ≤ 4 or `null`}], `released_at`, `released_by` |
| `results.withdraw` | learner + term | `learner_ref`, `term_ref` |
| `fees.summary` | learner + period | `learner_ref`, `period` {`ref`, `label`, `sort_key`}, `currency` (ISO 4217, e.g. `USD`), `billed_minor`, `paid_minor`, `balance_minor` (integers in cents; ESMS's finance service works them out; negative balance = credit), `as_of` |
| `fees.withdraw` | learner + period | `learner_ref`, `period_ref` |
| `attendance.day` | learner + date | `learner_ref`, `date` (YYYY-MM-DD), `status` (`present` \| `absent` \| `late` \| `excused`). Sent only from **completed and locked** sessions; one status per learner per day (rule: **Q8**) |
| `attendance.withdraw` | learner + date | `learner_ref`, `date` |
| `receipt.issued` (v1.3) | learner + receipt | see v1.3 #5 |
| `receipt.withdraw` (v1.3) | learner + receipt | `learner_ref`, `receipt_number` |

**Order of dependencies:** a `link.upsert` naming a guardian or learner EDUBOT has never received
is invalid (`422 unknown_reference`). ESMS sends `guardian.upsert`/`learner.upsert` first; its
outbox order guarantees this.

### Which ESMS actions create events (Stage B builds these)

| ESMS action | Events written in the same transaction |
|---|---|
| Guardian created/edited (phone, status, consent) | `guardian.upsert` |
| Guardian deleted | `guardian.remove` |
| Learner created/edited/withdrawn, class change, campus transfer | `learner.upsert` |
| Guardian linked to learner, relationship or permission changed | `link.upsert` (+ `guardian.upsert`/`learner.upsert` if not yet sent) |
| Link deleted | `link.remove` |
| "Release to parents" for a class and term | one `results.release` per learner |
| "Withdraw release" | one `results.withdraw` per learner |
| Obligation created/changed, payment allocated/reversed (if Q1 = automatic) or fees released (if Q1 = per term) | `fees.summary` for that learner and period |
| Attendance session completed and locked | `attendance.day` per learner in it |
| Locked session corrected through ESMS's audited correction | `attendance.day` (new status) or `attendance.withdraw` |

## 6. Ordering, duplicates and retries

- **Idempotency:** EDUBOT keeps each accepted `Idempotency-Key` with a hash of its body for **8 days**
  (ESMS retries for up to 7). The same key with the same body returns the **original response**.
  The same key with a different body returns `409 idempotency_conflict`. Rejected requests (401, 403,
  413, 422) do not use up the key.
- **Superseded events:** EDUBOT keeps, per subject (table above), the highest `sequence` applied.
  An event with a lower or equal sequence is acknowledged, but **not applied**, and reported in the
  response as `superseded`. So a late retry can never undo a newer change.
- **What ESMS does with each response:**

| Response | Meaning | ESMS action |
|---|---|---|
| `200` | Applied (some may be `superseded`) | Mark the outbox rows delivered. Only `200` counts as delivered. |
| `401` | Signature, key or clock problem | Stop sending; "needs attention" (check the clock and secret). |
| `403 real_data_not_permitted` | Non-demo data while the gate is closed | "Needs attention"; don't retry. |
| `409 idempotency_conflict` | A bug: the key was reused for different content | "Needs attention"; don't retry. |
| `413`, `422` | Too large or invalid; nothing applied | "Needs attention" with the per-event details; don't retry. Later events for **other** subjects may go in a new batch. |
| `429`, `5xx`, timeout, no network | Not applied | Retry the same request (same key) after 1, 2, 5, 15, 30 then 60 minutes, for up to 7 days, then "needs attention". |

- **Cold start:** EDUBOT on a sleeping host can take about a minute to answer. ESMS uses a 90-second
  timeout and treats a timeout as "retry".

## 7. Nightly full sync (`POST /snapshots`)

This catches anything missed, such as a deletion made while ESMS was offline. Once a night, ESMS
sends the **complete** current list of guardian–learner links with permissions, in parts:

```json
{ "snapshot_id": "snap-20270120", "part": 1, "parts": 3, "as_of_sequence": 1041,
  "links": [ { "guardian_ref": "g:12", "learner_ref": "s:41", "relationship": "mother",
               "permissions": { "results": true, "fees": true, "attendance": false } } ] }
```

- Up to **1,000 links per part**. Parts are held for 1 hour; a snapshot whose parts don't all arrive
  is discarded (`GET /status` shows it as incomplete).
- When the last part arrives, EDUBOT switches off every ESMS-owned link that isn't in the snapshot
  and wasn't changed by an event with a sequence above `as_of_sequence`. It also corrects any
  permission that differs. Links that are in the snapshot but unknown to EDUBOT are reported back as
  `unknown`; ESMS then re-sends their `guardian.upsert`/`learner.upsert`/`link.upsert` events.
- The response lists the counts (unchanged / corrected / switched off / unknown) and never names anyone.

## 8. Issuing a WhatsApp code (`POST /guardians/{guardian_ref}/codes`)

Called when staff click **"Issue WhatsApp code"** in ESMS (plan D6). Body:
`{ "issued_by": "u:7" }`. EDUBOT uses its existing Phase 3 code service, so the rules are unchanged:
6 digits, HMAC-hashed, 72 hours, 5 tries, and a new code cancels the old one.

- `200` → `{ "code": "482917", "expires_at": "…" }`, sent with `Cache-Control: no-store`.
  ESMS shows or prints it once, **never stores or logs it**, and keeps only "code issued by u:7 at …" in its audit log.
- Refused with `409 not_eligible` when the guardian is unknown, not `active`, or has no link with at
  least one permission on. The message says which, without personal data.
- A code request is never retried automatically: a retry would cancel the code just shown. If it
  fails, staff click again.

## 9. Back-channel (`GET /feedback?after=<cursor>`)

EDUBOT can't call into the school, so ESMS polls this, about every 5 minutes, together with sending.
It returns up to 200 items after the cursor, oldest first, kept for 30 days:

| Type | `data` | ESMS action |
|---|---|---|
| `consent.changed` | `guardian_ref`, `scope` (`student_services` \| `notifications`), `status` (`granted` \| `withdrawn`), `at` | Record it, so ESMS and EDUBOT agree (plan reconciliation D7) |
| `guardian.verified` | `guardian_ref`, `at`, `valid_until` | Show "WhatsApp verified until …" on the guardian |
| `guardian.held` | `guardian_ref`, `learner_ref` (string, or `null` for the whole guardian), `held` (`true` placed / `false` lifted), `at` | Record it append-only; show "On hold in EDUBOT" on the guardian or link. Don't offer "Issue WhatsApp code" while a guardian hold is on |
| `notification.failed` | *(Stage C; its fields are defined in Stage C's contract revision)* | |

ESMS stores the returned `next_cursor` and sends it next time.

## 10. Status (`GET /status`)

Returns `{ "enabled": true, "real_data_allowed": false, "data_epoch": "3f2a…(32 hex)", "last_sequence": 1041,
"last_snapshot": { "id", "completed_at", "complete", "switched_off" }, "server_time": "…" }`. ESMS shows
this on its integration settings screen, uses `server_time` to warn when the PC clock is off, and
uses `data_epoch` with `last_sequence` for the recovery rule (v1.2 #1). ESMS checks status at start-up,
before each nightly snapshot, and whenever a batch gets `422 unknown_reference`.

## 11. Errors

All errors use the same shape as the ESMS API:

```json
{ "error": { "code": "invalid_event", "message": "One or more events are invalid; nothing was applied.",
             "details": [ { "index": 3, "field": "data.permissions.fees", "problem": "required" } ] } }
```

| HTTP | `code` |
|---|---|
| 400 | `malformed_json`, `missing_header` |
| 401 | `unknown_key`, `stale_timestamp`, `bad_signature` |
| 403 | `real_data_not_permitted`, `https_required` |
| 404 | `not_found` (unknown route) |
| 409 | `idempotency_conflict`, `not_eligible` |
| 413 | `payload_too_large` |
| 422 | `invalid_event`, `unknown_reference`, `invalid_snapshot` |
| 429 | `rate_limited` (60 requests a minute; `Retry-After` header) |
| 503 | `integration_disabled` |

Messages and details never contain phone numbers, names, records or codes. They contain only
indexes, field paths and references.

## 12. Validation rules (both sides)

| Field | Rule |
|---|---|
| `*_ref` | `^g:[1-9]\d{0,9}$` (and `s:`, `c:`, `t:`, `u:`); `p:` is `^p:[A-Za-z0-9 _-]{1,40}$` |
| `phone_e164` | `^\+(?!999)[1-9]\d{7,14}$` (ESMS normalises local `07…` numbers to `+2637…` before sending) |
| `first_name`, `class_name`, `subject`, `label` | Trimmed, 1–40 characters, no control characters |
| `sort_key` | `^\d{4}-[0-9A-Za-z]{1,10}$` (used to choose the "latest" term or period) |
| `percentage` | 0–100, at most 1 decimal place |
| `grade` | 1–4 characters or `null` |
| `billed_minor`, `paid_minor` | Integers 0 to 100,000,000 |
| `balance_minor` | Integer, \|value\| ≤ 100,000,000 (negative = credit) |
| Timestamps | RFC 3339 UTC (`Z`); `date` is `YYYY-MM-DD` |
| Unknown fields | Rejected (`422`), so a mistake can't silently send extra personal data |

## 13. Stage A acceptance tests (to be built against this contract)

- A wrong signature, unknown key, timestamp 6 minutes old or a changed body: `401`, nothing written.
- Same key and body twice: the same response, applied once. Same key with a different body: `409`.
- A batch with one invalid event: `422` with its index; none of the batch applied.
- Non-demo person while the gate is closed: `403`, nothing applied.
- Events out of order (sequence 10 after 12 for the same link): 10 is `superseded`; the permissions from 12 remain.
- `link.upsert` without all three permissions: `422`.
- The snapshot removes a link that no event mentioned → the parent's next WhatsApp message is refused.
- `results.withdraw` → the parent sees "not published yet" and nothing else.
- Code issue: returns the code once, only the hash is stored, and refuses a guardian with no permissions.
- `stop records` on WhatsApp → `consent.changed` appears in `/feedback`.
- After a full run, no phone, name, mark, balance or code appears in EDUBOT's log.

## 14. Open questions this contract depends on

Q1–Q7 are in the plan. Two more came out of the contract:

| # | Question |
|---|---|
| Q8 | Attendance: ESMS registers can have more than one session per day (`session_key`). Which session decides the day's status shown to parents (e.g. the morning register), or "absent if absent from any"? |
| Q9 | Term results: ESMS stores marks per assessment (with `max_mark`). How does the school turn them into one term percentage and grade per subject (e.g. the end-of-term exam only, or a weighted average)? ESMS computes it; EDUBOT only displays it. |
