-- Consultation fee of each doctor. The column was added with "db push" on the shared database, so a new hospital database would miss it.
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "consultationFee" DOUBLE PRECISION;
