-- Composite tenant-scoped indexes for fast list, search, and dashboard count queries
CREATE INDEX IF NOT EXISTS "patients_tenantId_mobile_idx" ON "patients"("tenantId", "mobile");
CREATE INDEX IF NOT EXISTS "patients_tenantId_firstName_lastName_idx" ON "patients"("tenantId", "firstName", "lastName");
CREATE INDEX IF NOT EXISTS "patients_tenantId_mergedIntoPatientId_createdAt_idx" ON "patients"("tenantId", "mergedIntoPatientId", "createdAt");

CREATE INDEX IF NOT EXISTS "appointments_tenantId_appointmentDate_doctorId_status_idx" ON "appointments"("tenantId", "appointmentDate", "doctorId", "status");
CREATE INDEX IF NOT EXISTS "appointments_tenantId_status_appointmentDate_idx" ON "appointments"("tenantId", "status", "appointmentDate");

CREATE INDEX IF NOT EXISTS "queues_tenantId_queueDate_status_idx" ON "queues"("tenantId", "queueDate", "status");

CREATE INDEX IF NOT EXISTS "encounters_tenantId_type_status_idx" ON "encounters"("tenantId", "type", "status");
CREATE INDEX IF NOT EXISTS "encounters_tenantId_patientId_startTime_idx" ON "encounters"("tenantId", "patientId", "startTime");

CREATE INDEX IF NOT EXISTS "investigation_orders_tenantId_encounterId_status_idx" ON "investigation_orders"("tenantId", "encounterId", "status");
CREATE INDEX IF NOT EXISTS "investigation_orders_tenantId_status_createdAt_idx" ON "investigation_orders"("tenantId", "status", "createdAt");

CREATE INDEX IF NOT EXISTS "admissions_tenantId_status_admissionDate_idx" ON "admissions"("tenantId", "status", "admissionDate");

CREATE INDEX IF NOT EXISTS "lab_samples_tenantId_status_collectionTime_idx" ON "lab_samples"("tenantId", "status", "collectionTime");

CREATE INDEX IF NOT EXISTS "radiology_studies_tenantId_status_createdAt_idx" ON "radiology_studies"("tenantId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "radiology_studies_tenantId_modality_bodyPart_idx" ON "radiology_studies"("tenantId", "modality", "bodyPart");

CREATE INDEX IF NOT EXISTS "bills_tenantId_status_createdAt_idx" ON "bills"("tenantId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "bills_tenantId_patientId_idx" ON "bills"("tenantId", "patientId");
