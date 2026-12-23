-- Short-lived connection details the doctor's and the patient's browsers exchange to start a video call.
ALTER TABLE "telemedicine_sessions" ADD COLUMN IF NOT EXISTS "doctorSignal" JSONB;
ALTER TABLE "telemedicine_sessions" ADD COLUMN IF NOT EXISTS "patientSignal" JSONB;
