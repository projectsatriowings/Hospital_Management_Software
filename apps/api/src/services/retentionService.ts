import { prisma } from '@enterprise-hms/database';

export const DEFAULT_RETENTION_CATEGORIES = [
  {
    category: 'PATIENT_DEMOGRAPHICS',
    purpose: 'Core patient identity and demographic record',
    retentionDays: 3650,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'Clinical Establishments / Medico-legal baseline (10 years)',
    autoAnonymize: false,
  },
  {
    category: 'CLINICAL_RECORDS',
    purpose: 'Continuity of medical care and medico-legal statutory retention',
    retentionDays: 3650,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'Clinical Establishments / IMC Guidelines (10 years)',
    autoAnonymize: false,
  },
  {
    category: 'PRESCRIPTIONS',
    purpose: 'Pharmacy dispensing audit and clinical safety history',
    retentionDays: 1825,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'Drugs and Cosmetics Rules / Hospital Policy (5 years)',
    autoAnonymize: false,
  },
  {
    category: 'LABORATORY_RECORDS',
    purpose: 'Diagnostic pathology samples, orders, and critical result logs',
    retentionDays: 1825,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'NABL / Clinical Lab Retention Policy (5 years)',
    autoAnonymize: false,
  },
  {
    category: 'RADIOLOGY_RECORDS',
    purpose: 'Diagnostic imaging studies and radiology reports',
    retentionDays: 1825,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'AERB / Hospital Imaging Policy (5 years)',
    autoAnonymize: false,
  },
  {
    category: 'BILLING_PAYMENTS',
    purpose: 'Taxation, GST, and financial audit compliance',
    retentionDays: 2920,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'Income Tax Act & GST Act (8 years)',
    autoAnonymize: false,
  },
  {
    category: 'INSURANCE_RECORDS',
    purpose: 'TPA and insurance policy/claim verification',
    retentionDays: 2920,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'IRDAI / Statutory Financial Retention (8 years)',
    autoAnonymize: false,
  },
  {
    category: 'PATIENT_DOCUMENTS',
    purpose: 'Uploaded patient clinical and identity documents',
    retentionDays: 1825,
    legalBasis: 'CONSENT',
    statutoryReference: 'Hospital Document Retention Policy (5 years)',
    autoAnonymize: true,
  },
  {
    category: 'AUDIT_RECORDS',
    purpose: 'Immutable security and privacy compliance audit trail',
    retentionDays: 2555,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'DPDP Security Safeguards / CERT-In Guidelines (7 years)',
    autoAnonymize: false,
  },
  {
    category: 'CONSENT_RECORDS',
    purpose: 'Proof of consent grant, guardian verification, and withdrawal',
    retentionDays: 2555,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'DPDP Act Section 6(10) Burden of Proof (7 years)',
    autoAnonymize: false,
  },
  {
    category: 'PRIVACY_REQUESTS',
    purpose: 'Data Principal access, correction, erasure, and grievance records',
    retentionDays: 1825,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'DPDP Grievance Accountability (5 years)',
    autoAnonymize: false,
  },
  {
    category: 'SECURITY_INCIDENTS',
    purpose: 'Personal data breach investigation and regulatory notification log',
    retentionDays: 2555,
    legalBasis: 'LEGAL_OBLIGATION',
    statutoryReference: 'DPDP Rule 7 & CERT-In Incident Retention (7 years)',
    autoAnonymize: false,
  },
  {
    category: 'VOICE_TRANSCRIPTS',
    purpose: 'Temporary clinician dictation draft only; raw audio not persisted',
    retentionDays: 1,
    legalBasis: 'CONSENT',
    statutoryReference: 'DPDP Act Section 8(7) Data Minimisation (1 day)',
    autoAnonymize: true,
  },
];

export async function ensureDefaultRetentionPolicies(tenantId: string) {
  const existing = await prisma.dataRetentionPolicy.findMany({
    where: { tenantId },
    orderBy: { category: 'asc' },
  });
  const existingCodes = new Set(existing.map((p) => p.category));
  const missing = DEFAULT_RETENTION_CATEGORIES.filter((d) => !existingCodes.has(d.category));
  if (missing.length > 0) {
    for (const p of missing) {
      await prisma.dataRetentionPolicy.upsert({
        where: { tenantId_category: { tenantId, category: p.category } },
        update: {},
        create: { ...p, tenantId },
      });
    }
    return prisma.dataRetentionPolicy.findMany({
      where: { tenantId },
      orderBy: { category: 'asc' },
    });
  }
  return existing;
}

