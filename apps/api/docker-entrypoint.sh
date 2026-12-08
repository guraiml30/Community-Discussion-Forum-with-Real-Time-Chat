#!/bin/sh
set -e
# Only the API container owns the schema + seed; the worker just starts.
if [ "$1" = "node" ] && [ "$2" = "dist/main.js" ]; then
  echo "[api] syncing database schema..."
  npx prisma db push --skip-generate --accept-data-loss
  if [ "${SEED_DEMO:-true}" = "true" ]; then
    echo "[api] seeding demo data (idempotent)..."
    node dist/seed.js || echo "[api] seed skipped"
  fi
fi
exec "$@"
