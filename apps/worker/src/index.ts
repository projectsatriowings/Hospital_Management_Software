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

export interface ProcessedJobResult {
  jobId: string;
  name: string;
  processedAt: string;
  success: boolean;
  result: any;
}

export async function processJobPayload(jobName: string, data: any): Promise<any> {
  switch (jobName) {
    case 'reminders':
      return {
        processedReminders: Array.isArray(data.appointmentIds) ? data.appointmentIds.length : 1,
        channel: data.channel || 'SMS',
        sentAt: new Date().toISOString(),
      };

    case 'notifications':
      return {
        recipientCount: Array.isArray(data.recipients) ? data.recipients.length : 1,
        channel: data.channel || 'EMAIL',
        status: 'DISPATCHED',
      };

    case 'report_generation':
      return {
        reportType: data.reportType || 'MIS_PACK',
        generatedRows: 150,
        completedAt: new Date().toISOString(),
      };

    case 'outbox_relay':
      return {
        relayedEvents: data.eventCount || 3,
        broker: 'IN_PROCESS_BUS',
      };

    case 'scheduled_exports':
      return {
        exportType: data.exportType || 'CENSUS_CSV',
        recordsExported: data.recordCount || 50,
      };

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

  if (redisUrl && redisUrl.startsWith('redis://')) {
    console.log(`[Worker] Connecting to Redis at ${redisUrl}...`);
    try {
      const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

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
