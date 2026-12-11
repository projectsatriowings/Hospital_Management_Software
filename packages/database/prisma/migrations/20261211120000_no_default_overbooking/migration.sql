-- One patient per doctor slot by default. Schedules were created with the old default of 2
-- (there was no UI to change it), which let receptionists book 3 patients into one slot.
ALTER TABLE "doctor_schedules" ALTER COLUMN "maxOverbooking" SET DEFAULT 0;
UPDATE "doctor_schedules" SET "maxOverbooking" = 0 WHERE "maxOverbooking" = 2;
