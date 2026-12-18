# Student services (Phase 3)

Parents and guardians can see **their own** child's published results, fee balance and
attendance on WhatsApp. This guide is for school staff and developers.

> ⚠️ **Synthetic data only** until an authorised school representative approves real data in
> writing **and** the Phase 6 security review is done. Until then use `npm run seed:synthetic`.

## How a parent gets access

1. **The office registers the parent** with the WhatsApp number on the school's records and links
   them to their child, choosing what they may see (results / fees / attendance).
2. **The office gives the parent a 6-digit code** in person, on paper, or by a phone call the
   office makes. The bot never sends codes.
3. **The parent types** e.g. *my child's results* and then the code. The code works for 72 hours.
   After 5 wrong tries it locks, and a new code cancels the old one.
4. **The parent agrees** (replies *YES*) to receive records on WhatsApp. This is recorded.
5. **They choose a child** (first name and class only) and see the record. They stay verified for
   90 days. *stop records* withdraws their agreement at any time.

Every request is checked again: still registered, verified within 90 days, agreement given,
permission for that child and that record type, record published. Removing access works on
the parent's next message. A WhatsApp number that isn't registered always gets the same short
message, which says nothing about any learner.

## When the school system (ESMS) is connected

With `ESMS_INTEGRATION_ENABLED=true`, guardians, learners, permissions and released records come
from ESMS ([esms-contract.md](esms-contract.md)). Staff manage them there, and click **"Issue WhatsApp
code"** in ESMS. The staff command below refuses to change ESMS-owned records.

**Emergency stop:** `npm run guardians -- hold --phone … [--adm …] --by "…"` blocks a parent (or one
child for that parent) at once. Nothing coming from ESMS lifts it; only `unhold` does. ESMS is told,
and shows "On hold in EDUBOT". For ESMS records, `revoke` places a hold. Make the lasting change in
ESMS too, then lift the hold if it's still needed.

Parents may type the office's code straight away; they don't have to ask for records first.

## Staff command

Until the Phase 4 dashboard, staff use a command on the PC. Every change is written to the audit
log with the staff name given in `--by`.

```powershell
npm run guardians -- list
npm run guardians -- add-student  --adm EV1234 --name "Tariro Moyo" --class "Form 2B" --by "Mrs Dube"
npm run guardians -- add-guardian --phone +263771234567 --name "Mrs T Moyo" --by "Mrs Dube"
npm run guardians -- link --phone +263771234567 --adm EV1234 --results --fees --attendance --relationship mother --by "Mrs Dube"
npm run guardians -- code --phone +263771234567 --by "Mrs Dube"
npm run guardians -- revoke --phone +263771234567 --adm EV1234 --by "Mrs Dube"   # one child
npm run guardians -- revoke --phone +263771234567 --by "Mrs Dube"                # everything
npm run guardians -- restore --phone +263771234567 --by "Mrs Dube"
npm run guardians -- hold   --phone +263771234567 [--adm EV1234] --by "Mrs Dube"    # emergency stop
npm run guardians -- unhold --phone +263771234567 [--adm EV1234] --by "Mrs Dube"
```

The code is shown **once**. It is stored only as a keyed hash and can't be shown again.

Results, fees and attendance tables are filled later by the Phase 4 dashboard or an import. Only
rows marked `published = 1` are ever shown.

## Trying it with synthetic data (simulator only)

```powershell
npm run seed:synthetic
npm run dev
```

The seeder prints the test numbers and their codes:

| Number | Who | What they can see |
|---|---|---|
| +263770000001 | Parent One | Tariro (Form 2B) and Kuda (Grade 4): everything |
| +263770000002 | Parent Two | Rufaro (Form 5 Sciences): results and attendance, **not** fees; no attendance published |
| any other | — | "not registered" message |

Tariro also has a 2027 term that is **not published**: it must never appear.

The seeder refuses to run in production, on the PC WhatsApp database or with the linked
provider. Set `STUDENT_SERVICES_ENABLED=true` in `.env` for the simulator.

## Switches and safety rules

| Setting | Meaning |
|---|---|
| `STUDENT_SERVICES_ENABLED` | `false` by default. Off: the menu's "My child's records" shows *coming soon*. |
| `STUDENT_DATA_APPROVAL_REF` | **Required in production** when the switch is on: the reference of the school's written approval. |
| Linked (PC) WhatsApp mode | Start-up is **refused** if student services are on. |
| `verification_code_ttl_minutes` | 4320 (72 h) |
| `verification_valid_days` | 90 |
| `access_log_retention_days` | 365 |

## What is stored

- `record_access_log`: guardian id, learner id, record type, outcome and time. Never the record,
  a name, a number or a code. It covers every look-up, refusal, code attempt and consent change, and is kept 1 year.
- `consent_records`: append-only *granted* / *withdrawn* entries.
- `guardian_verifications`: code hashes, attempts and expiry. Unused codes are removed 7 days
  after they expire or are cancelled.
- The conversation session holds only the step and the chosen learner's id, and is **never**
  used as proof of access.
- The application log gets outcome labels only (e.g. `students:shown-results`).
- Student-services messages never go to the unanswered list or tester teaching.
