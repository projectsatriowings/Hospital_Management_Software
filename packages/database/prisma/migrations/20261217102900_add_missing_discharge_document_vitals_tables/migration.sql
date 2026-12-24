-- Discharge summary details, medical documents and vitals assessments were added to the shared database with
-- "prisma db push", so a new hospital database never got them. The next migration (20261217103000) indexes
-- "discharge_summaries"."tenantId" and stopped there on an empty database, which is why this one is dated before it.
-- Every step is skipped when the database already has it.

-- New columns of discharge summaries
ALTER TABLE "discharge_summaries"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "hospitalId" TEXT,
    ADD COLUMN IF NOT EXISTS "patientId" TEXT,
    ADD COLUMN IF NOT EXISTS "doctorId" TEXT,
    ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'DRAFT',
    ADD COLUMN IF NOT EXISTS "dischargeType" TEXT NOT NULL DEFAULT 'NORMAL',
    ADD COLUMN IF NOT EXISTS "dischargeDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "isLocked" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "chiefComplaints" TEXT,
    ADD COLUMN IF NOT EXISTS "historyOfPresentIllness" TEXT,
    ADD COLUMN IF NOT EXISTS "pastMedicalHistory" TEXT,
    ADD COLUMN IF NOT EXISTS "pastSurgicalHistory" TEXT,
    ADD COLUMN IF NOT EXISTS "knownAllergies" TEXT,
    ADD COLUMN IF NOT EXISTS "clinicalExamFindings" TEXT,
    ADD COLUMN IF NOT EXISTS "provisionalDiagnosis" TEXT,
    ADD COLUMN IF NOT EXISTS "primaryDiagnosis" TEXT,
    ADD COLUMN IF NOT EXISTS "secondaryDiagnosis" TEXT,
    ADD COLUMN IF NOT EXISTS "comorbidities" TEXT,
    ADD COLUMN IF NOT EXISTS "reasonForAdmission" TEXT,
    ADD COLUMN IF NOT EXISTS "treatmentProvided" TEXT,
    ADD COLUMN IF NOT EXISTS "proceduresPerformed" TEXT,
    ADD COLUMN IF NOT EXISTS "doctorProgressNotes" TEXT,
    ADD COLUMN IF NOT EXISTS "responseToTreatment" TEXT,
    ADD COLUMN IF NOT EXISTS "complications" TEXT,
    ADD COLUMN IF NOT EXISTS "investigationResults" TEXT,
    ADD COLUMN IF NOT EXISTS "vitalSigns" TEXT,
    ADD COLUMN IF NOT EXISTS "clinicalStatus" TEXT,
    ADD COLUMN IF NOT EXISTS "mobilityStatus" TEXT,
    ADD COLUMN IF NOT EXISTS "woundStatus" TEXT,
    ADD COLUMN IF NOT EXISTS "typeSpecificNotes" TEXT,
    ADD COLUMN IF NOT EXISTS "acknowledgementBy" TEXT,
    ADD COLUMN IF NOT EXISTS "referredHospital" TEXT,
    ADD COLUMN IF NOT EXISTS "referralReason" TEXT,
    ADD COLUMN IF NOT EXISTS "timeOfDeath" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "causeOfDeath" TEXT,
    ADD COLUMN IF NOT EXISTS "policeIntimated" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "preparedByName" TEXT,
    ADD COLUMN IF NOT EXISTS "doctorRegNumber" TEXT,
    ADD COLUMN IF NOT EXISTS "doctorSignature" TEXT,
    ADD COLUMN IF NOT EXISTS "createdById" TEXT,
    ADD COLUMN IF NOT EXISTS "updatedById" TEXT,
    ADD COLUMN IF NOT EXISTS "approvedById" TEXT,
    ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- New tables
