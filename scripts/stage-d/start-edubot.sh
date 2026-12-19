#!/bin/bash
S="${E2E_DIR:?Set E2E_DIR to an empty scratch folder outside the repo}"
cd /c/dev/EDUBOT
export PORT=3079 NODE_ENV=development LOG_LEVEL=info WHATSAPP_PROVIDER=simulator
export DATABASE_PATH="$S/edubot-e2e.db"
export PHONE_HASH_SECRET="$(cat "$S/hash.txt")"
export STUDENT_SERVICES_ENABLED=true STUDENT_DATA_APPROVAL_REF= SECURITY_REVIEW_REF=
export ESMS_INTEGRATION_ENABLED=true ESMS_KEYS="k1:$(cat "$S/key.b64")"
export TESTER_NUMBERS=
npx tsx src/db/migrate.ts >/dev/null 2>&1
npx tsx src/content/load.ts >/dev/null 2>&1
exec npx tsx src/server.ts >> "$S/edubot.log" 2>&1
