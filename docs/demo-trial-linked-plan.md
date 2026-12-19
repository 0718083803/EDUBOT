# Plan: demo-only trial on the PC WhatsApp number (linked mode)

**Status: approved and built 2026-12-19 (tests: tests/demo-trial.test.ts).** An alternative to the Meta test number in
[demo-trial-plan.md](demo-trial-plan.md), because Meta verification is still in progress.

**Goal:** testers message the **PC bot's WhatsApp number** from their own phones. You add them in ESMS
as parents of **made-up learners**, enter marks, and they ask for results.

## The problem to solve first
On linked mode WhatsApp sometimes hides the sender's number behind a private ID (LID). Today EDUBOT then
uses the LID's digits as the sender, **formatted like a phone number**. That's fine for menus, but for
records a LID could, by coincidence, look like a registered parent's number. So records must use
**only a number WhatsApp actually confirmed**.

## EDUBOT changes
1. **Confirmed sender:** each incoming message says whether its number is confirmed:
   - Meta and the simulator: always confirmed;
   - PC mode: confirmed only when the number came from WhatsApp itself (the chat address, its
     alternative address, or WhatsApp's own LID-to-number lookup), never from LID digits.
2. **Records need a confirmed sender.** If not confirmed, EDUBOT refuses records, says
   "I can't confirm your number on this service. Please contact the school office", and logs only the outcome.
   It never guesses and never asks the person to type their number.
3. **Configuration:** PC mode may run student services and the ESMS link **only** when `DEMO_TRIAL_REF` is set
   and real data is **not** allowed. With real-data references set, PC mode is refused as before.
   So real learners can never be shown on the PC number.
4. **Tests:** LID-only senders are refused records (even when the LID digits equal a registered number);
   confirmed senders work; the configuration rules; the full suite.

## Running it (same PC, no Render)
- EDUBOT keeps running on this PC as now (`npm run whatsapp`), with the trial settings added to `.env.whatsapp`
  (you add them; I give you the lines; secrets come from a file, not chat).
- ESMS reaches EDUBOT over the local HTTPS relay, as in the rehearsal you already ran.
- I rebuild the ESMS rehearsal copy with your testers' numbers as parents of made-up learners (marked demo).
- You enter and release marks in ESMS (desktop or Android) and issue each tester's code.

## Limits to accept
- **The PC must stay on** with EDUBOT, the relay and the ESMS sender running while testers use it.
- **WhatsApp ban risk:** linked mode is unofficial; WhatsApp can block the number. Use the spare SIM only.
- Some testers may get "can't confirm your number" if WhatsApp hides it for them. That's the safety rule
  working; their results simply won't show on this number.
- Made-up learners only; EDUBOT and ESMS still refuse real ones.

## Order after approval
1. EDUBOT changes and tests, then commit and push.
2. The `.env.whatsapp` lines and the rehearsal rebuild with your testers' numbers.
3. A dry run with your own phone, then the testers.
