# EDUBOT — EduVest School WhatsApp Assistant

EDUBOT is EduVest's official WhatsApp information service for parents, guardians and students.
It is being built in phases and tested locally with a **simulator** until the school's WhatsApp
Business number is registered with Meta.

> **Status: Phase 1 (foundation) complete.** The bot currently replies with a "being set up"
> notice. FAQs, student services, the admin dashboard and broadcasts come in later phases.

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
| `META_ACCESS_TOKEN`, `META_PHONE_NUMBER_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN` | — | Leave blank until Phase 7 |
| `META_API_VERSION` | `v21.0` | Graph API version |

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
  whatsapp/            provider interface, simulator, Meta Cloud API stub
  bot/pipeline.ts      the single path for every incoming message
  bot/router.ts        reply logic (Phase 1 placeholder)
  routes/              /health, /webhook, /sim/*
public/                simulator UI (plain HTML/CSS/JS)
tests/                 Vitest + Supertest
docs/                  architecture notes and OpenAPI spec
```

## HTTP endpoints

| Method & path | Purpose |
| --- | --- |
| `GET /health` | Liveness + database check (`200 ok` / `503 degraded`) |
| `GET /webhook` | Provider subscription handshake (Meta: Phase 7) |
| `POST /webhook` | Incoming WhatsApp events; raw body preserved, 200 ack, processed after |
| `POST /sim/send` | Simulator only: send a message as a test phone |
| `GET/DELETE /sim/conversations/:phone` | Simulator only: read/clear a test transcript |

Full details: [docs/openapi.yaml](docs/openapi.yaml).

## Docker

```powershell
docker build -t edubot .
docker run --rm -p 3000:3000 -v edubot-data:/data -e NODE_ENV=development edubot
```

The image defaults to `NODE_ENV=production`, which **refuses to start with the simulator** and
requires a real `PHONE_HASH_SECRET`. During Phase 1 run it with `NODE_ENV=development` as above.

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

See [docs/architecture.md](docs/architecture.md) for the full design and roadmap.

## Roadmap

1. **Foundation and infrastructure** ✅
2. Core chatbot — menu, school info, FAQs, contact office, sessions
3. Student services — guardian verification, permissions, results/fees/attendance
4. Admin dashboard — accounts, roles, FAQ/guardian/student management, audit log
5. Broadcast engine — consent, previews, queue, templates, delivery tracking
6. Testing and security hardening
7. Meta Cloud API integration and deployment

Each phase is reviewed and approved before the next begins.

## Going live (Phase 7 preview)

1. Create a Meta Business account and app; add the WhatsApp product; register the school number.
2. Put the Phone Number ID, a permanent system-user access token, the app secret and a verify token in `.env`; set `WHATSAPP_PROVIDER=meta`.
3. Deploy behind HTTPS.
4. In the Meta dashboard, set the webhook URL to `https://<host>/webhook` and subscribe to `messages`.
5. Submit announcement templates for approval.
6. Test with authorised staff, then import real data only after school sign-off.
