-- Indexes for fast branch code search and platform activity log filtering
CREATE INDEX IF NOT EXISTS "branches_hospitalId_code_idx" ON "branches"("hospitalId", "code");
CREATE INDEX IF NOT EXISTS "branches_code_idx" ON "branches"("code");
CREATE INDEX IF NOT EXISTS "audit_logs_tenantId_action_createdAt_idx" ON "audit_logs"("tenantId", "action", "createdAt");