CREATE TABLE IF NOT EXISTS "discharge_diagnoses" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "diagnosisType" TEXT NOT NULL,
    "icdCode" TEXT,
    "description" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discharge_diagnoses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "discharge_medications" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "medicineName" TEXT NOT NULL,
    "dosage" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "duration" TEXT NOT NULL,
    "instructions" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discharge_medications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "discharge_instructions" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "dietInstructions" TEXT,
    "activityRestrictions" TEXT,
    "woundCareInstructions" TEXT,
    "medicationInstructions" TEXT,
    "precautions" TEXT,
    "emergencyInstructions" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discharge_instructions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "discharge_follow_ups" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "followUpDate" TIMESTAMP(3),
    "doctorName" TEXT,
    "doctorId" TEXT,
    "departmentName" TEXT,
    "departmentId" TEXT,
    "additionalInvestigations" TEXT,
    "instructions" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discharge_follow_ups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "discharge_approvals" (
    "id" TEXT NOT NULL,
    "summaryId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT,
    "comments" TEXT,
    "amendmentReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discharge_approvals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "document_categories" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "subTypes" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "medical_documents" (
    "id" TEXT NOT NULL,
    "documentCode" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hospitalId" TEXT,
    "patientId" TEXT NOT NULL,
    "admissionId" TEXT,
    "visitId" TEXT,
    "categoryId" TEXT NOT NULL,
    "documentName" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "storagePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "uploadedByName" TEXT,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "sourceModule" TEXT,
    "sourceRecordId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medical_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "document_versions" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "uploadedByName" TEXT,
    "changeNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "document_audit_logs" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "vitals_config_fields" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "fieldType" TEXT NOT NULL,
    "unit" TEXT,
    "minValue" DOUBLE PRECISION,
    "maxValue" DOUBLE PRECISION,
    "referenceRange" TEXT,
    "optionsJson" JSONB,
    "isRequired" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "departmentId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vitals_config_fields_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "patient_vitals_assessments" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "encounterId" TEXT,
    "branchId" TEXT NOT NULL,
    "departmentId" TEXT,
    "assignedDoctorId" TEXT,
    "assignedNurseId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNASSIGNED',
    "entryMethod" TEXT,
    "isEmergency" BOOLEAN NOT NULL DEFAULT false,
    "emergencyPriority" TEXT,
    "bpSystolic" INTEGER,
    "bpDiastolic" INTEGER,
    "pulseRate" INTEGER,
    "heartRate" INTEGER,
    "temperature" DOUBLE PRECISION,
    "temperatureUnit" TEXT DEFAULT 'C',
    "spo2" DOUBLE PRECISION,
    "respiratoryRate" INTEGER,
    "heightCm" DOUBLE PRECISION,
    "weightKg" DOUBLE PRECISION,
    "chiefComplaints" TEXT,
    "nurseNotes" TEXT,
    "customVitalsJson" JSONB,
    "configVersionSnapshot" JSONB,
    "collectedByNurseId" TEXT,
    "collectedByName" TEXT,
    "enteredById" TEXT,
    "startedById" TEXT,
    "lastUpdatedById" TEXT,
    "submittedById" TEXT,
    "reviewedByDoctorId" TEXT,
    "assignedById" TEXT,
    "collectionAt" TIMESTAMP(3),
    "entryAt" TIMESTAMP(3),
    "assignedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patient_vitals_assessments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "assessment_handovers" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "fromNurseId" TEXT NOT NULL,
    "toNurseId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "initiatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),

    CONSTRAINT "assessment_handovers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "assessment_audit_logs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT,
    "previousValuesJson" JSONB,
    "newValuesJson" JSONB,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_audit_logs_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE INDEX IF NOT EXISTS "discharge_summaries_tenantId_status_idx" ON "discharge_summaries"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "discharge_summaries_patientId_idx" ON "discharge_summaries"("patientId");
