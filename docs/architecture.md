# EDUBOT architecture

## Purpose

An official EduVest school information service on WhatsApp: school information and FAQs,
secure student services for verified guardians, and consent-based announcements, managed by
school staff without a developer. Menu-driven; no AI in the initial release.

## Layers

```
WhatsApp (Meta Cloud API)          Simulator UI (public/simulator.*)
        │ POST /webhook (raw body)          │ POST /sim/send (JSON)
        ▼                                   ▼
 routes/webhook.ts                   routes/simulator.ts
   provider.parseWebhook()             toIncomingMessage()
        │  200 ack, then process            │
        └──────────────┬────────────────────┘
                       ▼
             bot/pipeline.ts  handleIncoming()
               ┌ one synchronous transaction ─────────────────┐
               │ 1. dedupe (webhook_events)                    │
               │ 2. load session + content snapshot            │
               │ 3. bot/router.ts routeMessage()  (pure)       │
               │ 4. validateOutgoing() each reply              │
               │ 5. save session · inbound metadata log        │
               └ commit ───────────────────────────────────────┘
               6. provider.send() each reply + outbound metadata log
                  (never inside a transaction)
                       ▼
        whatsapp/provider.ts  WhatsAppProvider
          ├─ simulator.ts   (in-memory transcripts)
          └─ metaCloud.ts   (Graph API send, verify-token handshake, X-Hub-Signature-256 check)
                       ▼
             db/ (SQLite via better-sqlite3)
```

Key rule: **there is one message pipeline.** The simulator is just another provider plus an
input route; it does not contain its own bot logic.

## Decisions

| Decision | Reason |
| --- | --- |
| `createApp(deps)` separate from `server.ts` | Tests build the app with an in-memory DB and a captured logger, no network listener |
| Provider interface with `parseWebhook(rawBody, headers)` | Meta's `X-Hub-Signature-256` is an HMAC over the exact raw bytes; the webhook route uses `express.raw()` and no JSON parser runs before it |
| Ack webhook first, process after (`setImmediate`) | Slow processing must not cause Meta to retry; Phase 7 may move this onto a durable queue |
| Dedupe on `webhook_events(provider, event_id)` | Meta can deliver the same event more than once |
| Meta provider checks `X-Hub-Signature-256` before parsing | Unsigned or forged webhooks are rejected (401); events for other numbers on the same WhatsApp account are ignored |
| Retry sends only on 429 / 5xx, never on network errors | A timeout may mean Meta already delivered it; retrying would double the reply |
| Per-phone rate limit (in memory, keyed by phone hash) | Stops a stuck phone or spammer from making EDUBOT send unlimited replies |
| SQLite, WAL, `foreign_keys = ON`, portable SQL | Simple single-instance deployment; plan a PostgreSQL migration if EDUBOT grows to multiple instances/campuses |
| Versioned SQL migrations, one transaction per file | A failed migration leaves no partial schema; reruns are no-ops |
| Full schema in migration 001 | Later phases build on a reviewed data model instead of churning it |
| `updated_at` set by the application, not triggers | Keeps the schema portable to PostgreSQL |
| Immutable event tables have `created_at` only | `consent_records`, `webhook_events`, `message_log`, `audit_log` are append-only |
| `ON DELETE RESTRICT` everywhere | Records are deactivated/revoked, not hard-deleted, preserving history |

## Conversation engine

Text-first (natural-language redesign, after Phase 2): a parent types a question and gets the
answer, a short clarifying question, or an honest "I don't have that". Menus and buttons are
optional shortcuts only. No AI: matching is deterministic and every rule below is explainable.

**Order of handling a typed message** (`bot/router.ts`):
1. Greeting → text welcome (first time) or "Hello again". Reserved words (STOP/START) → notice.
2. `menu` / `topics` → optional topic list. `back`, `help`, `contact` → those screens.
3. Student-record request (results, report, marks, attendance, position, balance **plus** my /
   our / child / son / daughter) → "coming soon". Never searched against FAQs.
4. A clarification is waiting → the reply ("2", "Form 1", "primary") picks one of the offered
   answers, unless it reads as a new question (where/what/how…) with a confident answer elsewhere.
5. Search all FAQs (with the previous topic as context for short follow-ups) →
   answer / clarify / none. "none" + contact words → contact details.
6. A conversation that opens with a question gets one welcome line above the answer.

