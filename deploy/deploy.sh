#!/usr/bin/env bash
set -euo pipefail

# Enterprise HMS Safe Deploy Checklist Script
# Guarantees: Backup -> Migrate -> Stamp Build Version -> Build -> PM2 Reload -> /health Verify -> Rollback on Failure

APP_DIR="${APP_DIR:-$(pwd)}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:5024/health}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/hms}"

cd "$APP_DIR"
PREV_COMMIT="$(git rev-parse --short HEAD)"
echo "[deploy] Starting deploy from commit ${PREV_COMMIT}"

mkdir -p "$BACKUP_DIR" logs

# 1. Pre-deploy Database Backup (if pg_dump + DATABASE_URL are present)
if command -v pg_dump >/dev/null 2>&1 && [ -n "${DATABASE_URL:-}" ]; then
  BACKUP_FILE="${BACKUP_DIR}/hms_predeploy_$(date +%Y%m%d_%H%M%S).sql.gz"
  echo "[deploy] Backing up database to ${BACKUP_FILE}..."
  pg_dump "$DATABASE_URL" | gzip > "$BACKUP_FILE"
else
  echo "[deploy] Skipping pg_dump (ensure managed Neon/Postgres snapshot exists before continuing)."
fi

# 2. Pull & install dependencies
git pull --ff-only
npm ci --prefer-offline

# 3. Database migrations
echo "[deploy] Applying Prisma migrations..."
npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma

# 4. Stamp unique build version & IST/ISO timestamp so footer always updates
NEW_COMMIT="$(git rev-parse --short HEAD)"
BUILD_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export BUILD_COMMIT="$NEW_COMMIT"
export BUILD_DATE="$BUILD_TS"
export NEXT_PUBLIC_BUILD_COMMIT="$NEW_COMMIT"
export NEXT_PUBLIC_BUILD_DATE="$BUILD_TS"

echo "[deploy] Building apps with version ${NEW_COMMIT} (${BUILD_TS})..."
npm run build

# 5. Reload PM2 with updated env
echo "[deploy] Reloading PM2 processes..."
pm2 reload ecosystem.config.cjs --update-env

# 6. Verify /health & build version
echo "[deploy] Verifying ${HEALTH_URL}..."
OK=0
for i in $(seq 1 12); do
  if curl -fsS "$HEALTH_URL" | grep -q "$NEW_COMMIT"; then
    OK=1
    break
  fi
  sleep 3
done

if [ "$OK" -ne 1 ]; then
  echo "[deploy] ERROR: Health check or build commit verification failed! Rolling back to ${PREV_COMMIT}..."
  git checkout "$PREV_COMMIT"
  export BUILD_COMMIT="$PREV_COMMIT"
  export NEXT_PUBLIC_BUILD_COMMIT="$PREV_COMMIT"
  npm run build
  pm2 reload ecosystem.config.cjs --update-env
  exit 1
fi

echo "[deploy] SUCCESS: Deployed commit ${NEW_COMMIT} (${BUILD_TS}) and verified /health."
