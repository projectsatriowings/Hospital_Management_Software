import fs from 'fs';
import path from 'path';
import { prisma, getDbSlowQueryStats } from '@enterprise-hms/database';
import { getBuildInfo, checkRedisStatus, BuildInfo } from './buildInfo';
import { getCacheBackendStatus, ensureCacheRedisReady } from '../services/cacheService';
import { workerQueue, QueueMetrics } from '../services/worker';

const STARTED_AT = new Date().toISOString();
const SLOW_WINDOW_MS = 15 * 60_000;
const SLOW_OP_THRESHOLD_MS = Number(process.env.SLOW_QUERY_ALERT_MS || 1000);
const SLOW_OP_ALERT_COUNT = Number(process.env.SLOW_QUERY_ALERT_COUNT || 5);

const recentSlowEvents: number[] = [];
let lastSlowAlertLoggedAt = 0;

/** Record a slow API/DB operation (>1000ms by default) for rolling 15-minute monitoring. */
export function recordSlowOperation(durationMs: number, label: string): void {
  if (durationMs < SLOW_OP_THRESHOLD_MS) return;
  const now = Date.now();
  recentSlowEvents.push(now);
  while (recentSlowEvents.length > 0 && now - recentSlowEvents[0] > SLOW_WINDOW_MS) {
    recentSlowEvents.shift();
  }
  if (
    process.env.NODE_ENV !== 'test' &&
    recentSlowEvents.length >= SLOW_OP_ALERT_COUNT &&
    now - lastSlowAlertLoggedAt > 60_000
  ) {
    lastSlowAlertLoggedAt = now;
    console.error(
      `[SLOW-QUERY-ALERT] ${recentSlowEvents.length} slow operations (>=${SLOW_OP_THRESHOLD_MS}ms) in last 15m (latest: ${label} ${durationMs.toFixed(0)}ms)`
    );
  }
}

export interface DiskMetrics {
  totalMb: number | null;
  freeMb: number | null;
  usedPercent: number | null;
  alertThresholdPercent: number;
  alert: boolean;
}

/** Measure host disk capacity & free space using fs.statfsSync (cross-platform). */
export function getDiskMetrics(): DiskMetrics {
  const threshold = Number(process.env.DISK_ALERT_PERCENT || 80);
  try {
    const statfsSync = (fs as any).statfsSync as ((p: string) => any) | undefined;
    if (typeof statfsSync === 'function') {
      const stats = statfsSync(process.cwd());
      const bsize = Number(stats.bsize || 0);
      const blocks = Number(stats.blocks || 0);
      const bavail = Number(stats.bavail ?? stats.bfree ?? 0);
      if (bsize > 0 && blocks > 0) {
        const totalBytes = bsize * blocks;
        const freeBytes = bsize * bavail;
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        const usedPercent = Number(((usedBytes / totalBytes) * 100).toFixed(1));
        return {
          totalMb: Math.round(totalBytes / (1024 * 1024)),
          freeMb: Math.round(freeBytes / (1024 * 1024)),
          usedPercent,
          alertThresholdPercent: threshold,
          alert: usedPercent >= threshold,
        };
      }
    }
  } catch {
    // Fallback below if statfs is unavailable
  }
  return {
    totalMb: null,
    freeMb: null,
    usedPercent: null,
    alertThresholdPercent: threshold,
    alert: false,
  };
}

/** Disk usage summary with status band ('ok' | 'warning' | 'critical') for /health. */
export function checkDiskUsage(): DiskMetrics & { status: 'ok' | 'warning' | 'critical' } {
  const m = getDiskMetrics();
  const pct = m.usedPercent ?? 0;
  const status: 'ok' | 'warning' | 'critical' =
    pct >= 90 ? 'critical' : pct >= m.alertThresholdPercent ? 'warning' : 'ok';
  return { ...m, status };
}

/** Process memory and uptime telemetry for /health. */
export function getMemoryHealth() {
  const mem = process.memoryUsage();
  return {
    rssMb: Math.round(mem.rss / (1024 * 1024)),
    heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
    heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
    uptimeSeconds: Math.round(process.uptime()),
  };
}

/** In-process uptime & disk watchdog hook used by /health probes. */
export const uptimeWatchdog = {
  downSinceMs: null as number | null,
  lastAlertMs: 0,
  async evaluate(input: { healthy: boolean; reason?: string; diskUsedPercent?: number | null }) {
    const now = Date.now();
    if (!input.healthy) {
      if (this.downSinceMs === null) this.downSinceMs = now;
      if (now - this.downSinceMs >= 120_000 && now - this.lastAlertMs >= 15 * 60_000) {
        this.lastAlertMs = now;
        console.error(`[UPTIME-WATCHDOG] Degraded >2m: ${input.reason || 'unhealthy'}`);
      }
    } else {
      this.downSinceMs = null;
    }
    if ((input.diskUsedPercent ?? 0) >= 80 && now - this.lastAlertMs >= 15 * 60_000) {
      this.lastAlertMs = now;
      console.warn(`[UPTIME-WATCHDOG] Disk usage ${input.diskUsedPercent}% >= 80%`);
    }
  },
};

