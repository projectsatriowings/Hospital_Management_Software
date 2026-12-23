-- Doctor type and the work areas a doctor may open. Existing doctors keep NULL, which means no restriction.
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "doctorType" TEXT;
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "accessAreas" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
