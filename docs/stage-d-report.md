# Stage D report: ESMS ↔ EDUBOT end to end (local, synthetic)

**Date:** 2026-12-19. **Plan:** [esms-stage-d-plan.md](esms-stage-d-plan.md) (approved).
**Versions:** EDUBOT `558bc38` (Stage A.1), ESMS `bc4ff6e` (Stage B + test fix). Contract v1.2.
**Result: all 10 scenarios and the privacy sweep pass. No defect was found in either system.**

## Set-up
- **EDUBOT:** ran locally on `127.0.0.1:3079` (simulator) on a throwaway database, with student
  services and the ESMS integration on. A random signing key was made for this run; it was never
  printed and is now deleted. `STUDENT_DATA_APPROVAL_REF` and `SECURITY_REVIEW_REF` were empty, so
  real data was refused.
- **ESMS:** a **fresh demo database** made by ESMS's own `initialize_database(seed_demo=True)` in a
  scratch folder, driven through ESMS's own services (`IntegrationService`, `IntegrationSender`,
  `AcademicService`, `StudentService`) as a director. The real ESMS database was never opened.
  ESMS's working tree stayed unchanged (`git status` clean).
- **HTTPS:** ESMS only accepts `https://`. Instead of changing ESMS, the driver used ESMS's existing
  `transport` option to forward `https://edubot.e2e.test/…` to the local `http://` EDUBOT. The
  signatures were checked by EDUBOT exactly as in production.
- **Data:** demo guardian 1 (test number `+26377000…`) and their linked demo learner only.

## Results (final run)

| # | Scenario | Checks | Result |
|---|---|---|---|
| — | Set-up: demo guardian, test number, "Test connection" | 3 | ✅ |
| 1 | Register in ESMS → guardian `pending` in EDUBOT, permissions match; parent asked for the code | 4 | ✅ |
| 2 | "Issue WhatsApp code" in ESMS → parent types it → verified; ESMS shows "verified until" | 3 | ✅ |
| 3 | YES → ESMS shows agreed; "stop records" → ESMS shows withdrawn; asked to agree again | 4 | ✅ |
| 4 | Nothing published → parent told so; release refused while Q9 undecided; with a **placeholder rule in the copy only**: release delivered, parent sees "English: 72" | 5 | ✅ |
| 5 | Results switched off in ESMS → gone for the parent; on again → back | 2 | ✅ |
| 6 | `guardians hold` in EDUBOT → parent sees nothing; ESMS re-send **and** nightly snapshot don't lift it; ESMS shows "On hold in EDUBOT" and refuses a code; `unhold` → access back, flag cleared | 6 | ✅ |
| 7 | Learner withdrawn + unlinked in ESMS → `link.remove` and `learner.remove` delivered; parent sees nothing; records deleted in EDUBOT | 3 | ✅ (see note 5) |
| 8 | EDUBOT stopped → change waits with a retry scheduled; restart → delivered, EDUBOT's last sequence = ESMS's highest delivered. Wrong key → 401 → ESMS pauses; correct key + resume → all delivered | 6 | ✅ |
| 9 | EDUBOT database deleted → new `data_epoch` → ESMS shows the reset notice and re-sends everything (guardian and released results rebuilt); parent must verify again | 3 | ✅ |
| 10 | ESMS queues nothing for a non-demo guardian; a forced non-demo send → EDUBOT 403, nothing stored | 3 | ✅ |

## Privacy sweep (after the run)

| Where | Code | Phone | Guardian name | Learner surname / admission no. | Learner first name |
|---|---|---|---|---|---|
| EDUBOT server log | none | none | none | none | none |
| EDUBOT database | none | present (needed) | none | none | present (contract minimum) |
| ESMS integration tables (outbox, audit, WhatsApp status, settings) | none | — | none | none | — |
| ESMS demo copy (whole file) | none | present | present | present | present (ESMS is the record holder) |

**Limit:** the code check in EDUBOT's database covers only the database rebuilt in scenario 9. The
original, which held the hashed code, was deleted by that scenario. Stage A's tests already check
that codes are stored only as HMAC hashes.

## Failures on the way, all in the test harness or my expectations
1. **Feedback (S2/S3) didn't reach ESMS on the first attempt.** The harness made a new sender for
   each pass, and ESMS's **one-sender-at-a-time lock** (by design; stale after 3 minutes) made each
   new one stand down. Fixed in the harness by handing the lock back after each pass. The real app
   keeps one long-running sender. A clean rerun of everything passed.
2. **S4: the demo data has no terms or marks.** The driver now creates a synthetic term, subject,
   assessment and mark through `AcademicService`.
3. **S10: my hand-written test event had wrong fields** (EDUBOT correctly answered 422). Corrected
   to the contract's format → 403, as designed.
4. **S8: the backoff wasn't skipped.** ESMS keeps the retry time on the open batch, and the harness
   only cleared it on the events, so ESMS correctly waited out its 1-minute backoff. Also, one of
   two test changes repeated an existing value, so ESMS correctly queued 1 event, not 2. Both
   expectations corrected; the rerun passed.
5. **S7: I expected EDUBOT to store `withdrawn`.** By design it stores any non-active learner as
   `inactive`. One harness crash (a "→" the console couldn't print, then a wrong column name) needed
   a rerun of the S7 checks.

## Observations for later (no change made)
- **Tiny results message:** with no grading rule (Q9), the parent sees "English: 72" with no grade
  or out-of-100. That's fine for now, but worth deciding together with Q9.
- **Desktop app not driven:** these tests used ESMS's services, not its screens. A short manual
  check of the WhatsApp page in the desktop app is still worth doing.

## Not covered (Stage D2, after Stages P and C)
Notifications (Stage C), Render or any deployment, PostgreSQL (Stage P), real data.

## How to repeat
[scripts/stage-d/README.md](../scripts/stage-d/README.md). The scratch folder, key and test
databases from this run have been deleted.
