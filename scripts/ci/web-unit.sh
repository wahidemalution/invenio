#!/usr/bin/env bash
# Frontend checks. Runs inside the capped node container.
set -euo pipefail
cd /app
npm ci --no-audit --no-fund
echo "== generated API types are current"
cp src/api/schema.gen.ts /tmp/schema.before.ts
npx openapi-typescript /api/openapi.yaml -o src/api/schema.gen.ts >/dev/null
diff -u /tmp/schema.before.ts src/api/schema.gen.ts
echo "== typecheck"
npx tsc --noEmit
echo "== lint"
npx eslint .
echo "== unit tests"
npx vitest run
echo "== build"
npx vite build
echo "== dependency audit (high and above)"
npm audit --audit-level=high --omit=dev
