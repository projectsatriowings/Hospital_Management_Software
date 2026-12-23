import './bootstrapEnv';
import path from 'path';
import fs from 'fs';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { prisma } from '@enterprise-hms/database';
import { ensurePermissionCatalog } from './utils/standardRoles';
import { getEnv } from '@enterprise-hms/config';
import { getJwtSecret } from './services/authService';
import { getTrustedLicensePublicKey } from '@enterprise-hms/modules';
import { requestIdMiddleware } from './middleware/requestId';
import { timingMiddleware } from './middleware/timing';
import { getTrustedOrigins } from './utils/sessionCookies';
import { getBuildInfo, checkRedisStatus } from './utils/buildInfo';
import { checkDiskUsage, getMemoryHealth, uptimeWatchdog } from './utils/systemHealth';
import { apiRateLimiter } from './middleware/rateLimit';
import { workerQueue } from './services/worker';
import { errorHandler } from './middleware/errorHandler';
import authRoutes from './routes/auth';
import tenantRoutes from './routes/tenants';
import hospitalRoutes from './routes/hospitals';
import branchRoutes from './routes/branches';
import departmentRoutes from './routes/departments';
import userRoutes from './routes/users';
import roleRoutes from './routes/roles';
import permissionRoutes from './routes/permissions';
import staffRoutes from './routes/staff';
import doctorRoutes from './routes/doctors';
import settingRoutes from './routes/settings';
import auditRoutes from './routes/audit';
import patientRoutes from './routes/patients';
import schedulingRoutes from './routes/scheduling';
import vitalsAssessmentsRoutes from './routes/vitalsAssessments';
import opdRoutes from './routes/opd';
import enterpriseRoutes from './routes/enterprise';
import licensingRoutes from './routes/licensing';
import inventoryRoutes from './routes/inventory';
import pharmacyRoutes from './routes/pharmacy';
import emergencyRoutes from './routes/emergency';
import billingRoutes from './routes/billing';
import insuranceRoutes from './routes/insurance';
import laboratoryRoutes from './routes/laboratory';
import radiologyRoutes from './routes/radiology';
import ipdRoutes from './routes/ipd';
import dischargeSummaryRoutes from './routes/dischargeSummary';
import medicalDocumentRoutes from './routes/medicalDocuments';
import icuRoutes from './routes/icu';
import otRoutes from './routes/ot';
import bloodbankRoutes from './routes/bloodbank';
import cssdRoutes from './routes/cssd';
import dietaryRoutes from './routes/dietary';
import housekeepingRoutes from './routes/housekeeping';
import ambulanceRoutes from './routes/ambulance';
import procurementRoutes from './routes/procurement';
import hrRoutes from './routes/hr';
import financeRoutes from './routes/finance';
import assetRoutes from './routes/assets';
import crmRoutes from './routes/crm';
import analyticsRoutes from './routes/analytics';
import platformRoutes from './routes/platform';
import platformAdminRoutes from './routes/platformAdmin';
import privacyRoutes from './routes/privacy';
import telemedicineRoutes from './routes/telemedicine';
import patientPortalRoutes from './routes/patientPortal';
import approvalsRoutes from './routes/approvals';
import { startLocalVoiceRx } from './services/voiceRxProcess';
import { stripSecretFields } from './utils/secretFields';

const env = getEnv();
getJwtSecret();

export const BUILD_VERSION = getBuildInfo().commit;
if (process.env.NODE_ENV === 'production' && !getTrustedLicensePublicKey()) {
  console.error(
    '⚠️  SECURITY: PLATFORM_LICENSE_PUBLIC_KEY is not set. Licenses are verified with the key embedded ' +
      'in each license, so a forged license would be accepted. Set the platform key pair and run `npm run resign:licenses`.'
  );
}
export const app = express();
app.set('json replacer', stripSecretFields);

app.use(helmet());
app.use(
  cors({
    origin: Array.from(getTrustedOrigins()),
    credentials: true,
    exposedHeaders: ['Content-Disposition'],
  })
);
// Razorpay webhook needs the raw body for signature verification
app.use('/api/v1/billing/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }));

app.use(express.json({ limit: '10mb' }));
app.use(requestIdMiddleware);
app.use(timingMiddleware);
app.use('/api/v1', (req, res, next) =>
  req.path === '/health' || req.path === '/version' ? next() : apiRateLimiter(req, res, next)
);

// Liveness & infrastructure health check
const healthHandler = async (req: express.Request, res: express.Response) => {
  const build = getBuildInfo();
  let database: 'connected' | 'disconnected' = 'disconnected';
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = 'connected';
  } catch {
    database = 'disconnected';
  }
  const [redisRaw, queueMetrics] = await Promise.all([
    checkRedisStatus(),
    workerQueue.getMetrics().catch(() => null),
  ]);
  const redis =
    redisRaw === 'CONNECTED'
      ? 'connected'
      : redisRaw === 'NOT_CONFIGURED'
        ? 'not_configured'
        : 'disconnected';

  const disk = checkDiskUsage();
  const memory = getMemoryHealth();
  const healthy = database === 'connected' && disk.status !== 'critical';
  const status = healthy ? (disk.status === 'warning' ? 'warning' : 'ok') : 'degraded';

  void uptimeWatchdog.evaluate({
    healthy: database === 'connected',
    reason: database === 'disconnected' ? 'database disconnected' : undefined,
    diskUsedPercent: disk.usedPercent,
  });

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.status(database === 'connected' ? 200 : 503).json({
    status,
    service: 'enterprise-hms-api',
    version: build.version,
    commit: build.commit,
    buildHash: build.commit,
    buildDate: build.buildDate,
    displayVersion: build.displayVersion,
    database,
    redis,
    queue: queueMetrics && !queueMetrics.isSimulator && redis === 'connected' ? 'bullmq_redis' : 'in_memory_fallback',
    disk,
    memory,
    uptimeSeconds: memory.uptimeSeconds,
    timestamp: new Date().toISOString(),
    requestId: req.id,
  });
};
app.get('/health', healthHandler);
app.get('/api/v1/health', healthHandler);