export async function runRetentionSweep(
  tenantId: string,
  options: { category?: string; dryRun?: boolean; executedById?: string | null }
) {
  const dryRun = options.dryRun !== false;
  const policies = await prisma.dataRetentionPolicy.findMany({
    where: {
      tenantId,
      isActive: true,
      ...(options.category ? { category: options.category } : {}),
    },
    orderBy: { category: 'asc' },
  });

  const logs = [];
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
          errorMessage: 'Active legal hold prevents retention deletion/anonymisation.',
          executedById: options.executedById || null,
        },
      });
      logs.push(log);
      continue;
    }

    const cutoff = new Date(Date.now() - policy.retentionDays * 24 * 60 * 60 * 1000);
    let eligibleCount = 0;
    let processedCount = 0;
    let failedCount = 0;
    let errorMessage: string | null = null;
    let status = 'COMPLETED';

    try {
      if (policy.category === 'PATIENT_DOCUMENTS') {
        const docs = await prisma.patientDocument.findMany({
          where: { tenantId, uploadedAt: { lt: cutoff }, NOT: { fileUrl: 'RETENTION_PURGED' } },
          select: { id: true },
          take: 500,
        });
        eligibleCount = docs.length;
        if (!dryRun && policy.autoAnonymize && docs.length > 0) {
          const res = await prisma.patientDocument.updateMany({
            where: { id: { in: docs.map((d) => d.id) }, tenantId },
            data: { fileUrl: 'RETENTION_PURGED', deletedAt: new Date() },
          });
          processedCount = res.count;
        }
      } else if (policy.category === 'VOICE_TRANSCRIPTS') {
        const expiredExports = await prisma.dataExportJob.findMany({
          where: { tenantId, expiresAt: { lt: cutoff }, status: { not: 'EXPIRED' } },
          select: { id: true },
          take: 500,
        });
        eligibleCount = expiredExports.length;
        if (!dryRun && expiredExports.length > 0) {
          const res = await prisma.dataExportJob.updateMany({
            where: { id: { in: expiredExports.map((e) => e.id) }, tenantId },
            data: { status: 'EXPIRED', exportPayload: {} },
          });
          processedCount = res.count;
        }
      } else if (policy.category === 'PRIVACY_REQUESTS') {
        eligibleCount = await prisma.dataPrincipalRequest.count({
          where: { tenantId, resolvedAt: { lt: cutoff }, status: { in: ['COMPLETED', 'REJECTED_RETENTION'] } },
        });
      } else if (policy.category === 'CONSENT_RECORDS') {
        eligibleCount = await prisma.patientConsent.count({
          where: { tenantId, withdrawnAt: { lt: cutoff }, status: 'REVOKED' },
        });
      } else if (policy.category === 'PATIENT_DEMOGRAPHICS') {
        const expiredPatients = await prisma.patient.findMany({
          where: {
            tenantId,
            createdAt: { lt: cutoff },
            status: { not: 'ANONYMIZED' },
            encounters: { none: {} },
            bills: { none: {} },
            admissions: { none: {} },
          },
          select: { id: true },
          take: 200,
        });
        eligibleCount = expiredPatients.length;
        if (!dryRun && policy.autoAnonymize && expiredPatients.length > 0) {
          for (const pt of expiredPatients) {
            await prisma.patient.update({
              where: { id: pt.id },
              data: {
                firstName: 'ANONYMIZED',
                lastName: 'DATA_PRINCIPAL',
                mobile: '0000000000',
                email: null,
                address: null,
                aadhaarNumber: null,
                status: 'ANONYMIZED',
              },
            });
            processedCount++;
          }
        }
      } else {
        eligibleCount = 0;
      }
    } catch (err: unknown) {
      status = 'FAILED';
      failedCount = eligibleCount || 1;
      errorMessage = err instanceof Error ? err.message.slice(0, 240) : 'Retention sweep failed';
    }

    const log = await prisma.retentionExecutionLog.create({
      data: {
        tenantId,
        policyId: policy.id,
        category: policy.category,
        mode: dryRun ? 'DRY_RUN' : 'EXECUTE',
        status,
        eligibleCount,
        processedCount,
        failedCount,
        errorMessage,
        executedById: options.executedById || null,
      },
    });
    logs.push(log);
  }

  return logs;
}
