# Plan: Q1 fees, automatic with office control (ESMS change)

**Status: approved and built in ESMS 2026-12-19.**

**School's decision (Q1), as reported by the project owner on 2026-12-19:** fee balances update on WhatsApp
automatically, **and** the office can still release or withdraw a term. The written reference is still to
be supplied; ESMS won't switch the rule on without it.
**Q8:** the morning register decides the day. ESMS already supports this; no change needed.

Parents only ever see a balance when they ask the bot. EDUBOT needs **no change**.

## What ESMS does today
- **Automatic:** every fee or payment change re-sends that learner's balances for **all** terms. The
  *Release fees* and *Withdraw fees* buttons are switched off.
- **Per term:** balances go only when staff click *Release fees* for a term; *Withdraw* removes them.

## The change (ESMS only)
1. **Automatic keeps the buttons on.**
   - *Release fees* for a term sends every learner's current balance for that term now. This is useful after
     a bulk import, or to undo a withdrawal.
   - *Withdraw fees* for a term removes that term from WhatsApp **and keeps it withheld**. Automatic
     updates skip that term until staff release it again. Without this, the next payment would quietly
     bring it back.
2. **Uses the existing `fee_releases` record.** A term is withheld while its latest row is withdrawn. No
   database migration.
3. **Screen wording:** the rule reads "Automatically after every fee or payment change; staff can still
   release or withdraw a term". The buttons explain what they do in automatic mode.
4. **Audit:** release, withdraw and the automatic skips of a withheld term are recorded, as now.

## Tests (ESMS, pytest)
- Automatic: a payment sends that learner's balances; a withdrawn term is skipped and its balance isn't
  sent; *Release* for that term sends it again and automatic resumes.
- Withdraw sends `fees.withdraw` only for terms that were shared.
- Per term: behaves exactly as now.
- The full ESMS suite passes.

## Not in this plan
- PDF report cards and teacher comments (separate stage, after your template).
- Real families' data (still needs the signed approval letter and the security review).
- Setting the rule in your real ESMS. **You** do that under **WhatsApp (EDUBOT)** with the school's reference.

## After approval
1. Build and test in ESMS, then commit to ESMS's local git.
2. Apply it in the trial copy (switch fees to automatic) so the testers can try it.
3. Report back.
