# EDUBOT — EduVest School WhatsApp Assistant

EDUBOT is EduVest's official WhatsApp information service for parents, guardians and students.
It is built in phases. Locally it runs with a **simulator**; in production it connects to the
school's number through the Meta WhatsApp Cloud API (see [Going live](#going-live)).

> **Status: Phase 2 and 2.5 complete** (natural-language search with spelling correction, several
> questions per message, unanswered-question record, tester teaching with school approval).
> **Phase 3 (student services) is built, off by default and tested on synthetic data only.** Parents
> can browse school information by topic, type questions, find office contacts and read how the
> service handles their data. The admin dashboard and broadcasts come in later phases.

---

## Requirements

- Node.js 20 or newer (developed on Node 26)
- npm
- Windows, macOS or Linux. `better-sqlite3` ships prebuilt binaries for common platforms;
  otherwise it needs a C++ build toolchain.

## Quick start

```powershell
npm install
Copy-Item .env.example .env
npm run migrate
npm run content:load
npm run dev
```

Open <http://localhost:3000/simulator.html>, pick a test phone number (e.g. `+263770000001`) and
send a message. It goes through the same pipeline real WhatsApp messages will use.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the server with auto-reload (TypeScript via `tsx`) |
| `npm run build` | Compile to `dist/` and copy SQL migrations |
| `npm start` | Run the compiled server (`dist/server.js`) |
| `npm run migrate` | Apply pending database migrations (safe to run repeatedly) |
| `npm run content:check [file]` | Preview what a content change would do (changes nothing) |
| `npm run content:load [file]` | Publish school information/FAQs from JSON (default `data/content/school-content.json`) |
| `npm test` | Run the Vitest + Supertest suite |
| `npm run typecheck` | Type-check without emitting |

The server also applies pending migrations at startup.

## Configuration

All settings come from environment variables (or a `.env` file), validated with Zod at startup.
Invalid configuration stops the server with a list of the offending **field names** (values are never printed).

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | |
| `NODE_ENV` | `development` | `development`, `test`, `production` |
| `LOG_LEVEL` | `info` | pino levels, or `silent` |
| `DATABASE_PATH` | `./data/edubot.db` | SQLite file; `:memory:` for throwaway runs |
| `SCHOOL_NAME` | `EduVest` | Shown in bot replies |
| `MESSAGE_LOG_RETENTION_DAYS` | `90` | Message metadata older than this is purged daily |
| `PHONE_HASH_SECRET` | dev value | Key for hashing phone numbers in `message_log`. **Must be changed in production** (≥16 chars) |
| `WHATSAPP_PROVIDER` | `simulator` | `simulator` or `meta`. Simulator is refused in production |
| `META_ACCESS_TOKEN`, `META_PHONE_NUMBER_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN` | — | Required when `WHATSAPP_PROVIDER=meta` in production. See [docs/meta-setup.md](docs/meta-setup.md) |
| `META_API_VERSION` | `v25.0` | Graph API version |
| `RATE_LIMIT_PER_MINUTE` | `20` | Messages one phone may send per minute; then one "please wait" notice and silence until the minute passes |
| `LOAD_CONTENT_ON_START`, `CONTENT_FILE` | `false`, `data/content/school-content.json` | Load school content at every start (set by docker-compose). A broken file stops start-up; sample content is refused in production |
| `DOMAIN` | — | Public HTTPS address for Caddy (docker-compose only) |
| `META_API_VERSION` | `v25.0` | Graph API version |

## Editing school information

All school information the bot shows lives in **[data/content/school-content.json](data/content/school-content.json)**
(built from the *EduVest Chatbot Knowledge Base*). **Step-by-step guide for adding, editing and removing
information: [docs/managing-content.md](docs/managing-content.md).** In short: edit the file →
`npm run content:check` → `npm run content:load`. Tests use the separate made-up
`data/content/sample-content.json`.

- `"sample": true` marks placeholder content. Every bot reply then carries a
  "⚠️ SAMPLE content – not official school info" footer and the simulator shows a banner.
  Sample files may only use placeholder contacts (`+263 00 000 0000`, `*.example` emails and websites).
- To publish real information, set `"sample": false`. The loader refuses the file while any
  placeholder (`.example`, `000 0000`, the word "sample") remains.
- Limits (WhatsApp): topic and question titles ≤24 characters, topic descriptions ≤72,
  questions ≤120, answers ≤880. The loader reports exactly which field is too long.
- `keywords` help typed questions find the answer. Use **phrases** to tell similar questions
  apart, e.g. "how much" for fee amounts vs "when do i pay" for due dates.
- Removing a topic or question from the file **deactivates** it; nothing is deleted.
- Loading is all-or-nothing and running it twice changes nothing.

## How the conversation works

**Parents just type their question.** No menu is needed for ordinary school information.

| Parent types | EDUBOT replies |
| --- | --- |
| "hi" (new conversation) | Text welcome: *"Welcome to EduVest. I'm EDUBOT… How can I help you?"* No menu |
| A clear question ("Form 1 fees for 2027?") | The answer, as plain text |
| An ambiguous question ("How much are the fees?") | A short numbered question: *"Which of these are you asking about? 1. Form 1 fees (2027) 2. Primary fees (2027)…"* |
| The reply ("Form 1", "primary", "2") | The chosen answer |
| A follow-up ("and for primary?") | Answered using the previous topic |
| Something the school hasn't confirmed | *"I don't currently have confirmed information about that on WhatsApp. Please contact the school on …"* |
| "my child's results" | Student services (Phase 3, off by default): code from the office, consent, then the child's published records. See [docs/student-services.md](docs/student-services.md) |
| "contact" / "how do I contact the school?" | Office contact details |
| "menu" / "topics" | *Optional* topic list to browse (tap shortcuts) |
| "help" | How to use the service, and the privacy notice |

