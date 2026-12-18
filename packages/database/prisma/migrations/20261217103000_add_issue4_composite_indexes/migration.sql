-- Composite tenant-scoped indexes for DPDP requests, audit entity filtering, and discharge summaries
CREATE INDEX IF NOT EXISTS "audit_logs_tenantId_entity_createdAt_idx" ON "audit_logs"("tenantId", "entity", "createdAt");
CREATE INDEX IF NOT EXISTS "discharge_summaries_tenantId_status_updatedAt_idx" ON "discharge_summaries"("tenantId", "status", "updatedAt");
CREATE INDEX IF NOT EXISTS "data_principal_requests_tenantId_status_createdAt_idx" ON "data_principal_requests"("tenantId", "status", "createdAt");