**Search** (`bot/search.ts`): question and FAQ text both go through normalise → `ALIASES`
(number words, known misspellings, texting shorthand: hw → how, skul → school…) →
`NAME_ALIASES` (names of the same thing confirmed by the school: Campus 1 = main campus = Senior
Campus; Campus 2 = junior campus = ZJC Campus; Campus 3 = Primary Campus) → stopwords → stem
(plurals, -ing) → `SYNONYMS`
(cost/price/tuition → fee, bus/van → transport, address/located → location, start/begin → open);
"how much" also counts as "fee"; family words (child, son, daughter) are ignored. Scores: keyword
phrase +4 (each distinct phrase once); per question word its best match: keyword +3, title +2,
question/topic +1. **Spelling correction** (question only, before scoring): a word of 4+ letters
the content never uses is replaced by the single closest content word (1 letter wrong; 2 for
8+ letters; 4–5 letter words must keep their first letter; a tie between two words changes
nothing; never stopwords or numbers). Remaining typos (≥5 letters, edit distance 1) count half.

**Question kind as tie-breaker** (`rank()`): who / where / when / how much / how many. Only when
the words alone leave a choice, an answer whose question is the same kind may be picked, and
only from those same options: "Who is the principal of campus 1?" → the principal, not the
campus address. It never creates a match.

**Several questions in one message** (`answerSeveral()`): split on ?, !, ;, new lines, ". " and
"and / also / plus"; up to 3 answers in one reply, plus an honest line for parts it can't answer.
A single question that merely contains "and" stays one question.

| Confidence | Rule | Reply |
|---|---|---|
| High | top ≥ 3, **more than** 1.5× the runner-up, and it accounts for **more than half** of the question's content words | The answer |
| Moderate | top ≥ 3 and covers more than half the words, but another answer is within 1.5× | Clarify: every answer ≥ top ÷ 1.5 (max 5), numbered, in content order; kept to the best match's topic when that topic has 2+ of them |
| Low | top < 3, **or** the best match covers half or less of the question's content words | "I don't currently have confirmed information… contact the school on <office phone>" (office only if no phone is set) |

Context: a short follow-up (≤2 content words) that isn't conclusive alone gives FAQs in the
previous answer's topic +3, but only FAQs that already match a word of the question, and context
may only choose among the answers the question alone would offer as a clarification.

- `routeMessage({ message, session, content })` is pure; each reply type lives in `bot/flows/`.
- Replies are built only through `bot/messages.ts`, which shortens text to WhatsApp limits and
  adds the SAMPLE footer centrally when `content_is_sample = 1`.
- After each turn the router records the reply IDs the replies offered (`state.options`).
  **A tap is honoured only if it was offered on the current screen of a live session**
  (`menu` excepted). Expired sessions, old messages, forged IDs and IDs for deactivated
  content get a fresh topic list. Typed numbers count only while a clarification is waiting
  (`state.pending`, FAQ IDs only).
- **Sessions are navigation state only. They must never be treated as proof of identity or used
  to authorize access to student records.** Phase 3 must verify guardians independently on
  every sensitive request.
- If routing or validation throws, the transaction rolls back completely (no session change,
  no dedupe record, no log row), so a redelivery can be processed.

## Content

School information is loaded from `data/content/school-content.json` by `npm run content:load`
(preview with `npm run content:check`, which runs the same load inside a rolled-back transaction)
(`src/content/`). Topics and FAQs are upserted by slug in one transaction; missing ones are
deactivated, not deleted. `"sample": true` files must use placeholder contacts only;
`"sample": false` files are rejected while placeholders remain.

## Learning what to add (Phase 2.5)

- **Unanswered record** (`db/unanswered.ts`, migration 004): text of questions (or parts) the bot
  could not answer, **without any phone number or hash**, numbers and emails removed, deleted
  after 30 days; never logged. `npm run unanswered` groups them, most asked first.
- **Tester teaching** (`bot/teaching.ts`, migration 005, off by default): testers
  (`TESTER_NUMBERS`, or `all` during testing) reply `teach: …` after any reply to a question.
  Stored as a suggestion (redacted question, answer, tester name or short code, never the number);
  **never used until approved**. `npm run suggestions` (`content/suggestions.ts`): approve as a
  new answer, add to the existing answer, or reject; full content validation; live at once;
  warns about duplicates and about "not yet available" sentences. Undecided after 60 days: deleted.
- **Rewording** (`content/reword.ts`): rule-based (no AI) tidy-up and full sentences built from
  the question; never changes names, numbers, dates or official wording.
- **Keyword review**: `npm run content:check` lists keywords not mentioned in their own answer.
- **Linked WhatsApp** (`whatsapp/linked.ts`): temporary, unofficial; one copy per link (lock file),
  a replaced connection stops instead of fighting.

## Logging and privacy

- pino structured JSON logs.
- Two redaction layers applied before output: sensitive key names at any depth
  (`phone`, `from`, `to`, `text`, `body`, `code`, `token`, `authorization`, `password`, …) and
  patterns inside any string (international/bare phone numbers, bearer and Meta tokens, 6–8 digit codes).
- Error **messages are never logged**: `safeError()` keeps the error type, code, status and stack
  frames only, because provider errors can echo user message text that patterns cannot detect.
