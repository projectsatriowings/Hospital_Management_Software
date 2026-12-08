-- AlterTable: patient_consents
ALTER TABLE "patient_consents"
  ADD COLUMN IF NOT EXISTS "collectedById" TEXT,
  ADD COLUMN IF NOT EXISTS "collectedByName" TEXT,
  ADD COLUMN IF NOT EXISTS "guardianIdType" TEXT,
  ADD COLUMN IF NOT EXISTS "guardianIdLast4" TEXT,
  ADD COLUMN IF NOT EXISTS "guardianVerificationMethod" TEXT,
  ADD COLUMN IF NOT EXISTS "guardianVerificationStatus" TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN IF NOT EXISTS "guardianVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "guardianVerifiedById" TEXT,
  ADD COLUMN IF NOT EXISTS "guardianEvidenceRef" TEXT,
  ADD COLUMN IF NOT EXISTS "reverifiedAt" TIMESTAMP(3);

-- AlterTable: privacy_notices
ALTER TABLE "privacy_notices"
  ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archivedById" TEXT,
  ADD COLUMN IF NOT EXISTS "createdById" TEXT;

-- AlterTable: data_principal_requests
ALTER TABLE "data_principal_requests"
  ADD COLUMN IF NOT EXISTS "identityVerificationMethod" TEXT,
  ADD COLUMN IF NOT EXISTS "identityVerifiedById" TEXT,
  ADD COLUMN IF NOT EXISTS "identityVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "identityEvidenceRef" TEXT,
  ADD COLUMN IF NOT EXISTS "assignedToId" TEXT,
  ADD COLUMN IF NOT EXISTS "slaDays" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN IF NOT EXISTS "statusHistory" JSONB,
  ADD COLUMN IF NOT EXISTS "resultSummary" JSONB;

-- CreateTable: data_export_jobs
CREATE TABLE IF NOT EXISTS "data_export_jobs" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "hospitalId" TEXT,
  "patientId" TEXT NOT NULL,
  "requestId" TEXT,
  "requestedById" TEXT,
  "tokenHash" TEXT NOT NULL,
  "format" TEXT NOT NULL DEFAULT 'JSON',
  "status" TEXT NOT NULL DEFAULT 'GENERATED',
  "categoriesIncluded" JSONB NOT NULL,
  "exportPayload" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "accessedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "accessCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "data_export_jobs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "data_export_jobs_tokenHash_key" ON "data_export_jobs"("tokenHash");
CREATE INDEX IF NOT EXISTS "data_export_jobs_tenantId_patientId_idx" ON "data_export_jobs"("tenantId", "patientId");

-- CreateTable: retention_execution_logs
CREATE TABLE IF NOT EXISTS "retention_execution_logs" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "policyId" TEXT,
  "category" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'DRY_RUN',
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "eligibleCount" INTEGER NOT NULL DEFAULT 0,
  "processedCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "errorMessage" TEXT,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "executedById" TEXT,
  "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "retention_execution_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "retention_execution_logs_tenantId_category_idx" ON "retention_execution_logs"("tenantId", "category");

-- AlterTable: security_incidents
ALTER TABLE "security_incidents"
  ADD COLUMN IF NOT EXISTS "hospitalId" TEXT,
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'UNAUTHORIZED_ACCESS',
  ADD COLUMN IF NOT EXISTS "riskAssessment" TEXT,
  ADD COLUMN IF NOT EXISTS "investigationNotes" TEXT,
  ADD COLUMN IF NOT EXISTS "notificationSlaHours" INTEGER NOT NULL DEFAULT 72;

-- CreateTable: incident_notifications
CREATE TABLE IF NOT EXISTS "incident_notifications" (
  "id" TEXT NOT NULL,
  "incidentId" TEXT NOT NULL,
  "tenantId" TEXT,
  "recipientCategory" TEXT NOT NULL,
  "recipientTarget" TEXT NOT NULL,
  "deliveryChannel" TEXT NOT NULL DEFAULT 'WEBHOOK',
  "deliveryProvider" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
  "deliveryStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "deliveredAt" TIMESTAMP(3),
  "providerReference" TEXT,
  "failureReason" TEXT,
  "retryHistory" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "incident_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "incident_notifications_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "security_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "incident_notifications_incidentId_deliveryStatus_idx" ON "incident_notifications"("incidentId", "deliveryStatus");

-- AlterTable: data_processing_agreements
ALTER TABLE "data_processing_agreements"
  ADD COLUMN IF NOT EXISTS "agreementReference" TEXT,
  ADD COLUMN IF NOT EXISTS "evidenceReference" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedById" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);

-- AlterTable: subprocessors
ALTER TABLE "subprocessors"
  ADD COLUMN IF NOT EXISTS "contactDetails" TEXT,
  ADD COLUMN IF NOT EXISTS "contractStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "agreementReference" TEXT,
  ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN IF NOT EXISTS "securityAssessmentStatus" TEXT NOT NULL DEFAULT 'REVIEWED',
  ADD COLUMN IF NOT EXISTS "reviewDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);
