#!/bin/bash
S="${E2E_DIR:?Set E2E_DIR to an empty scratch folder outside the repo}"
cd /c/dev/EDUBOT
export NODE_ENV=development WHATSAPP_PROVIDER=simulator DATABASE_PATH="$S/edubot-e2e.db" PHONE_HASH_SECRET="$(cat "$S/hash.txt")"
export STUDENT_SERVICES_ENABLED=true ESMS_INTEGRATION_ENABLED=true ESMS_KEYS="k1:$(cat "$S/key.b64")"
npx tsx src/students/cli.ts "$@" 2>&1 | tail -2