const versionHandler = (_req: express.Request, res: express.Response) => {
  const build = getBuildInfo();
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({
    success: true,
    version: build.version,
    commit: build.commit,
    buildHash: build.commit,
    buildDate: build.buildDate,
    displayVersion: build.displayVersion,
  });
};
app.get('/version', versionHandler);
app.get('/api/v1/version', versionHandler);

// Readiness check
app.get('/ready', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'ok',
      database: 'connected',
      timestamp: new Date().toISOString(),
      requestId: req.id,
    });
  } catch (error) {
    res.status(503).json({
      status: 'error',
      database: 'disconnected',
      requestId: req.id,
    });
  }
});

app.get('/health/database', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', database: 'connected', requestId: req.id });
  } catch (error) {
    res.status(500).json({ status: 'error', database: 'disconnected', requestId: req.id });
  }
});

// Foundation & Auth Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/tenants', tenantRoutes);
app.use('/api/v1/hospitals', hospitalRoutes);
app.use('/api/v1/branches', branchRoutes);
app.use('/api/v1/departments', departmentRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/roles', roleRoutes);
app.use('/api/v1/permissions', permissionRoutes);
app.use('/api/v1/staff', staffRoutes);
app.use('/api/v1/doctors', doctorRoutes);
app.use('/api/v1/settings', settingRoutes);
app.use('/api/v1/audit', auditRoutes);

// Clinical & Module Routes
app.use('/api/v1/patients', patientRoutes);
app.use('/api/v1/scheduling', schedulingRoutes);
app.use('/api/v1/vitals-assessments', vitalsAssessmentsRoutes);
app.use('/api/v1/appointments', schedulingRoutes);
app.use('/api/v1/queues', schedulingRoutes);
app.use('/api/v1/opd', opdRoutes);
app.use('/api/v1/encounters', opdRoutes);
app.use('/api/v1/enterprise', enterpriseRoutes);
app.use('/api/v1/licensing', licensingRoutes);
app.use('/api/v1/inventory', inventoryRoutes);
app.use('/api/v1/pharmacy', pharmacyRoutes);
app.use('/api/v1/emergency', emergencyRoutes);
app.use('/api/v1/billing', billingRoutes);
app.use('/api/v1/insurance', insuranceRoutes);
app.use('/api/v1/laboratory', laboratoryRoutes);
app.use('/api/v1/radiology', radiologyRoutes);
app.use('/api/v1/ipd', ipdRoutes);
app.use('/api/v1/discharge-summaries', dischargeSummaryRoutes);
app.use('/api/v1/medical-documents', medicalDocumentRoutes);
app.use('/api/v1/icu', icuRoutes);
app.use('/api/v1/ot', otRoutes);
app.use('/api/v1/bloodbank', bloodbankRoutes);
app.use('/api/v1/cssd', cssdRoutes);
app.use('/api/v1/dietary', dietaryRoutes);
app.use('/api/v1/housekeeping', housekeepingRoutes);
app.use('/api/v1/ambulance', ambulanceRoutes);
app.use('/api/v1/procurement', procurementRoutes);
app.use('/api/v1/hr', hrRoutes);
app.use('/api/v1/finance', financeRoutes);
app.use('/api/v1/assets', assetRoutes);
app.use('/api/v1/crm', crmRoutes);
app.use('/api/v1/analytics', analyticsRoutes);
app.use('/api/v1/platform', platformRoutes);
app.use('/api/v1/platform-admin', platformAdminRoutes);
app.use('/api/v1/privacy', privacyRoutes);
app.use('/api/v1/telemedicine', telemedicineRoutes);
app.use('/api/v1/patient-portal', patientPortalRoutes);
app.use('/api/v1/approvals', approvalsRoutes);

// Fallback 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `Cannot ${req.method} ${req.path}`,
      requestId: req.id,
    },
  });
});

// Standard Error Envelope Middleware
app.use(errorHandler);

const PORT = env.PORT || 4000;

if (process.env.NODE_ENV !== 'test') startLocalVoiceRx();

if (process.env.NODE_ENV !== 'test' && process.env.API_NO_LISTEN !== 'true') {
  ensurePermissionCatalog(prisma).catch((err) =>
    console.error('Permission catalog sync failed:', err?.message || err)
  );
  const server = app.listen(PORT, () => {
    console.log('\n🚀 Enterprise HMS API is running!');
    console.log(`👉 API Server: http://localhost:${PORT}`);
  });
  // Keep-alive longer than Nginx default (60s) to prevent 502/ECONNRESET under load
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down API server cleanly...`);
    server.close(async () => {
      await prisma.$disconnect().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
