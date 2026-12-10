-- Add persistent tokenVersion for immediate multi-instance JWT revocation
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 1;
