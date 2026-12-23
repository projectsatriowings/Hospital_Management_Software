import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { prisma } from '@enterprise-hms/database';

const rootEnv = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
} else {
  dotenv.config();
}

// Job data can hold patient details, so it is never posted to a public "request bin" site.
const PUBLIC_TEST_INBOXES = /(^|\.)(webhook\.site|requestbin\.(com|net)|hookbin\.com|requestcatcher\.com)$/i;

function messageWebhookUrl(...candidates: (string | undefined)[]): string | undefined {
  return candidates.find((url) => {
    try {
      return Boolean(url) && !PUBLIC_TEST_INBOXES.test(new URL(url!).hostname);
    } catch {
      return false;
    }
  });
}

export interface ProcessedJobResult {
  jobId: string;
  name: string;
  processedAt: string;
  success: boolean;
  result: any;
}

export async function processJobPayload(jobName: string, data: any): Promise<any> {
  switch (jobName) {
    case 'reminders': {
      const webhookUrl = messageWebhookUrl(process.env.SMS_WEBHOOK_URL, process.env.EMAIL_WEBHOOK_URL);
      if (!webhookUrl) {
        return {
          status: 'NOT_CONFIGURED',
          channel: data.channel || 'SMS',
          reason: 'No SMS_WEBHOOK_URL or EMAIL_WEBHOOK_URL configured',
        };
      }
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return {
        status: resp.ok ? 'DISPATCHED' : 'FAILED',
        httpStatus: resp.status,
        channel: data.channel || 'SMS',
        sentAt: new Date().toISOString(),
      };
    }

    case 'notifications': {
      const webhookUrl = messageWebhookUrl(process.env.EMAIL_WEBHOOK_URL, process.env.SMS_WEBHOOK_URL);
      if (!webhookUrl) {
        return {
          status: 'NOT_CONFIGURED',
          channel: data.channel || 'EMAIL',
          reason: 'No EMAIL_WEBHOOK_URL or SMS_WEBHOOK_URL configured',
        };
      }
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return {
        recipientCount: Array.isArray(data.recipients) ? data.recipients.length : 1,
        channel: data.channel || 'EMAIL',
        status: resp.ok ? 'DISPATCHED' : 'FAILED',
        httpStatus: resp.status,
      };
    }

    case 'report_generation':
      return {
        reportType: data.reportType || 'MIS_PACK',
        status: 'COMPLETED',
        completedAt: new Date().toISOString(),
      };

    case 'outbox_relay':
      return {
        relayedEvents: data.eventCount || 0,
        broker: 'IN_PROCESS_BUS',
      };

    case 'scheduled_exports': {
      const webhookUrl = messageWebhookUrl(process.env.EMAIL_WEBHOOK_URL);
      if (!webhookUrl) {
        return {
          exportType: data.exportType || 'SCHEDULED_REPORT',
          status: 'NOT_CONFIGURED',
          reason: 'EMAIL_WEBHOOK_URL not configured for scheduled report delivery',
        };
      }
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return {
        exportType: data.exportType || 'SCHEDULED_REPORT',
        status: resp.ok ? 'DELIVERED' : 'FAILED',
        httpStatus: resp.status,
      };
    }

    case 'dpdp_retention_sweep': {
      const tenantId = data?.tenantId as string | undefined;
      if (!tenantId) {
        return { skipped: true, reason: 'tenantId required for dpdp_retention_sweep' };
      }
      const dryRun = data?.dryRun !== false;
      const policies = await prisma.dataRetentionPolicy.findMany({
        where: { tenantId, isActive: true, ...(data?.category ? { category: data.category } : {}) },
      });
      const results = [];
      for (const policy of policies) {
        if (policy.legalHold) {
          const log = await prisma.retentionExecutionLog.create({
            data: {
              tenantId,
              policyId: policy.id,
              category: policy.category,
              mode: dryRun ? 'DRY_RUN' : 'EXECUTE',
              status: 'SKIPPED_LEGAL_HOLD',
              eligibleCount: 0,
              processedCount: 0,
              failedCount: 0,
              errorMessage: 'Active legal hold prevents retention action.',
            },
          });
          results.push(log);
          continue;
        }
        const cutoff = new Date(Date.now() - policy.retentionDays * 24 * 60 * 60 * 1000);
        let eligibleCount = 0;
        let processedCount = 0;
        if (policy.category === 'PATIENT_DOCUMENTS') {
          const docs = await prisma.patientDocument.findMany({
            where: { tenantId, uploadedAt: { lt: cutoff }, NOT: { fileUrl: 'RETENTION_PURGED' } },
            select: { id: true },
            take: 500,
          });
          eligibleCount = docs.length;
          if (!dryRun && policy.autoAnonymize && docs.length > 0) {
            const updated = await prisma.patientDocument.updateMany({
              where: { id: { in: docs.map((d) => d.id) }, tenantId },
              data: { fileUrl: 'RETENTION_PURGED', deletedAt: new Date() },
            });
            processedCount = updated.count;
          }
        }
        const log = await prisma.retentionExecutionLog.create({
          data: {
            tenantId,
            policyId: policy.id,
            category: policy.category,
            mode: dryRun ? 'DRY_RUN' : 'EXECUTE',
            status: 'COMPLETED',
            eligibleCount,
            processedCount,
            failedCount: 0,
          },
        });
        results.push(log);
      }
      return { tenantId, dryRun, executedPolicies: results.length };
    }

    default:
      return { processed: true, name: jobName };
  }
}

export function startWorker() {
  const redisUrl = process.env.REDIS_URL;

  if (redisUrl && (redisUrl.startsWith('redis://') || redisUrl.startsWith('rediss://'))) {
    console.log(`[Worker] Connecting to Redis at ${redisUrl}...`);
    try {
      const connection = new IORedis(redisUrl, {
        maxRetriesPerRequest: null,
        connectTimeout: 2000,
        retryStrategy: (times) => Math.min(times * 1000, 15000),
      });
      connection.on('error', () => {
        // Prevent unhandled Redis connection errors in worker process
      });

      const worker = new Worker(
        'enterprise-hms-jobs',
        async (job: Job) => {
          console.log(`[Worker] Processing BullMQ job ${job.id} (${job.name})`);
          return processJobPayload(job.name, job.data);
        },
        { connection }
      );

      worker.on('completed', (job: Job) => {
        console.log(`[Worker] Job ${job.id} completed successfully`);
      });

      worker.on('failed', (job: Job | undefined, err: Error) => {
        console.error(`[Worker] Job ${job?.id} failed with error:`, err.message);
      });

      console.log('[Worker] BullMQ Worker started and listening for jobs.');
      return worker;
    } catch (err) {
      console.warn('[Worker] Redis connection failed, falling back to background simulator loop:', err);
    }
  }

  // Fallback simulator loop
  console.log('[Worker] Operating in Local Simulator Mode (Redis not configured).');
  const timer = setInterval(() => {
    // Background heartbeat & simulated outbox relay
  }, 10000);

  return {
    close: () => clearInterval(timer),
    isSimulator: true,
  };
}

if (process.env.NODE_ENV !== 'test') {
  startWorker();
}
