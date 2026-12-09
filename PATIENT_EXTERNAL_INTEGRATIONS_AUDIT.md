# Patient & External Integrations Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Starting Commit:** `5217f42690f6a748ad2bbef6e906ad38f9febb8f` (GitHub Actions CI `48280420917` = `success`)

---

## 1. Existing Capabilities & Reuse Matrix

| Area | Existing Implementation | Status | Identified Gaps |
|---|---|---|---|
| **Patient Portal & Auth** | Public report (`/report/[sampleId]`), public feedback (`/feedback/[patientId]`), public telemedicine join (`/telemedicine/join/[token]`) | **Missing** | No authenticated patient portal (`POST /auth/activate`, `POST /auth/login`), self-service dashboard, verified-only clinical result view, or IDOR-safe patient session boundary. |
| **Patient Appointments** | `scheduling.ts` (`Appointment`, `DoctorSchedule`, check-in, queue) | **Implemented (staff)** | Expose patient-scoped self-service booking, listing, and cancellation reusing `Appointment` conflict checks. |
| **Consent & Privacy (DPDP)** | `privacy.ts` (`PrivacyNotice`, `PatientConsent`, privacy requests, retention) | **Implemented** | Connect patient-portal consent listing/withdrawal & support/correction requests without deleting clinical/financial records. |
| **Guardian / Dependent Access** | None | **Missing** | Implement explicit guardian-dependent linking with relationship, scope, expiry, and revocation (`PORTAL_GUARDIAN_*`). |
| **Payment Gateway & Webhooks** | `services/integrations/payments.ts` (Razorpay + simulator), `billing.ts` (`/pay-online`, `/pay-online/verify`, `/payments/webhook`) | **Partial** | Webhook lacked explicit `payment.failed` handling and replay/event-id deduplication (`x-razorpay-event-id`). |
| **Insurance / TPA** | `insurance.ts` (providers, TPAs, policies, persisted pre-auths, claim adjudication, settlement) | **Implemented** | Reused directly; external payer APIs remain manual until payer credentials are configured. |
| **ABDM / ABHA** | `services/integrations/abdm.ts`, `integrations.ts` (`/abdm/*`) | **Simulator Boundary** | Adapter explicitly runs in simulator mode when `ABDM_CLIENT_ID`/`ABDM_CLIENT_SECRET` are absent; preserve honest simulator status. |
| **FHIR R4 / HL7 v2** | `services/integrations/fhir.ts`, `hl7.ts`, `integrations.ts` (`/fhir/r4/Patient/:id`, `/Encounter/:id`, `/Bundle`) | **Partial** | Add `GET /fhir/r4/DiagnosticReport/:sampleId` for verified lab results. |
| **Notifications & Teleconsultation** | `services/notifications.ts`, `notificationDeliveryService.ts`, `telemedicine.ts` (Jitsi Meet embed + consent) | **Implemented** | Reused directly; SMS/Email providers remain simulator-logged unless SMTP/Twilio env vars are configured. |
| **Integration Monitoring** | `GET /integrations/status` | **Partial** | Add `GET /integrations/logs` with sensitive-data redaction and transaction status tracking. |
