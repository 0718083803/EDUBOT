# Plan: Stage D, ESMS and EDUBOT together end to end (local, synthetic)

**Status: DRAFT, for approval. Nothing has been run yet.**

## What changes from the integration plan
The plan's Stage D ([esms-integration-plan.md](esms-integration-plan.md)) includes notifications and
a run on Render. Neither is possible yet:
- **Notifications** are Stage C, which isn't built (and needs Meta-approved templates).
- **Render:** student services in production need `STUDENT_DATA_APPROVAL_REF`. Render's free plan
  also loses its database on restart. Stage P (Q5) comes first.

So this Stage D covers **everything built so far, on this PC only**. The notification and Render
parts become **Stage D2**, after Stages P and C.

## Set-up (nothing installed, nothing deployed)
- **EDUBOT:** runs locally (`npm run dev`) on a throwaway SQLite database in the scratchpad, with
  `PROVIDER=simulator`, `STUDENT_SERVICES_ENABLED=true`, `ESMS_INTEGRATION_ENABLED=true` and a
  **throwaway signing key**, generated for the test and deleted afterwards. Never committed or printed.
- **ESMS:** a **copy** of its demo database in the scratchpad (never the real one), with the
  integration switched on, pointing to `http://127.0.0.1:<port>`.
  - ESMS requires `https://` for EDUBOT, so a local test-only allowance for `127.0.0.1` is needed. If
    ESMS has none, I'll ask before adding one; it would be a small ESMS change, tested and committed separately.
  - The sender is driven from a test script calling ESMS's own services, so the desktop window isn't needed.
- **Data:** ESMS demo people only (`is_demo = 1`, numbers `+26377000xxxx`). Real-data switches stay off on both sides.

## Scenarios (each checked on both sides)
1. **Register:** in ESMS, confirm a demo guardian's WhatsApp number, record consent, link to a
   learner, turn on results and attendance. Sent → EDUBOT shows the guardian as `pending`.
2. **Code:** "Issue WhatsApp code" in ESMS → EDUBOT makes it. The parent types it in the simulator → verified.
   ESMS's feedback poll shows "WhatsApp verified".
3. **Consent:** the parent replies YES → ESMS shows "agreed". "stop records" → ESMS shows withdrawn.
4. **Records:** results, attendance and fees stay **off** in ESMS (Q1, Q8, Q9), so the parent is told
   none is published yet. Then, **in the test database only**, a test switches releasing on with a
   placeholder rule to prove the pipe works end to end. The school's real rule is still not chosen,
   and the placeholder never ships.
5. **Permissions:** turn fees off in ESMS → the parent loses fees at once. Turn it back on → it returns.
6. **Emergency hold:** `npm run guardians -- hold` in EDUBOT → the parent sees nothing. A re-send and
   the nightly snapshot from ESMS don't lift it, and ESMS shows "On hold in EDUBOT" and can't issue a
   code. `unhold` → access returns.
7. **Removal:** unlink, then remove the learner in ESMS → the records are gone in EDUBOT.
8. **Failures:** stop EDUBOT while ESMS has changes queued → they wait and retry, then arrive in
   order after the restart. Wrong key → 401, and sending pauses with "needs attention".
9. **Data loss (A2):** delete EDUBOT's database and restart → the new `data_epoch` is seen, and ESMS
   re-sends everything, so the parent must verify again.
10. **Real-data gate:** a non-demo guardian is never queued by ESMS. A forced send is refused by EDUBOT (403).
11. **Privacy:** after the run, search both sides' logs and both databases for the demo phone numbers,
    names and the issued code. None may appear in logs, and no code may appear in either database.

## Outputs
- A repeatable script (`scripts/e2e-esms.mts` in EDUBOT, plus a small Python driver run from the
  scratchpad against the ESMS copy) and a short report `docs/stage-d-report.md` with what passed,
  what failed and what wasn't tested.
- Problems found are listed, not fixed in passing. Any fix needs its own OK.

## Not in Stage D
Real data, Render, notifications (C), Postgres (P), changes to either system beyond the possible
local-HTTP test allowance above.