export interface SystemHealthSnapshot {
  checkedAt: string;
  status: 'ok' | 'degraded';
  build: BuildInfo;
  uptime: {
    uptimeSeconds: number;
    startedAt: string;
    memoryRssMb: number;
  };
  database: {
    status: 'connected' | 'disconnected';
    operational: 'OPERATIONAL' | 'UNAVAILABLE';
    latencyMs: number;
    slowQueriesLast15m: number;
    slowQueryAlert: boolean;
  };
  redis: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'disconnected';
    rawStatus: 'CONNECTED' | 'NOT_CONFIGURED' | 'UNAVAILABLE';
  };
  cache: ReturnType<typeof getCacheBackendStatus>;
  queue: {
    status: 'OPERATIONAL' | 'INLINE_FALLBACK' | 'DEGRADED' | 'NOT_CONFIGURED';
    backend: 'bullmq-redis' | 'inline-fallback';
    isSimulator?: boolean;
    counts?: QueueMetrics;
    failedScheduledReports24h: number;
    failedIntegrations24h: number;
  };
  http?: {
    slowRequestsLast15m: number;
  };
  disk: DiskMetrics;
  storage: {
    provider: 'S3' | 'LOCAL';
    status: 'OPERATIONAL' | 'DEGRADED' | 'CONFIGURED';
  };
}

/** Collect live infrastructure, DB, Redis, queue, disk, and uptime telemetry. */
export async function getSystemHealthSnapshot(tenantId?: string): Promise<SystemHealthSnapshot> {
  const now = Date.now();
  while (recentSlowEvents.length > 0 && now - recentSlowEvents[0] > SLOW_WINDOW_MS) {
    recentSlowEvents.shift();
  }

  const dbStart = Date.now();
  let dbConnected = false;
  let dbLatencyMs = 0;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbConnected = true;
    dbLatencyMs = Date.now() - dbStart;
    if (dbLatencyMs >= SLOW_OP_THRESHOLD_MS) {
      recordSlowOperation(dbLatencyMs, 'SELECT 1 health probe');
    }
  } catch {
    dbConnected = false;
    dbLatencyMs = Date.now() - dbStart;
  }

  const [redisRaw] = await Promise.all([
    checkRedisStatus(),
    ensureCacheRedisReady().catch(() => false),
  ]);
  const redisStatus: 'connected' | 'not_configured' | 'disconnected' =
    redisRaw === 'CONNECTED'
      ? 'connected'
      : redisRaw === 'NOT_CONFIGURED'
        ? 'not_configured'
        : 'disconnected';

  const storageProvider: 'S3' | 'LOCAL' = process.env.S3_BUCKET ? 'S3' : 'LOCAL';
  let storageStatus: 'OPERATIONAL' | 'DEGRADED' | 'CONFIGURED' = 'DEGRADED';
  if (storageProvider === 'S3') {
    storageStatus =
      process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY ? 'CONFIGURED' : 'DEGRADED';
  } else {
    try {
      const uploadDir = process.env.LOCAL_STORAGE_DIR || path.join(process.cwd(), 'uploads');
      await fs.promises.mkdir(uploadDir, { recursive: true });
      await fs.promises.access(uploadDir, fs.constants.R_OK | fs.constants.W_OK);
      storageStatus = 'OPERATIONAL';
    } catch {
      storageStatus = 'DEGRADED';
    }
  }

  const last24h = new Date(Date.now() - 24 * 3600_000);
  const [failedScheduledReports24h, failedIntegrations24h, queueMetrics] = await Promise.all([
    prisma.scheduledReportRun
      .count({
        where: {
          ...(tenantId ? { tenantId } : {}),
          status: 'FAILED',
          startedAt: { gte: last24h },
        },
      })
      .catch(() => 0),
    prisma.integration
      .count({
        where: {
          ...(tenantId ? { tenantId } : {}),
          status: 'ERROR',
          createdAt: { gte: last24h },
        },
      })
      .catch(() => 0),
    workerQueue.getMetrics().catch(
      (): QueueMetrics => ({
        backend: process.env.REDIS_URL ? 'bullmq-redis' : 'inline-fallback',
        isSimulator: workerQueue.isSimulator(),
        waiting: 0,
        active: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      })
    ),
  ]);

  const queueStatus: 'OPERATIONAL' | 'INLINE_FALLBACK' | 'DEGRADED' | 'NOT_CONFIGURED' = !process.env.REDIS_URL
    ? 'INLINE_FALLBACK'
    : redisRaw === 'CONNECTED' && !queueMetrics.isSimulator
      ? 'OPERATIONAL'
      : 'DEGRADED';

  const disk = getDiskMetrics();
  const pruneNow = Date.now();
  while (recentSlowEvents.length > 0 && pruneNow - recentSlowEvents[0] > SLOW_WINDOW_MS) {
    recentSlowEvents.shift();
  }
  const slowRequestsLast15m = recentSlowEvents.length;
  const dbSlowStats = getDbSlowQueryStats();
  const slowQueriesLast15m = dbSlowStats.count15m;
  const slowQueryAlert = slowQueriesLast15m >= SLOW_OP_ALERT_COUNT;

  return {
    checkedAt: new Date(now).toISOString(),
    status: dbConnected ? 'ok' : 'degraded',
    build: getBuildInfo(),
    uptime: {
      uptimeSeconds: Math.round(process.uptime()),
      startedAt: STARTED_AT,
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    },
    database: {
      status: dbConnected ? 'connected' : 'disconnected',
      operational: dbConnected ? 'OPERATIONAL' : 'UNAVAILABLE',
      latencyMs: dbLatencyMs,
      slowQueriesLast15m,
      slowQueryAlert,
    },
    http: {
      slowRequestsLast15m,
    },
    redis: {
      configured: Boolean(process.env.REDIS_URL),
      status: redisStatus,
      rawStatus: redisRaw,
    },
    cache: getCacheBackendStatus(),
    queue: {
      status: queueStatus,
      backend: queueMetrics.backend,
      isSimulator: queueMetrics.isSimulator,
      counts: queueMetrics,
      failedScheduledReports24h,
      failedIntegrations24h,
    },
    disk,
    storage: {
      provider: storageProvider,
      status: storageStatus,
    },
  };
}
