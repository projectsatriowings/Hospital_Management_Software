-- Allow Emergency fast-track intake without fabricating DOB/phone,
-- and allow encounters/orders before a clinical Doctor is assigned (never auto-assign Admins as Doctors).
ALTER TABLE "patients" ALTER COLUMN "dateOfBirth" DROP NOT NULL;
ALTER TABLE "patients" ALTER COLUMN "mobile" DROP NOT NULL;
ALTER TABLE "encounters" ALTER COLUMN "doctorId" DROP NOT NULL;
ALTER TABLE "investigation_orders" ALTER COLUMN "doctorId" DROP NOT NULL;
