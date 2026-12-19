# Phase 6 security review: checklist

*To be worked through before any real record is sent. For each line, record the result, the
evidence (test name, screenshot, command output) and who checked it. Anything marked **Fix** must
be fixed and re-checked before sign-off.*

**Review reference:** ______________ (this becomes `SECURITY_REVIEW_REF`)
**Reviewer:** ______________  **Dates:** ______________  **Versions:** EDUBOT `______`, ESMS `______`

## 1. Secrets and accounts
| # | Check | Result / evidence |
|---|---|---|
| 1.1 | **The Meta access token pasted into chat during setup has been revoked**, and a new one issued and stored only in Render's settings | |
| 1.2 | Render settings hold the only copies of: the Meta token, the app secret, the webhook verify token, `PHONE_HASH_SECRET`, `ESMS_KEYS` | |
| 1.3 | `ESMS_KEYS` is new for production (32+ random bytes), not reused from tests or the rehearsal | |
| 1.4 | The ESMS signing secret is stored only by ESMS's Windows protection (DPAPI) on the school PC | |
| 1.5 | `.env`, `.env.whatsapp`, databases and keys are not in GitHub (`git ls-files` check) | |
| 1.6 | GitHub, Render and Meta accounts use strong passwords and two-step sign-in, and only named people have access | |
| 1.7 | ESMS staff accounts: no shared logins; leavers removed; director account protected | |

## 2. Who can see what
| # | Check | Result / evidence |
|---|---|---|
| 2.1 | Two-families test passes against the production build (each number sees only its own learners) | |
| 2.2 | A code works only on the number it was issued for; 5 wrong tries lock it; it expires after 72 h | |
| 2.3 | Unticking a permission, or withdrawing a release, hides the record at once | |
| 2.4 | An emergency hold stops access at once, and nothing from ESMS lifts it | |
| 2.5 | A changed WhatsApp number, or a suspension, means a new code and new agreement | |
| 2.6 | "stop records" withdraws agreement, and ESMS shows it | |
| 2.7 | `TESTER_NUMBERS` is empty on the live service | |
| 2.8 | Records are never offered on the linked (PC) WhatsApp mode (configuration refuses it) | |

## 3. The connection between ESMS and EDUBOT
| # | Check | Result / evidence |
|---|---|---|
| 3.1 | Every ESMS request is signed and checked; replayed or stale (over 5 min) requests are refused | |
| 3.2 | EDUBOT refuses plain HTTP in production. **Fix if hosted anywhere but Render:** the HTTPS check trusts `X-Forwarded-Proto` (audit A7) | |
| 3.3 | Rate limits work: 60 a minute per key, and 429 after repeated bad signatures | |
| 3.4 | Key rotation tried once: add new key, switch ESMS, test, remove old key | |
| 3.5 | The data-loss recovery (new `data_epoch`, full re-send) works on the production database | |

## 4. Meta webhook
| # | Check | Result / evidence |
|---|---|---|
| 4.1 | Webhook requests without a valid Meta signature are refused | |
| 4.2 | Repeated deliveries of the same message are handled once | |

## 5. Logs and stored data
| # | Check | Result / evidence |
|---|---|---|
| 5.1 | Logs contain no phone numbers, message text, codes, names, admission numbers or record contents (search a day of production logs) | |
| 5.2 | Codes are stored only as HMAC hashes; nothing in either database or log holds a plain code | |
| 5.3 | The access log records who saw what (IDs only) and is kept 1 year; message logs per the privacy page | |
| 5.4 | The privacy page matches what is actually kept and for how long | |
| 5.5 | Only the minimum is sent to EDUBOT: first name, class, references, released summaries | |

## 6. Database, backups and recovery (after Stage P)
| # | Check | Result / evidence |
|---|---|---|
| 6.1 | The database survives a restart and a redeploy | |
| 6.2 | A backup is restored to a separate database and checked | |
| 6.3 | The database is reachable only by EDUBOT (no public access) | |

## 7. Software
| # | Check | Result / evidence |
|---|---|---|
| 7.1 | `npm audit` (EDUBOT) and `pip-audit` or similar (ESMS): no unresolved high or critical issues | |
| 7.2 | All automated tests pass on the exact versions going live | |

## 8. When something goes wrong
| # | Check | Result / evidence |
|---|---|---|
| 8.1 | A written one-page plan: who to call, how to hold or switch off (EDUBOT hold, ESMS switches), how to tell affected families | |
| 8.2 | The steps in 8.1 are tried once in the rehearsal | |

## Sign-off
All lines checked, every **Fix** done and re-checked.

Reviewer: ______________________  Date: ____________
For the school: ______________________  Position: ______________________  Date: ____________
