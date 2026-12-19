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

## Extra: two families (same day)
`scripts/stage-d/two_families.py`, demo copy only, with one fresh EDUBOT database.
**Parent A** (guardian 1, child learner 1 = 72), **Parent B** (guardian 3, children learners 2 = 58 and
3 = 91), and **guardian 2** (shares learner 1, fees only). Placeholder results rule in the copy only.
**18 of 18 checks passed** in the final clean run:

| # | Check | Result |
|---|---|---|
| F0 | Three distinct test numbers; EDUBOT received all three guardians and three learners' results | ✅ |
| F1 | Parent A's code typed from Parent B's phone is refused; each code works only on its own phone | ✅ |
| F2 | Parent A sees their child's 72, and no mark or name of B's children | ✅ |
| F3 | Parent A typing B's child's name, "other child" or "2" never reaches B's children | ✅ |
| F4 | Parent B gets "Which child?" with only their two children, and reaches 58 and 91, never 72 | ✅ |
| F5 | Guardian 2 (fees only, same child as A) does not see results | ✅ |
| F6 | An unregistered number sees nothing | ✅ |
| F7 | ESMS refuses to give Parent B the same WhatsApp number as Parent A | ✅ |
| F8 | Results unticked for Parent A → hidden for A at once; Parent B unaffected | ✅ |

Privacy: the server log contained none of the three codes, the phone numbers or the names. EDUBOT's
database had no code, surname, admission number or guardian name.

On the way: the demo learners are on different campuses and an ESMS term belongs to one campus, so the
script makes one test term per campus. Parent B's script first picked a child by typing a name, but
EDUBOT asks for a number. Fixed to follow the parent's flow; no system change.

**Observation:** after a fallback reply ("I don't currently have confirmed information…"), typing
*other child* on its own isn't recognised; the parent has to ask for results again first. It's a
usability gap, not an access problem. Worth a small fix later.

## Not covered (Stage D2, after Stages P and C)
Notifications (Stage C), Render or any deployment, PostgreSQL (Stage P), real data.

## How to repeat
[scripts/stage-d/README.md](../scripts/stage-d/README.md). The scratch folder, key and test
databases from this run have been deleted.
