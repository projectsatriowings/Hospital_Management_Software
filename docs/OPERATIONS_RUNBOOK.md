# Enterprise HMS — Operations, Monitoring & Rollback Runbook

## 1. Incident Summary (16 Dec ~12:30 IST Outage)
- **Symptoms**: 20+ minute downtime with no proactive alert when the app went unreachable, no tenant-visible Redis/DB/queue/disk/uptime panel, and no automated `/health` version gate during deploy.
- **Root-Cause Factors Addressed**:
  1. Lack of automated health-check gating & rollback on deploy (`deploy/deploy.sh` now verifies `/health` contains `NEW_COMMIT` and rolls back to `PREV_COMMIT` on failure).
  2. Lack of external/sidecar uptime watchdog alerting after >2 min downtime or >=80% disk usage (`scripts/uptime-monitor.mjs` + `ecosystem.config.cjs` `atriowings-hms-monitor`).
  3. Lack of PM2 memory-limit auto-restart and log rotation (`ecosystem.config.cjs` `max_memory_restart: '1024M'`, `deploy/logrotate-hms.conf`).
  4. Lack of Tenant Admin & Platform infrastructure telemetry (`GET /api/v1/settings/system-status`, `GET /api/v1/platform-admin/health`, and `GET /health`).

---

## 2. Health & Monitoring Endpoints
| Endpoint | Auth | Components Returned |
| :--- | :--- | :--- |
| `GET /health` & `GET /api/v1/health` | Public (rate-limit exempt) | `status`, `version`, `commit`, `buildDate`, `displayVersion`, `database`, `redis`, `queue`, `disk`, `memory`, `uptimeSeconds` |
| `GET /api/v1/settings/system-status` | Tenant Admin (`settings.read` / `settings.update`) | `build`, `uptime` (`uptimeSeconds`, `memoryRssMb`), `database` (`operational`, `latencyMs`, `slowQueriesLast15m`, `slowQueryAlert`), `redis`, `queue`, `disk` (`usedPercent`, `freeMb`, `alert`), `storage` |
| `GET /api/v1/platform-admin/health` | Platform Super Admin | Same shared `getSystemHealthSnapshot()` telemetry + `cache` backend status |

- **UI Panels**:
  - **Tenant Admin**: `/settings/integrations` → *System Health, Redis, Queue & Uptime* card.
  - **Platform Super Admin**: `/platform` → *Platform Health & Infrastructure* card.

---

## 3. Process Management, Log Rotation & Alerting
1. **PM2 (`ecosystem.config.cjs`)**:
   - `atriowings-hms`: `autorestart: true`, `max_memory_restart: '1024M'`, `min_uptime: '15s'`, `restart_delay: 3000`.
   - `atriowings-hms-monitor`: runs `scripts/uptime-monitor.mjs` (`max_memory_restart: '128M'`).
   - Start/reload: `pm2 startOrReload ecosystem.config.cjs --update-env`
2. **Uptime & Disk Watchdog (`scripts/uptime-monitor.mjs`)**:
   - Polls `HEALTH_URL` (default `http://127.0.0.1:5024/health`) every `30s`.
   - Fires `CRITICAL` webhook alert (email/WhatsApp relay) if down `> 120s` (`DOWN_ALERT_AFTER_MS`).
   - Fires `WARNING` webhook alert if `disk.usedPercent >= 80` (`DISK_ALERT_PERCENT`).
   - Required env vars on host:
     - `OPS_ALERT_WEBHOOK_URL`
     - `OPS_ALERT_EMAIL`
     - `OPS_ALERT_WHATSAPP`
3. **Slow-Query / Slow-API Alerting (`apps/api/src/utils/systemHealth.ts`)**:
   - Operations `>= 1000ms` (`SLOW_QUERY_ALERT_MS`) are tracked in a 15-minute rolling window; `>= 5` events (`SLOW_QUERY_ALERT_COUNT`) sets `slowQueryAlert: true` and logs `[SLOW-QUERY-ALERT]`.
4. **Log Rotation (`deploy/logrotate-hms.conf`)**:
   - Install on Ubuntu/Debian host: `sudo cp deploy/logrotate-hms.conf /etc/logrotate.d/hms`
   - Rotates daily, keeps 14 archives, caps at `50M`, compresses with `copytruncate`.

---

## 4. Safe Deploy & Rollback Procedure
1. **Deploy**: Run `bash deploy/deploy.sh` (performs `pg_dump` backup, `git pull --ff-only`, `npm ci`, `prisma migrate deploy`, stamps `BUILD_COMMIT` + `BUILD_DATE`, builds, runs `pm2 reload`, and polls `/health` for `NEW_COMMIT`).
2. **Automatic Rollback**: If `/health` fails or does not report `NEW_COMMIT` within 36s, `deploy/deploy.sh` checks out `PREV_COMMIT`, rebuilds, reloads PM2, and exits `1`.
3. **Manual Emergency Rollback**:
   ```bash
   git checkout <GOOD_COMMIT>
   export BUILD_COMMIT=<GOOD_COMMIT> NEXT_PUBLIC_BUILD_COMMIT=<GOOD_COMMIT>
   npm run build
   pm2 reload ecosystem.config.cjs --update-env
   curl -fsS http://127.0.0.1:5024/health
   ```
