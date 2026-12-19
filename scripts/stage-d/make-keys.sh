#!/bin/bash
# Creates a throwaway signing key and phone-hash secret for one Stage D run. Never commit them.
S="${E2E_DIR:?Set E2E_DIR to an empty scratch folder outside the repo}"
mkdir -p "$S"
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" > "$S/key.b64"
node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))" > "$S/hash.txt"
echo "keys written to the scratch folder"