CREATE INDEX IF NOT EXISTS "discharge_diagnoses_summaryId_idx" ON "discharge_diagnoses"("summaryId");
CREATE INDEX IF NOT EXISTS "discharge_medications_summaryId_idx" ON "discharge_medications"("summaryId");
CREATE UNIQUE INDEX IF NOT EXISTS "discharge_instructions_summaryId_key" ON "discharge_instructions"("summaryId");
CREATE UNIQUE INDEX IF NOT EXISTS "discharge_follow_ups_summaryId_key" ON "discharge_follow_ups"("summaryId");
CREATE INDEX IF NOT EXISTS "discharge_approvals_summaryId_idx" ON "discharge_approvals"("summaryId");
CREATE INDEX IF NOT EXISTS "document_categories_tenantId_idx" ON "document_categories"("tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "document_categories_tenantId_code_key" ON "document_categories"("tenantId", "code");
CREATE UNIQUE INDEX IF NOT EXISTS "medical_documents_documentCode_key" ON "medical_documents"("documentCode");
CREATE INDEX IF NOT EXISTS "medical_documents_tenantId_patientId_idx" ON "medical_documents"("tenantId", "patientId");
CREATE INDEX IF NOT EXISTS "medical_documents_tenantId_categoryId_idx" ON "medical_documents"("tenantId", "categoryId");
CREATE INDEX IF NOT EXISTS "medical_documents_admissionId_idx" ON "medical_documents"("admissionId");
CREATE INDEX IF NOT EXISTS "medical_documents_visitId_idx" ON "medical_documents"("visitId");
CREATE INDEX IF NOT EXISTS "document_versions_documentId_idx" ON "document_versions"("documentId");
CREATE INDEX IF NOT EXISTS "document_audit_logs_documentId_idx" ON "document_audit_logs"("documentId");
CREATE INDEX IF NOT EXISTS "document_audit_logs_tenantId_createdAt_idx" ON "document_audit_logs"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "vitals_config_fields_tenantId_isActive_sortOrder_idx" ON "vitals_config_fields"("tenantId", "isActive", "sortOrder");
CREATE UNIQUE INDEX IF NOT EXISTS "vitals_config_fields_tenantId_key_key" ON "vitals_config_fields"("tenantId", "key");
CREATE UNIQUE INDEX IF NOT EXISTS "patient_vitals_assessments_appointmentId_key" ON "patient_vitals_assessments"("appointmentId");
CREATE INDEX IF NOT EXISTS "patient_vitals_assessments_tenantId_status_idx" ON "patient_vitals_assessments"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "patient_vitals_assessments_tenantId_assignedNurseId_status_idx" ON "patient_vitals_assessments"("tenantId", "assignedNurseId", "status");
CREATE INDEX IF NOT EXISTS "patient_vitals_assessments_tenantId_assignedDoctorId_status_idx" ON "patient_vitals_assessments"("tenantId", "assignedDoctorId", "status");
CREATE INDEX IF NOT EXISTS "patient_vitals_assessments_tenantId_patientId_idx" ON "patient_vitals_assessments"("tenantId", "patientId");
CREATE INDEX IF NOT EXISTS "patient_vitals_assessments_tenantId_branchId_departmentId_idx" ON "patient_vitals_assessments"("tenantId", "branchId", "departmentId");
CREATE INDEX IF NOT EXISTS "assessment_handovers_tenantId_assessmentId_idx" ON "assessment_handovers"("tenantId", "assessmentId");
CREATE INDEX IF NOT EXISTS "assessment_handovers_tenantId_toNurseId_status_idx" ON "assessment_handovers"("tenantId", "toNurseId", "status");
CREATE INDEX IF NOT EXISTS "assessment_audit_logs_tenantId_assessmentId_createdAt_idx" ON "assessment_audit_logs"("tenantId", "assessmentId", "createdAt");

-- Links between the tables
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discharge_diagnoses_summaryId_fkey') THEN
        ALTER TABLE "discharge_diagnoses" ADD CONSTRAINT "discharge_diagnoses_summaryId_fkey" FOREIGN KEY ("summaryId") REFERENCES "discharge_summaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discharge_medications_summaryId_fkey') THEN
        ALTER TABLE "discharge_medications" ADD CONSTRAINT "discharge_medications_summaryId_fkey" FOREIGN KEY ("summaryId") REFERENCES "discharge_summaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discharge_instructions_summaryId_fkey') THEN
        ALTER TABLE "discharge_instructions" ADD CONSTRAINT "discharge_instructions_summaryId_fkey" FOREIGN KEY ("summaryId") REFERENCES "discharge_summaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discharge_follow_ups_summaryId_fkey') THEN
        ALTER TABLE "discharge_follow_ups" ADD CONSTRAINT "discharge_follow_ups_summaryId_fkey" FOREIGN KEY ("summaryId") REFERENCES "discharge_summaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discharge_approvals_summaryId_fkey') THEN
        ALTER TABLE "discharge_approvals" ADD CONSTRAINT "discharge_approvals_summaryId_fkey" FOREIGN KEY ("summaryId") REFERENCES "discharge_summaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'medical_documents_categoryId_fkey') THEN
        ALTER TABLE "medical_documents" ADD CONSTRAINT "medical_documents_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "document_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_versions_documentId_fkey') THEN
        ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "medical_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_audit_logs_documentId_fkey') THEN
        ALTER TABLE "document_audit_logs" ADD CONSTRAINT "document_audit_logs_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "medical_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assessment_handovers_assessmentId_fkey') THEN
        ALTER TABLE "assessment_handovers" ADD CONSTRAINT "assessment_handovers_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "patient_vitals_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assessment_audit_logs_assessmentId_fkey') THEN
        ALTER TABLE "assessment_audit_logs" ADD CONSTRAINT "assessment_audit_logs_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "patient_vitals_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- An encounter or investigation order may have no doctor (20261214010000), so removing a doctor clears the link
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'encounters_doctorId_fkey' AND confdeltype <> 'n') THEN
        ALTER TABLE "encounters" DROP CONSTRAINT "encounters_doctorId_fkey";
        ALTER TABLE "encounters" ADD CONSTRAINT "encounters_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'investigation_orders_doctorId_fkey' AND confdeltype <> 'n') THEN
        ALTER TABLE "investigation_orders" DROP CONSTRAINT "investigation_orders_doctorId_fkey";
        ALTER TABLE "investigation_orders" ADD CONSTRAINT "investigation_orders_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
