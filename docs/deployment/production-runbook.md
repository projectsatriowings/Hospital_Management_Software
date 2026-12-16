# Enterprise HMS Production Outage Prevention & Operations Runbook

## 1. 16 Dec Outage Root Cause Summary (~12:30–13:00 IST)
All company sites hosted on the shared VPS (`hms.atriowings.in`, `atriowings.com`, `digitalghuru.com`) degraded to 10–30s latency and then timed out due to:
1. **Unbounded process memory & missing auto-restart guards** in `ecosystem.config.cjs` (no `max_memory_restart`, `max_restarts`, or `min_uptime`).
2. **Missing Node HTTP socket/request timeouts** in `server.js`, allowing slow/hung requests to tie up sockets and DB connections across the shared host.
3. **Unbounded Prisma DB connection pool (`connection_limit` unset)** and **no production slow-query logging**, causing DB pool saturation under concurrent load.
4. **No global API rate limiter** (`apiRateLimiter` added) and **Nginx upstream mismatch/missing connect & send timeouts** (`deploy/nginx-hms.atriowings.in.conf`).
5. **Restart-only recovery without rebuild**: restarting PM2 without running `deploy/deploy.sh` left `NEXT_PUBLIC_BUILD_COMMIT` / `NEXT_PUBLIC_BUILD_DATE` unchanged in the footer.

---

## 2. Automated Monitoring & Safeguards
| Control | Location | Threshold / Behavior |
|---|---|---|
| `/health` & `/api/v1/health` | `apps/api/src/index.ts`, `apps/api/src/utils/systemHealth.ts` | Reports `status`, `database`, `redis`, `queue`, `disk` (`ok` / `warning` >=80% / `critical` >=90%), `memory`, `uptimeSeconds`, `version`, `commit`, `buildDate`. |
| Uptime & Disk Watchdog | `scripts/uptime-monitor.mjs` (PM2 `atriowings-hms-monitor`) | Polls `/health` every 30s; dispatches Email/WhatsApp alert via `OPS_ALERT_WEBHOOK_URL` if down > 2 min or disk >= 80% (15m cooldown). |
| Process Manager | `ecosystem.config.cjs` | `autorestart: true`, `max_memory_restart: '1024M'`, `max_restarts: 10`, `min_uptime: '15s'`, `restart_delay: 3000`, `kill_timeout: 10000`. |
| Log Rotation | `deploy/logrotate-hms.conf` | Daily rotation, 14 archives, `maxsize 50M`, compressed, `copytruncate`. Install to `/etc/logrotate.d/hms`. |
| DB Pool & Slow Queries | `packages/database/src/index.ts` | Injects `connection_limit` (default `10`), `connect_timeout=10`, `pool_timeout=15`, `pgbouncer=true`; logs `[DB-SLOW-QUERY]` >= `500ms`. |
| Rate Limiting | `apps/api/src/middleware/rateLimit.ts`, `apps/api/src/index.ts` | Global `/api/v1` limiter (`600 req/min/IP`, `/health` exempted) + strict `authRateLimiter` (`30 req/min`). |

---

## 3. Deploy Checklist & Rollback Plan
Use `bash deploy/deploy.sh` for every release:
1. **Backup:** `pg_dump` to `/var/backups/hms/` (or confirm Neon PITR snapshot).
2. **Pull & Install:** `git pull --ff-only && npm ci`.
3. **Migrate:** `npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma`.
4. **Build with New Footer Stamp:** Export `BUILD_COMMIT`, `BUILD_DATE`, `NEXT_PUBLIC_BUILD_COMMIT`, `NEXT_PUBLIC_BUILD_DATE` and run `npm run build` so footer build version changes on every deploy.
5. **Reload:** `pm2 reload ecosystem.config.cjs --update-env`.
6. **Health Gate:** Verify `curl -fsS http://127.0.0.1:5024/health` returns `200`, `database: "connected"`, and matches the new commit hash.
7. **Rollback:** If `/health` fails or error rate spikes, checkout the previous commit, rebuild, and `pm2 reload ecosystem.config.cjs --update-env` (never roll back destructive SQL live without backup).

---

## 4. Internal Incident Runbook & Restart Order
**Alert Owners:**
- **Primary On-Call (App / PM2 / Deploy):** Platform Engineering Lead
- **Secondary On-Call (VPS / Nginx / DNS / Disk):** DevOps / Infrastructure Owner
- **DB / Neon Escalation:** Backend Lead

**Mandatory Triage & Restart Order (Shared VPS):**
1. **Check host health first** (do NOT blindly restart everything at once):
   - Disk: `df -h` (if >= 80%, clear old logs/backups/`.next/cache` before restarting).
   - Memory/CPU: `free -m && top -bn1 | head -n 20`.
   - Nginx & HMS health: `curl -i http://127.0.0.1:5024/health`.
2. **Restart in order (dependency-first):**
   1. **Database / Pooler:** Verify Neon/Postgres connectivity (`psql "$DATABASE_URL" -c "SELECT 1"`).
   2. **Redis (if enabled):** `sudo systemctl restart redis-server` (if Redis is down).
   3. **Enterprise HMS:** `pm2 reload ecosystem.config.cjs --update-env` (or `pm2 restart atriowings-hms`).
   4. **Other Company Sites:** `pm2 restart atriowings-web` / `pm2 restart digitalghuru` (verify each health endpoint).
   5. **Reverse Proxy:** `sudo nginx -t && sudo systemctl reload nginx`.
3. **Post-Incident:** Capture `pm2 logs --lines 200`, `[DB-SLOW-QUERY]`, and `[API-TIMING]` entries before clearing logs.
