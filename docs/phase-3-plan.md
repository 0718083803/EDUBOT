# Phase 3 plan: student services (synthetic data only)

**Status: PROPOSED, waiting for approval.** Nothing below is built yet.

## Goal

A parent or guardian, verified by the school, can ask on WhatsApp for **their own child's**
published results, fee balance and attendance. Nobody can see another family's records.
Built and tested with **made-up (synthetic) learners only**. Real records need a separate,
written approval from an authorised school representative and the Phase 6 security review.

## In scope

1. Guardian verification over WhatsApp (number registered by the school + one-time code).
2. Results, fee balance and attendance replies, per child, per permission.
3. Verification and code expiry, failed-attempt limits and lockout.
4. A staff command on the PC (`npm run guardians`) to register guardians, link them to
   learners with permissions, issue and revoke codes, until the Phase 4 dashboard replaces it.
5. A record of every look-up and every verification attempt (no record content in it).
6. Consent before the first record is shown, and a way to withdraw it.
7. A synthetic data set and a seeding command.
8. Privacy page and in-chat privacy text updated.

## Not in scope

Real student data · learners using it themselves · the dashboard (Phase 4) · payments ·
announcements (Phase 5) · the PC WhatsApp link (student services refuse to run on it).

## Decisions (recommended; change any before approving)

| # | Decision | Recommendation | Why |
|---|---|---|---|
| D1 | How a guardian proves who they are | **Two things together:** the WhatsApp number must match the guardian record the school registered, **and** a 6-digit one-time code the school office gives the parent in person, on paper or by phone call. The bot never sends the code. | A code alone can be shared; a number alone can be borrowed. Admission number + date of birth is easy to guess or find out. |
| D2 | Code rules | Stored only as a keyed hash (HMAC), valid **72 hours**, **5 wrong tries** and it's locked; the office issues a new one. Issuing a new code cancels the old one. | Limits guessing: 5 tries out of 1,000,000 codes. |
| D3 | How long verification lasts | **90 days**, then the guardian re-verifies with a new code. Revoking a guardian or a permission takes effect on the next message. | Phones change hands; access shouldn't last for ever. |
| D4 | Sessions | Never used as proof. **Every** record request re-checks: guardian verified and in date, permission for that learner and that record type active, record published. | Rule already in the architecture. |
| D5 | Several children | The guardian sees only their own linked children, by **first name and class**, and picks one by number. | Least information needed. |
| D6 | What's shown | **Results:** latest published term, subject and score/grade. **Fees:** latest published term, billed, paid, balance. **Attendance:** last 30 days, counts plus dates absent. Only rows with `published = 1`. Admission numbers are masked (e.g. `••••23`). | The school controls what's visible by publishing. |
| D7 | Consent | Before the first record is shown, one message explains what is shown and that it travels through WhatsApp; the guardian replies **YES**. Stored in `consent_records`. Typing **stop records** withdraws it. | Data protection law; children's data. |
| D8 | Switch | `STUDENT_SERVICES_ENABLED=false` by default. Refused at start-up on the PC WhatsApp link (it can't always see the sender's real number). In production it also requires `STUDENT_DATA_APPROVAL_REF` (who approved real data, when). | Nothing can be switched on by accident. |
| D9 | Logs | Record content, names and admission numbers are never passed to the logger. Tests check the real log output after full conversations. Codes are already redacted. | Same rule as all phases. |
| D10 | Access record | New table `record_access_log`: guardian id, learner id, record type, outcome (shown / denied / not published), time. **IDs only, no content.** Kept 1 year. Verification attempts recorded the same way (never the code). | The school can see who looked at what. |
| D11 | Unregistered numbers | "This WhatsApp number isn't registered for student services. Please contact the school office on 0773 862 048." Same message whatever the reason. | Says nothing about any learner. |
| D12 | Unanswered record and teaching | Messages in the student-services flow (codes, YES, child choices) are **never** saved to the unanswered record or used for teaching. | Keeps codes and children's details out of those lists. |
| D13 | Staff actions before Phase 4 | `npm run guardians` on the PC: add guardian, link learner and permissions, issue code (shown once on screen), revoke, list. Each action goes to `audit_log` with the staff member's name typed at start. | Works now; replaced by the dashboard later. |

## How a conversation will go (synthetic example)

```
Parent:  I want to see my child's results
Bot:     To protect learners' information, please type the 6-digit code the school office gave you.
Parent:  4 8 2 9 1 7
Bot:     Thank you, you're verified for 90 days.
         Before I show records: they come from the school and travel through WhatsApp. Reply YES to continue.
Parent:  yes
Bot:     Which child?  1. Tariro (Form 2B)   2. Kuda (Grade 4)
Parent:  1
Bot:     Tariro, Form 2B, Term 3 2026 results: English 72 (B), Maths 65 (C)…
         Reply *fees* or *attendance* for Tariro, or *menu*.
```

## Code changes (summary)

| File | Change |
|---|---|
| `src/db/migrations/006_student_services.sql` | `record_access_log`; settings `verification_code_ttl_minutes` → 4320 (72 h), `verification_valid_days` 90, `access_log_retention_days` 365 |
| `src/students/verification.ts` (new) | Issue / check / revoke codes (HMAC, expiry, attempts, lockout) |
| `src/students/access.ts` (new) | The single place that decides "may this phone see this record now?" |
| `src/students/records.ts` (new) | Read published results / fees / attendance; format within WhatsApp limits |
| `src/bot/flows/students.ts` (new) | Verify → consent → choose child → record replies; replaces "coming soon" when enabled |
| `src/bot/router.ts`, `session.ts` | Route student requests; session keeps only the step and the chosen child id (never record content or codes) |
| `src/students/cli.ts` (new) + `npm run guardians` | Staff command (D13) |
| `src/students/seed.ts` + `npm run seed:synthetic` | Made-up learners and guardians; **refuses in production** and on the PC WhatsApp database |
| `src/config.ts` | D8 switches and their start-up checks |
| `src/db/retention.ts` | Purge `record_access_log` after 365 days; expired codes |
| `src/routes/privacy.ts`, `flows/info.ts` | Privacy text for student services |
| Docs | `docs/student-services.md` (how staff register parents and issue codes), architecture, README |

## Tests (all with synthetic data)

- A guardian sees only their own linked children; another family's learner id is refused, even if typed or tapped from an old message.
- Wrong code ×5 → locked; expired code refused; reissue cancels the old code; verification expires after 90 days.
- Permission off for fees → fees refused while results still work; revoke takes effect on the next message.
- Unpublished records never shown.
- Consent required before any record; "stop records" withdraws it.
- Unregistered number gets the single generic message.
- Switch off → "coming soon" as today; linked provider + switch on → start-up refused; production without approval reference → refused.
- Logs after full conversations contain no names, admission numbers, scores, balances or codes.
- Codes and student-flow messages never reach the unanswered record or teaching.
- Every look-up writes one `record_access_log` row; no content in it.
- Replies stay within WhatsApp limits (long result lists split).
- Seeder refuses production and the WhatsApp database.

## Done when

`npm run build`, `npm test` (all old and new tests), `npm run migrate` twice, `npm run seed:synthetic`,
then in the **simulator**: verify a synthetic guardian, see results / fees / attendance for each child,
fail the code 5 times, try another family's learner, withdraw consent. The dev log shows no
personal data. Final report: files, tests run, limitations, and confirmation that only Phase 3 was built.
