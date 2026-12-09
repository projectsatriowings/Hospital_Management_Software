-- CreateTable
CREATE TABLE "saved_reports" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hospitalId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "fields" TEXT[],
    "filtersJson" TEXT NOT NULL DEFAULT '{}',
    "groupBy" TEXT,
    "sortBy" TEXT,
    "sortDir" TEXT NOT NULL DEFAULT 'desc',
    "createdById" TEXT NOT NULL,
    "isShared" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_reports" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hospitalId" TEXT,
    "name" TEXT NOT NULL,
    "reportType" TEXT NOT NULL,
    "savedReportId" TEXT,
    "frequency" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'pdf',
    "recipientUserIds" TEXT[],
    "recipientEmails" TEXT[],
    "filtersJson" TEXT NOT NULL DEFAULT '{}',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "maxRetries" INTEGER NOT NULL DEFAULT 3,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_report_runs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduledReportId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "jobId" TEXT,
    "deliveryStatus" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "scheduled_report_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_reports_tenantId_category_idx" ON "saved_reports"("tenantId", "category");

-- CreateIndex
CREATE INDEX "saved_reports_tenantId_createdById_idx" ON "saved_reports"("tenantId", "createdById");

-- CreateIndex
CREATE INDEX "scheduled_reports_tenantId_isActive_idx" ON "scheduled_reports"("tenantId", "isActive");

-- CreateIndex
CREATE INDEX "scheduled_report_runs_tenantId_scheduledReportId_idx" ON "scheduled_report_runs"("tenantId", "scheduledReportId");

-- AddForeignKey
ALTER TABLE "scheduled_report_runs" ADD CONSTRAINT "scheduled_report_runs_scheduledReportId_fkey" FOREIGN KEY ("scheduledReportId") REFERENCES "scheduled_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
