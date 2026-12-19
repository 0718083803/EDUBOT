# Plan: demo-only trial on real WhatsApp

**Status: approved 2026-12-19. Part 1 built (tests: tests/demo-trial.test.ts). Setup guide: [demo-trial-setup.md](demo-trial-setup.md).**

**Goal:** up to 5 testers use **real WhatsApp on their own phones** to check "my child's results" for
**made-up learners**, with marks entered in ESMS (desktop or Android) on the **rehearsal copy**.

**Agreement:** the school has given the go-ahead for the project and this trial, and the testers
agree to their own phone numbers being used (confirmed by the project owner, 2026-12-19).
- For this trial, that go-ahead is recorded as `DEMO_TRIAL_REF`.
- Real learners still need the signed approval letter and the security review (go-live pack). Both
  EDUBOT and ESMS keep refusing real people during the trial.

## How it fits together
```
Testers' phones (real WhatsApp)
      ⇅  Meta's free TEST number (before business verification)
EDUBOT trial service on Render (https, separate from the live bot)
      ⇅  signed HTTPS (contract v1.2)
ESMS rehearsal copy on this PC (desktop app + sender; Android app optional)
```

## Part 1: EDUBOT changes (code, tests)
1. **New setting `DEMO_TRIAL_REF`** (the school's go-ahead for the trial).
   - In production, student services start with **either** `STUDENT_DATA_APPROVAL_REF` **or** `DEMO_TRIAL_REF`.
   - Without both approval references, EDUBOT is in **demo-only mode**.
2. **Demo-only everywhere**, not just at ESMS's door. In demo-only mode:
   - The record check (`canView`) refuses any guardian or learner not marked demo. This also covers
     people added by hand, which today aren't checked.
   - The staff command `npm run guardians` can't add real people: anything it adds is marked demo
     and labelled as trial data.
   - ESMS events for non-demo people keep getting 403, as they do now.
   - `/status` and the start-up log say "demo-only trial".
3. **The PC "linked" mode still refuses records** (unchanged). The trial uses Meta's test number only.
4. **Tests:**
   - The configuration accepts the trial setting and refuses everything else as before.
   - In demo-only mode, a non-demo guardian or learner is refused, even if inserted directly.
   - The staff command can't add a real person.
   - Two-families isolation and code checks re-run in demo-only mode.
   - The full suite passes.

## Part 2: Render (you, with my step-by-step guide)
- A **second, separate free web service**, `edubot-trial`, from the same GitHub repository.
  - The live FAQ bot isn't touched.
  - The trial service is deleted when the trial ends.
- Settings:
  - `WHATSAPP_PROVIDER=meta` with the **test number's** Phone Number ID, token, app secret and verify token;
  - `STUDENT_SERVICES_ENABLED=true`, `ESMS_INTEGRATION_ENABLED=true`;
  - a **new** `ESMS_KEYS`, a new `PHONE_HASH_SECRET`, and `DEMO_TRIAL_REF`;
  - `TESTER_NUMBERS` empty.
- **Free-plan limit:** a restart or redeploy wipes the trial database. ESMS notices (`data_epoch`) and
  re-sends everything, but testers then need a new code. UptimeRobot (approved) keeps the service
  awake to reduce this. Stage P removes it.

## Part 3: Meta (you, with my guide)
- In the Meta app → WhatsApp → **API Setup**: use the **test number** and add the testers' phones as
  **recipients** (Meta allows up to 5; each tester confirms with a code Meta sends them).
- Point the webhook at `https://<edubot-trial>.onrender.com/webhook`.
- **Token:** Meta's temporary token lasts about 24 hours. We'll check whether your account can create
  a longer-lasting one before verification. If not, the token is renewed each test day.
- **First:** revoke the access token that was pasted into chat earlier.

## Part 4: ESMS rehearsal copy (I set up; you use)
- I rebuild the rehearsal with the testers' WhatsApp numbers as the made-up parents' numbers (up to 5
  families), still marked demo, pointing at the trial service with the new key.
- The local HTTPS relay isn't needed: Render has a real certificate.
- The sender runs on this PC while you test. The desktop app's **Issue WhatsApp code** goes straight to Render.
- **Android (optional):** pair the teacher app with the rehearsal copy's sync server. Marks saved from
  the phone are released in ESMS as usual.

## Trial script (for you and the testers)
1. You enter marks and release them, then issue each tester's code (read it to them, or print the slip).
2. The tester sends **hi** to the test number on WhatsApp, then *my child's results*, the code, and **YES**.
3. They should see only their made-up child's marks.
4. Then try: a mark change and release again; untick results; "stop records"; a code typed from the wrong phone.
5. The testers report anything confusing (a short form, as in `usability-test-script.md`).

## Privacy during the trial
- The testers' phone numbers are stored in the rehearsal ESMS copy and the trial EDUBOT database only.
  Logs hold coded (hashed) numbers, never the numbers themselves.
- At the end: delete the Render trial service, delete the rehearsal folder, and remove the testers
  from Meta's recipient list.

## Out of scope
Real learners, the official WhatsApp number, notifications (Stage C), Stage P.

## Order of work after approval
1. Part 1 (code and tests), then commit and push.
2. Guides for Parts 2 and 3. You do the Render and Meta steps; I check `/health` and `/status`.
3. Part 4. A dry run with your own phone first, then the testers.
