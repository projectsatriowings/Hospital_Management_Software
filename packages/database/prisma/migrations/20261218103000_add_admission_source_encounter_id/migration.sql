-- Add sourceEncounterId to admissions for ER -> Admission linking & duplicate prevention
ALTER TABLE "admissions" ADD COLUMN IF NOT EXISTS "sourceEncounterId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "admissions_sourceEncounterId_key" ON "admissions"("sourceEncounterId");
