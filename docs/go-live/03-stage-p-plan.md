# Plan: Stage P, a permanent database for EDUBOT

**Status: Q5 decided 2026-12-19: Option B (SQLite on a Render persistent disk) for the pilot.
Nothing is built yet.**

## Why
Render's free plan has **no permanent disk**: every restart or redeploy wipes EDUBOT's database.
Today that only resets demo data. With real families it would:
- lose every parent's verification (all would need new codes);
- lose consent records, emergency holds and the access log (a 1-year record of who saw what).

The data-loss recovery (`data_epoch`) only rebuilds what ESMS holds. It can't bring back holds,
consent history or the access log, so a permanent database is required before real data.

## The decision (Q5)
| | **A. Managed PostgreSQL** (recommended earlier) | **B. SQLite on a Render persistent disk** |
|---|---|---|
| What changes | EDUBOT's data layer moves to Postgres | EDUBOT stays exactly as tested; the database file lives on a disk that survives restarts |
| Code work | **Large.** About 140 SQL statements in 21 files, all written for SQLite's synchronous transactions, become asynchronous with the same all-or-nothing guarantees; SQL differences; every test run against both databases | **Small.** Point `DATABASE_PATH` at the disk, add a scheduled backup copy, and test restart and restore |
| Backups | Provided by Render (daily) | Ours: a nightly copy using the existing `src/db/backup.ts`, kept off the server |
| Limits | Can run more than one server later | One server only (fine for one school) |
| Cost | A paid database plan **plus** a paid web service | A paid web service (a disk needs a paid plan) plus the disk |
| New software | A Postgres driver (`pg`): a new dependency, needs your OK | None |
| Time to go-live | Longest | Shortest |

Check Render's current prices for both before choosing; I haven't assumed any.

**My updated recommendation: B for the pilot, then A if EDUBOT grows.** The pilot needs records that
survive restarts and a tested restore, and B gives that without rewriting code that is already tested
(508 tests and the Stage D runs). The existing rule that all SQL stays in the data layer keeps a
later move to Postgres possible. If the school prefers a managed database from the start, choose A.

## Option B: work plan (if chosen)
1. **Render:** move EDUBOT to a paid plan with a persistent disk mounted at, say, `/var/data`, and set
   `DATABASE_PATH=/var/data/edubot.db`. This is your step in Render; I'll write the exact clicks.
2. **Start-up check:** in production, EDUBOT refuses to start with student services on unless the
   database is on the persistent path (so a misconfiguration can't silently use a wiped disk).
3. **Backups:** a nightly online backup (SQLite's safe backup, already in `src/db/backup.ts`) to a
   second file on the disk, plus a weekly copy off the server to a place you approve. The helper keeps
   14 copies today; raise it to 30 if the school wants a month.
4. **Restore drill:** restore a backup into a separate database, run the integrity check, and compare row counts.
5. **Tests:**
   - restart and redeploy keep the data (verification, holds, consent, access log);
   - the backup and restore round-trip;
   - the start-up refusal when the disk path is wrong.
6. **Docs:** `deploying-render.md` updated; restore steps in `docs/go-live/`.

## Option A: work plan (if chosen)
1. Data-layer interface for every query, so each SQLite and Postgres call is behind one module.
2. An async pipeline: dedupe → session → route → save in one Postgres transaction, with no transaction
   held open while sending to WhatsApp (the same rule as today).
3. Postgres migrations equal to 001–008, with the same constraints and checks.
4. Every test run against both SQLite (development) and a local Postgres.
5. Render Postgres set up with daily backups; restore drill; production switches to Postgres.

## Not in Stage P
Notifications (Stage C), real data (gated by documents 1 and 2), changes to ESMS.