`STOP`/`START` are reserved for announcement consent (Phase 5). Photos and voice notes get a
"text only" notice. Taps are optional shortcuts and are only honoured if they were offered on the
current screen; anything else returns a fresh topic list. How the matching works:
[docs/architecture.md](docs/architecture.md#conversation-engine).

## Project layout

```
src/
  app.ts               createApp(): builds the Express app from injected deps (no listener)
  server.ts            entry point: config → logger → db → migrations → provider → listen
  config.ts            Zod-validated environment
  logger.ts            pino logger with sensitive-data redaction; safeError()
  errors.ts            AppError + central error handler (safe client responses)
  phone.ts             E.164 validation, phone hashing
  db/                  connection (WAL, foreign keys), migration runner, retention purge
  db/migrations/       versioned SQL (001_initial.sql = full schema)
  whatsapp/            provider interface, simulator, Meta Cloud API
  bot/pipeline.ts      the single path for every incoming message (transaction, then send)
  bot/router.ts        pure conversation router
  bot/flows/           one reply type per file: welcome, answer, clarify, fallback, contact, info, menu, topics, category
  bot/search.ts        keyword search over FAQs
  bot/session.ts       navigation state (never authorization)
  bot/messages.ts      message builders: WhatsApp limits + SAMPLE warning
  content/             content file schema and loader
data/content/          school content (JSON)
  routes/              /health, /webhook, /sim/*
public/                simulator UI (plain HTML/CSS/JS)
tests/                 Vitest + Supertest
docs/                  architecture notes and OpenAPI spec
```

## HTTP endpoints

| Method & path | Purpose |
| --- | --- |
| `GET /health` | Liveness + database check (`200 ok` / `503 degraded`) |
| `GET /webhook` | Provider subscription handshake (Meta verify token) |
| `GET /privacy` | Public privacy notice (Meta requires its URL), built from real settings |
| `POST /webhook` | Incoming WhatsApp events; raw body preserved, 200 ack, processed after |
| `POST /sim/send` | Simulator only: send a message as a test phone |
| `GET/DELETE /sim/conversations/:phone` | Simulator only: read a transcript / start a new conversation |
| `GET /sim/status` | Simulator only: whether sample content is loaded |

Full details: [docs/openapi.yaml](docs/openapi.yaml).

## Docker

```powershell
docker build -t edubot .
docker run --rm -p 3000:3000 -v edubot-data:/data -e NODE_ENV=development edubot
```

The image defaults to `NODE_ENV=production`, which **refuses to start with the simulator** and
requires a real `PHONE_HASH_SECRET`. Run it with `NODE_ENV=development` as above to try it locally.
For production use `docker compose` (bot + Caddy HTTPS): see [docs/deploying.md](docs/deploying.md).

## Data protection

EDUBOT will process children's personal information, which is regulated in Zimbabwe by the
Cyber and Data Protection Act and POTRAZ regulations (SI 155 of 2024).

- **Use only synthetic (made-up) data during development.** No real student or guardian data
  may be imported until an authorised school representative approves it.
- Logs never contain phone numbers, message text, verification codes or tokens (enforced by
  redaction and tested against actual log output).
- `message_log` stores metadata only, with phone numbers as keyed hashes, and is purged after
  `MESSAGE_LOG_RETENTION_DAYS`. Expired sessions are purged too.
- Student records are only shown to the bot once `published = 1` (Phase 3).
- Sessions hold conversation position only (screen, last topic, IDs of offered answers), never message text, and are **never** used as proof of identity.
- The privacy screen is generated from the real retention and session settings.

See [docs/architecture.md](docs/architecture.md) for the full design and roadmap.

## Roadmap

1. **Foundation and infrastructure** ✅
2. **Core chatbot** ✅ — menu, school info, FAQs, search, contact office, sessions
3. Student services — guardian verification, permissions, results/fees/attendance
4. Admin dashboard — accounts, roles, FAQ/guardian/student management, audit log
5. Broadcast engine — consent, previews, queue, templates, delivery tracking
6. Testing and security hardening
7. Meta Cloud API integration and deployment — **go-live of the FAQ bot brought forward (2026-12-18)**: real Meta provider, signed webhooks, rate limit, privacy page, Docker Compose + HTTPS, backups

Each phase is reviewed and approved before the next begins.

## Going live

1. **Hosting**, pick one:
   - [docs/deploying-render.md](docs/deploying-render.md): **free (usually no card), no server to manage**. Render
     plus GitHub; sleeps when idle and has no permanent database.
   - [docs/deploying.md](docs/deploying.md): your own Linux server (e.g. Oracle Cloud) with Docker Compose,
     automatic HTTPS and nightly backups.
2. **Meta:** [docs/meta-setup.md](docs/meta-setup.md): add the school number (entered in Meta,
   not in EDUBOT; EDUBOT only needs the *Phone number ID*), permanent token, app secret, webhook,
   privacy policy, Live mode.

**While Meta verification is pending:** [docs/linked-whatsapp.md](docs/linked-whatsapp.md) runs EDUBOT from
this PC on a **spare** WhatsApp number linked like WhatsApp Web (`npm run whatsapp`). It's unofficial,
the number can be banned, and it's temporary.

What is live: school information and FAQs. Student records and announcements stay switched off
until their phases are approved.
