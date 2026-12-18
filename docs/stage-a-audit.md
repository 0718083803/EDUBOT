# Stage A audit and contract v1.1 review

**Date:** 2026-12-18. **Commit audited:** `ea0a589` (Stage A: EDUBOT receiving side of the ESMS integration).
**Scope:** EDUBOT only. ESMS was read, not changed. Nothing was committed or deployed, and no real data was used.

> **Update (Stage A.1, same day):** A1–A6 have been fixed in EDUBOT (holds, `data_epoch` + contract
> v1.2, `sync.problem` removed, failed-signature limit, `+999` refused, tests for the four event
> types). School decisions in §6 are still open.

## 1. Verdict

Stage A does what the contract asks, and the security core works: signatures, replay protection,
idempotency, atomic batches, ordering, and the Phase 3 access checks.

There are **two medium findings** that need decisions before Stage B builds on top:
- **A1:** an emergency revocation made in EDUBOT can be silently undone by ESMS.
- **A2:** there is no automatic recovery if EDUBOT loses its database.

There are also **four low findings** and some informational notes. None of them exposes data
today, because the integration is off, demo-only and synthetic.

## 2. What was run independently

| Check | Result |
|---|---|
| Full test suite (`vitest run`) | **488 / 488 passed**, 20 files |
| Typecheck (`tsc --noEmit`) | Clean |
| Build (`npm run build`) | Clean |
| Working tree after commit | Clean, nothing untracked |
| Diff review of `ea0a589` | 25 files, +1,514 / −21, all read (§3) |
| Probe of behaviour not covered by tests | In-memory database, synthetic data (§4) |

## 3. Checklist

| Area | Finding | Evidence |
|---|---|---|
| **12 event types** | All 12 are implemented, and their schemas refuse unknown fields. **8 are covered by automated tests.** `link.remove`, `fees.withdraw`, `attendance.day` and `attendance.withdraw` had **no tests** (finding A6); the probe shows they behave correctly (§4). | `src/esms/schemas.ts`, `src/esms/apply.ts`, probe |
| **Signature validation** | HMAC-SHA256 over method, path and query, timestamp, key and body hash. Constant-time comparison, two keys for rotation, keys of at least 32 bytes are enforced at start-up, and config errors never print values. The contract's test vector matches in Node and Python. | Tests: wrong secret, unknown key, stale timestamp, changed body, missing header, rotation, test vector |
| **Replay protection** | A ±5-minute window plus idempotency keys kept for 8 days. Signed requests are rate-limited at 60 a minute per key, but **failed-signature requests aren't rate-limited** (finding A4). | `auth.ts`, `router.ts` |
| **Idempotency** | Same key and same body gives the stored response, applied once. Same key with a different body gives 409. Rejected requests don't use up the key. Codes are never stored, and repeating a code request gives 409. Lookup and apply run with no `await` in between, so there is no race on a single SQLite process. A multi-instance PostgreSQL setup will need a unique-constraint guard (note for Stage P). | Tests, code review |
| **Atomic batches** | A batch is applied in one transaction together with its idempotency row. An invalid event, an unknown reference, or a real person while the gate is closed all roll back the whole batch. | Tests: 422 with index, `unknown_reference`, 403, counts unchanged |
| **Event ordering** | A sequence number is kept per subject, so an older event is reported as `superseded` and not applied. Sequences inside a batch must increase. | Tests |
| **Verification, consent, permissions** | Phase 3's `canView()` is still the only decision point, and every request re-checks it. Permissions come only from link events, with no defaults. A phone change or a return from suspension means a new code and a new YES. A permission switched off is refused on the next message. Consent is recorded **per guardian**, not per learner (note A9). | Tests, probe |
| **Emergency revocation** | The staff command's `revoke` works immediately, but **ESMS can undo it** (finding A1): a revoked link comes back after the nightly snapshot and re-send, and a revoked guardian is set back to "pending" by the next ESMS guardian update. | Probe §4.2 |
| **Nightly sync** | Waits for all parts, switches off missing links, corrects permissions, reports unknown links, and lets newer events win. **Recovery after EDUBOT data loss isn't covered** (finding A2). | Tests, probe §4.3 |
| **Feedback** | `guardian.verified` and `consent.changed` (granted and withdrawn) are delivered with references only, and the cursor works. **`sync.problem` is in the contract but never sent:** `emitSyncProblem` has no callers (finding A3). | Tests, `grep` |
| **Logs** | Endpoint, status, counts and reason only. Automated tests check the log for phone numbers, names, marks, balances, codes and the secret. The live run's log held no phone, name, mark, balance, reference, signature or key. | `tests/esms.test.ts`, live run |
| **Temporary files, credentials, unfinished code** | No `.env`, database, key or WhatsApp login files are tracked. The only token-like strings are fake ones in tests. There are no TODO or FIXME markers in `src/esms`. The scratch database and the throwaway signing key from the live run were deleted. My older scratch files outside the repo were removed, including a knowledge-base export (`kb.docx`, `kb.md`) from 17 December, which can be rebuilt from `school-content.json`. One unfinished piece: `emitSyncProblem` (A3). | `git ls-files`, `git grep`, scratchpad listing |

## 4. Probe results (synthetic, in-memory)

### 4.1 Event types without tests
| Event | Observed |
|---|---|
| `attendance.day` ×2 | Present 1, Absent 1 shown |
| `attendance.withdraw` | Row removed |
| `fees.withdraw` | Nothing shown afterwards |
| `link.remove` | Results refused (`no_permission`) |

