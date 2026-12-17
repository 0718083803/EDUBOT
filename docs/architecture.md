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
          └─ metaCloud.ts   (stub until Phase 7)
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
| Meta stub returns 503 (unconfigured) / 501 (configured) | Fails safely; never contacts Meta before Phase 7 |
| SQLite, WAL, `foreign_keys = ON`, portable SQL | Simple single-instance deployment; plan a PostgreSQL migration if EDUBOT grows to multiple instances/campuses |
| Versioned SQL migrations, one transaction per file | A failed migration leaves no partial schema; reruns are no-ops |
| Full schema in migration 001 | Later phases build on a reviewed data model instead of churning it |
| `updated_at` set by the application, not triggers | Keeps the schema portable to PostgreSQL |
| Immutable event tables have `created_at` only | `consent_records`, `webhook_events`, `message_log`, `audit_log` are append-only |
| `ON DELETE RESTRICT` everywhere | Records are deactivated/revoked, not hard-deleted, preserving history |

## Conversation engine (Phase 2)

- `routeMessage({ message, session, content })` is pure; each screen lives in `bot/flows/`.
- Replies are built only through `bot/messages.ts`, which shortens text to WhatsApp limits and
  adds the SAMPLE footer centrally when `content_is_sample = 1`.
- After each turn the router records the reply IDs the replies offered (`state.options`).
  **A tap is honoured only if it was offered on the current screen of a live session**
  (`menu` excepted). Expired sessions, old messages, forged IDs and IDs for deactivated
  content get a fresh main menu.
- **Sessions are navigation state only. They must never be treated as proof of identity or used
  to authorize access to student records.** Phase 3 must verify guardians independently on
  every sensitive request.
- Search (`bot/search.ts`) scores keyword phrases, keyword words, title and question words. It
  answers directly only for a clear winner (≥4 and ≥1.5× the runner-up, or the only candidate
  with a full keyword hit); otherwise it offers "Did you mean". Typo tolerance is limited to
  words of 5+ letters at half weight.
- If routing or validation throws, the transaction rolls back completely (no session change,
  no dedupe record, no log row), so a redelivery can be processed.

## Content

School information is loaded from `data/content/school-content.json` by `npm run content:load`
(preview with `npm run content:check`, which runs the same load inside a rolled-back transaction)
(`src/content/`). Topics and FAQs are upserted by slug in one transaction; missing ones are
deactivated, not deleted. `"sample": true` files must use placeholder contacts only;
`"sample": false` files are rejected while placeholders remain.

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
  `MESSAGE_LOG_RETENTION_DAYS`, plus expired `sessions`.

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

- Content is edited as JSON + a command until the Phase 4 dashboard.
- Search is keyword-based; unusual wording may need extra keywords.
- Typing option numbers ("1", "2") is not supported; typing an option's title is.
- English only; no per-phone rate limiting yet (Phase 6).
- Simulator transcripts are in memory and lost on restart.
- No admin authentication exists yet; there are no admin routes.
- Webhook processing is in-process (not a durable queue); a crash between ack and processing loses that event.
- Meta Cloud API is a stub: no signature verification, handshake or sending.
- Delivery status updates are parsed but not yet recorded (Phase 5).
- The Docker image was written but not built in the Phase 1 environment (Docker not installed).

## Roadmap

See README. Each phase is planned, reviewed and approved separately.
