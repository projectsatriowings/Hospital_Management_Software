-- Rollback for 20261217103000_add_issue4_composite_indexes
DROP INDEX IF EXISTS "audit_logs_tenantId_entity_createdAt_idx";
DROP INDEX IF EXISTS "discharge_summaries_tenantId_status_updatedAt_idx";
DROP INDEX IF EXISTS "data_principal_requests_tenantId_status_createdAt_idx";