- Tests assert against the actual serialized log output, including full end-to-end conversations.
- `message_log` stores metadata only (direction, kind, provider, HMAC of the phone number).
- A retention purge runs at startup and daily: `message_log` and `webhook_events` older than
  `MESSAGE_LOG_RETENTION_DAYS`, expired `sessions`, `unanswered_questions` after 30 days and
  undecided `teaching_suggestions` after 60 days.
- Message TEXT is stored in exactly two places, both disclosed on /privacy: unanswered questions
  (no number) and tester suggestions (tester name or short code only).

## Schema overview (migration 001)

| Area | Tables |
| --- | --- |
| Administration | `admin_roles` (seeded: super_admin, office_staff, viewer), `admin_users`, `audit_log` |
| People | `students`, `guardians`, `guardian_permissions` (per student, per record type, revocable), `guardian_verifications` (hashed one-time codes), `consent_records` (append-only) |
| Records | `results`, `fees` (integer cents), `attendance` — all with `published` flag |
| Information | `faq_categories`, `faqs` (migration 002: slug, topic FK, WhatsApp length CHECKs) |
| Conversations | `sessions`, `message_log` |
| Announcements | `message_templates`, `broadcasts`, `broadcast_recipients` (queued → sending → sent → delivered → read / failed / skipped) |
| Infrastructure | `webhook_events`, `system_settings` (seeded defaults), `schema_migrations` |

## Current limitations (intentional)

- Content is edited as JSON + a command until the Phase 4 dashboard; approvals happen in a terminal.
- The tester "last question" memory is in memory (lost on restart).
- Matching is rule-based; unusual wording may need extra keywords or a synonym.
- Conversation context lasts only as long as the session (default 30 minutes).
- Typed option numbers work only while a clarification is waiting.
- English only. The rate limiter is in memory (resets on restart; one server only).
- Simulator transcripts are in memory and lost on restart.
- No admin authentication exists yet; there are no admin routes.
- Webhook processing is in-process (not a durable queue); a crash between ack and processing loses that event.
- Meta errors are logged by numeric code only (e.g. `meta_131047`); Meta's error text is not logged because it can echo content.
- Delivery status updates are parsed but not yet recorded (Phase 5).
- The Docker image and docker-compose stack were written but not built in the development environment (Docker not installed); first build happens on the server.

## Roadmap

See README. Each phase is planned, reviewed and approved separately.

## Student services (Phase 3)

`src/students/` handles verified guardian access to published records. It is off unless
`STUDENT_SERVICES_ENABLED=true`, and refused on the linked provider.

- `service.ts`: the conversation (code → consent → child → record). The pipeline calls it
  **before** the normal router, inside the same message transaction. It returns `null` for
  anything that isn't part of the flow, so the normal bot answers. Outcomes are `students:*`,
  so they never reach the unanswered list or teaching.
- `access.ts`: `canView()` is the **only** decision point, run on every record request. It
  checks the guardian status, verification age, consent, the per-learner and per-type permission,
  and that the learner is active. `logAccess()` writes `record_access_log` (IDs and outcome only).
- `verification.ts`: HMAC-hashed 6-digit codes (72 h, 5 tries, reissue cancels), 90-day verification.
- `records.ts`: reads `published = 1` rows only, formatted within WhatsApp limits.
- `admin.ts` / `cli.ts`: staff actions (`npm run guardians`), audited. `seed.ts`: synthetic data.

The session keeps `stu: { step, want?, childId?, offered? }` for navigation only.
See [student-services.md](student-services.md).

## ESMS integration (Stage A)

`src/esms/` is EDUBOT's side of [esms-contract.md](esms-contract.md). It is mounted at
`/integrations/esms/v1` and answers `503` unless `ESMS_INTEGRATION_ENABLED=true`.

- `auth.ts`: HMAC-SHA256 request signatures (two keys for rotation), a ±5-minute window, 60 requests a minute per key.
- `idempotency.ts`: accepted keys and responses kept 8 days. Codes are never stored, so a repeated code request gets a 409.
- `schemas.ts`: Zod copies of the contract. Unknown fields are refused, and permissions have no defaults.
- `apply.ts`: applies a batch in **one transaction**, with a sequence number per subject, so late
  retries can't undo newer changes. ESMS rows are `source = 'esms'` with `external_ref`.
- `snapshot.ts`: nightly full list of links. Missing links are switched off, and events newer than the snapshot win.
- `feedback.ts`: what ESMS polls (verification, consent changes).
- Phase 3's `canView()` stays the only access decision. ESMS only supplies the data.
- **Holds** (`access_holds`, Stage A.1): staff emergency stops that `canView()` and the child list
  respect. Sync never touches them. `esms_meta.data_epoch` identifies this database for ESMS's recovery rule.
