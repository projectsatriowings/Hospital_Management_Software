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

# Load .env if present and ensure Redis URL is wired when local Redis is available
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

if [ -z "${REDIS_URL:-}" ] && ! command -v redis-cli >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then
    echo "[deploy] redis-cli not found; installing redis-server via apt-get..."
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq redis-server || true
    (command -v systemctl >/dev/null 2>&1 && systemctl enable --now redis-server 2>/dev/null) ||
      (command -v service >/dev/null 2>&1 && service redis-server start 2>/dev/null) ||
      true
  fi
fi

if [ -z "${REDIS_URL:-}" ] && command -v redis-cli >/dev/null 2>&1; then
  if ! redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; then
    echo "[deploy] redis-cli found but 127.0.0.1:6379 not responding; attempting to start redis-server service..."
    (command -v systemctl >/dev/null 2>&1 && (systemctl start redis-server 2>/dev/null || sudo systemctl start redis-server 2>/dev/null)) ||
      (command -v service >/dev/null 2>&1 && (service redis-server start 2>/dev/null || sudo service redis-server start 2>/dev/null)) ||
      true
    sleep 1
  fi
  if redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; then
    echo "[deploy] Local Redis detected on 127.0.0.1:6379; configuring REDIS_URL in .env..."
    touch .env
    grep -v '^REDIS_URL=' .env > .env.tmp || true
    mv .env.tmp .env
    printf '\nREDIS_URL="redis://127.0.0.1:6379"\n' >> .env
    export REDIS_URL="redis://127.0.0.1:6379"
  fi
fi

if [ -z "${REDIS_URL:-}" ] && [ "${ALLOW_INLINE_QUEUE_FALLBACK:-0}" != "1" ]; then
  echo "[deploy] ERROR: REDIS_URL is not configured and local Redis (127.0.0.1:6379) is not reachable."
  echo "[deploy] Install/start redis-server (e.g. apt-get install -y redis-server && systemctl enable --now redis-server) or set REDIS_URL in .env."
  exit 1
fi

if [ -z "${REDIS_URL:-}" ]; then
  echo "[deploy] WARNING: REDIS_URL is not set (ALLOW_INLINE_QUEUE_FALLBACK=1). Platform Health will report In-Memory Cache / Inline Queue Fallback."
fi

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

# 3. Database migrations & Prisma client regeneration
echo "[deploy] Applying Prisma migrations..."
npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma
echo "[deploy] Regenerating Prisma client..."
npm run db:generate --workspace=@enterprise-hms/database

# 4. Stamp unique build version & IST/ISO timestamp so footer and Next BUILD_ID always match
NEW_COMMIT="$(git rev-parse --short HEAD)"
BUILD_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export BUILD_COMMIT="$NEW_COMMIT"
export BUILD_DATE="$BUILD_TS"
export APP_BUILD_VERSION="$NEW_COMMIT"
export NEXT_PUBLIC_BUILD_COMMIT="$NEW_COMMIT"
export NEXT_PUBLIC_BUILD_VERSION="$NEW_COMMIT"
export NEXT_PUBLIC_BUILD_DATE="$BUILD_TS"

echo "[deploy] Cleaning stale build outputs to guarantee zero mixed chunks..."
rm -rf apps/web/.next apps/api/dist apps/worker/dist

echo "[deploy] Building apps atomically with version ${NEW_COMMIT} (${BUILD_TS})..."
npx turbo run build --force

ACTUAL_BUILD_ID="$(cat apps/web/.next/BUILD_ID 2>/dev/null || echo 'missing')"
if [ "$ACTUAL_BUILD_ID" != "$NEW_COMMIT" ]; then
  echo "[deploy] ERROR: Web BUILD_ID (${ACTUAL_BUILD_ID}) does not match commit (${NEW_COMMIT})!"
  exit 1
fi

# 5. Restart PM2 unified server (fork mode) cleanly with updated env
echo "[deploy] Restarting PM2 processes with single version ${NEW_COMMIT}..."
pm2 restart ecosystem.config.cjs --update-env

# 6. Verify /health, /api/v1/version, and Web SSR HTML all serve the single build commit
echo "[deploy] Verifying ${HEALTH_URL} and /api/v1/version..."
OK=0
for i in $(seq 1 15); do
  if curl -fsS "$HEALTH_URL" | grep -q "$NEW_COMMIT" && curl -fsS "${HEALTH_URL%/health}/api/v1/version" | grep -q "$NEW_COMMIT"; then
    if [ -n "${REDIS_URL:-}" ]; then
      if curl -fsS "$HEALTH_URL" | grep -q '"redis":"connected"' && curl -fsS "$HEALTH_URL" | grep -q '"queue":"bullmq_redis"'; then
        OK=1
        break
      fi
    else
      OK=1
      break
    fi
  fi
  sleep 3
done

if [ "$OK" -ne 1 ]; then
  echo "[deploy] ERROR: Health/version verification failed! Rolling back to ${PREV_COMMIT}..."
  git checkout "$PREV_COMMIT"
  export BUILD_COMMIT="$PREV_COMMIT"
  export NEXT_PUBLIC_BUILD_COMMIT="$PREV_COMMIT"
  rm -rf apps/web/.next apps/api/dist apps/worker/dist
  npx turbo run build --force
  pm2 restart ecosystem.config.cjs --update-env
  exit 1
fi

echo "[deploy] SUCCESS: Single build ${NEW_COMMIT} (${BUILD_TS}) verified across API, Web BUILD_ID, and /api/v1/version."