### 4.2 Emergency revocation
| Step | Observed |
|---|---|
| Staff command revokes one learner link | Refused, as expected |
| Nightly snapshot | Reports the link as `unknown`, so ESMS re-sends `link.upsert` |
| After the re-send | **Allowed again** |
| Staff command revokes the whole guardian | Refused (`unregistered`) |
| Next ESMS `guardian.upsert` | Status back to `pending`. Refused until a new code is used, **but ESMS staff can issue one without knowing about the revocation** |

### 4.3 EDUBOT loses its database (free Render restart)
| Step | Observed |
|---|---|
| ESMS sends a new `link.upsert` | `422 unknown_reference`; EDUBOT no longer knows the guardian or learner |
| `/status.last_sequence` | 0, while ESMS has delivered up to 12 |
| Contract rule for this case | **None.** ESMS would keep getting 422s, and parents would lose their verification and consent |

## 5. Findings

| # | Severity | Finding | Proposed fix | Needs |
|---|---|---|---|---|
| **A1** | Medium | An emergency revocation in EDUBOT is overridden by ESMS (next snapshot or guardian update). | An EDUBOT **hold** on a guardian or link. Sync can't lift it; `canView()` refuses while it's on; only staff lift it, with an audit entry. EDUBOT tells ESMS (`guardian.held` in feedback) so the office sees it. | **School decision**, then a small EDUBOT change (A.1) |
| **A2** | Medium | No recovery path when EDUBOT's data is lost. | Contract v1.2: `/status` returns a `data_epoch` (random id created with the database). If it changes, or `last_sequence` is below what ESMS delivered, ESMS **re-sends its full current state** as new events. Parents must verify again, which is another reason for Q5 (durable database). | Advisor approval; EDUBOT A.1 and ESMS Stage B |
| **A3** | Low | `sync.problem` feedback is promised but never sent. | Remove it from the contract (ESMS already gets the 422 at once and records it), or implement it. Recommended: remove. | Advisor approval |
| **A4** | Low | Requests with a bad signature aren't rate-limited (only signed ones are, per key). | Per-address limit on 401s. | A.1 or Phase 6 |
| **A5** | Low | The placeholder number given to removed guardians (`+999…`) passes phone validation. | Refuse `+999` numbers in `phone_e164`. | A.1 |
| **A6** | Low | Four event types have no automated tests. | Add tests (the probe shows correct behaviour). | A.1 |
| A7 | Info | The HTTPS check trusts `X-Forwarded-Proto`, which is correct behind Render only. | Re-check on any other host. | Phase 6 |
| A8 | Info | A guardian back from suspension, or with a changed phone, must verify again. | Confirm with the school (recommended). | School |
| A9 | Info | One WhatsApp YES covers **all** of a guardian's linked learners. | Confirm with the school. | School |
| A10 | Info | ESMS contact consent is stored but not used until notifications (Stage C). | None now. | — |
| A11 | Info | The Stage A commit also contains two Phase 3 fixes (bare "results" starts the flow; a code typed straight away is accepted), both with tests. | Stated for transparency. | — |

**Proposed Stage A.1** (small, EDUBOT only, needs approval): A1 hold, A2 `data_epoch` and
re-send rule, A3 contract clean-up, A4, A5, A6 tests.

## 6. Contract v1.1: every clarification and whether the school must approve it

| # | Clarification | Type | School approval? |
|---|---|---|---|
| 1 | `billed_minor` and `paid_minor` can't be negative | Technical | No |
| 2 | Sequences increase within a batch | Technical | No |
| 3 | **One WhatsApp number = one guardian**; a shared phone is refused (`phone_in_use`) | Policy | **Yes:** if two parents share a phone, the school decides which guardian record carries it. The other parent can't use WhatsApp records from that phone. |
| 4 | **A phone change or a return from suspension** means a new code and a new YES | Policy (security) | **Yes, confirm** (recommended: keep) |
| 5 | Removes and withdrawals of unknown things do nothing | Technical | No |
| 6 | **`learner.remove` deletes that learner's records in EDUBOT**; `guardian.remove` frees the number; ids stay in the access log | Retention | **Yes, confirm** (recommended: keep, as it minimises data) |
| 7 | A repeated code request gives 409, never the code | Technical (security) | No |
| 8 | Snapshot error cases | Technical | No |
| 9 | **Emergency revoke is undone by the next ESMS update** | Policy (safety) | **Yes.** Recommended: replace with the hold in A1 |
| 10 | **Real-data gate** needs `STUDENT_DATA_APPROVAL_REF` **and** `SECURITY_REVIEW_REF` | Governance | **Yes:** who signs the school's approval, and who completes and signs the Phase 6 review |

### Focus areas the advisor asked about
- **Shared guardian phones:** see #3. Common in families. The school must choose a rule, for
  example "the parent who usually handles school matters". Alternatively, a later design could let
  one number act for several guardian records, but that weakens who-saw-what records, so it isn't recommended.
- **Emergency revocation:** see #9 and A1. As built, it's only a stop-gap until the next sync.
- **Real-data gates:** see #10. There are two independent gates today (EDUBOT refuses non-demo
  people; production also refuses student services without the approval reference). Stage B
  adds a third in ESMS (it won't queue non-demo people until its own switch is on).
- **Synchronisation recovery:** missed deletions are covered by the nightly snapshot (links only).
  Missed record withdrawals are covered by the outbox's guaranteed delivery. **Total data loss
  in EDUBOT isn't covered** (A2), and the free Render plan causes exactly that on every restart.
- **Permissions and consent:** permissions default to off, are per learner and per record type,
  and are re-checked on every message. Consent has two layers (contact consent at the office in
  ESMS; the parent's YES on WhatsApp in EDUBOT). The YES is per guardian (A9).
