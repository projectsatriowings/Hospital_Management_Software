-- Rollback for 20261218103000_add_admission_source_encounter_id
DROP INDEX IF EXISTS "admissions_sourceEncounterId_key";
ALTER TABLE "admissions" DROP COLUMN IF EXISTS "sourceEncounterId";
