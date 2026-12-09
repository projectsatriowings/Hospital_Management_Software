# Agent 3 — OPD Scheduling, Queue & Consultation Module Audit

- **Branch:** `padhma-priya`
- **Starting Baseline SHA:** `1f88701071ef2d9890a53270fbc28858cdb0bb6`
- **Scope:** OPD Scheduling (`/appointments`), OPD Queue (`/queue`), and OPD Consultation (`/opd/consultation/[id]`) frontend + dedicated tests.

---

## 1. Backend API Contracts Reviewed

### Scheduling & Queue (`apps/api/src/routes/scheduling.ts`)
- `GET /api/v1/scheduling/doctors` — returns active doctors scoped to `req.hospitalId` / `req.tenantId` (`id`, `name`, `specialization`, `departmentId`, `departmentName`, `branchId`, `branchName`).
- `GET /api/v1/scheduling/departments` — returns active departments scoped to `req.hospitalId` / `req.tenantId` (`id`, `name`, `code`, `branchId`).
- `GET /api/v1/scheduling/slots?doctorId=...&date=YYYY-MM-DD&branchId=...` (`scheduling.appointments.read`) — generates slots from `DoctorSchedule` with `status` (`AVAILABLE`, `BOOKED`, `OVERBOOKING_AVAILABLE`), `bookedCount`, `isAvailable`.
- `GET /api/v1/scheduling/appointments` (`scheduling.appointments.read`) — supports `doctorId`, `patientId`, `date`, `status`, `branchId`.
- `POST /api/v1/scheduling/appointments` (`scheduling.appointments.create`) — validates `patientId`, `doctorId`, `departmentId`, `branchId`, `appointmentDate`, `startTime`, `endTime`, `type`, `reason`; enforces overlap/overbooking rules.
- `PUT/POST /api/v1/scheduling/appointments/:id/reschedule` (`scheduling.appointments.update`) — updates date/startTime/endTime and optional `reason`.
- `PUT/POST /api/v1/scheduling/appointments/:id/cancel` (`scheduling.appointments.update`) — sets `CANCELLED` with `reason`.
- `POST /api/v1/scheduling/appointments/:id/check-in` (`scheduling.queue.manage`) — blocks `CANCELLED`/`COMPLETED` (400) and duplicate check-in (`ARRIVED` or existing queue entry → 409).
- `GET /api/v1/scheduling/queue` (`scheduling.queue.read`) — supports `branchId`, `doctorId`, `status`, `date`; returns `patient`, `doctor.user`, `department`, `appointmentId`, `checkInTime`, `calledTime`, `consultStartTime`, `consultEndTime`.
- `PUT /api/v1/scheduling/queue/:id/status` (`scheduling.queue.manage`) — enforces `ALLOWED_QUEUE_TRANSITIONS`:
  - `WAITING` → `CALLED`, `IN_CONSULTATION`, `CANCELLED`, `NO_SHOW`
  - `CALLED` → `IN_CONSULTATION`, `COMPLETED`, `CANCELLED`, `NO_SHOW`, `WAITING`
  - `IN_CONSULTATION` → `COMPLETED`, `CANCELLED`
  - `COMPLETED` / `CANCELLED` / `NO_SHOW` → `[]`
- `GET /api/v1/scheduling/queue/display` — returns `displayBoard` (`nowCalling`, `nextTokens`, `recentlyCompleted`).

### OPD Consultation (`apps/api/src/routes/opd.ts`)
- `GET /api/v1/opd/encounters` (`opd.consultation.read`) — supports `patientId`, `doctorId`, `status`, `date`.
- `POST /api/v1/opd/encounters` (`opd.consultation.create`) — creates/reuses open encounter (`OPD`, `EMERGENCY`, `FOLLOW_UP`, `TELECONSULT`).
- `GET /api/v1/opd/encounters/:id` (`opd.consultation.read`) — returns full encounter with `patient` (allergies, alerts, identifiers, emergencyContacts), `doctor.user`, `department`, `branch`, `vitals`, `clinicalHistory`, `examinations`, `notes`, `diagnoses`, `prescriptions.items`, `investigations.items`, `referrals`, `certificates`, `followUps`, and `patientBanner`.
- `POST /api/v1/opd/encounters/:id/vitals` (`opd.consultation.create`) — guarded by `assertOpenEncounter`.
- `POST /api/v1/opd/encounters/:id/soap` (`opd.consultation.create`) — guarded by `assertOpenEncounter`; upserts `ClinicalHistory`, creates `ClinicalExamination` and `EncounterNote` (`ASSESSMENT_PLAN`).
- `POST /api/v1/opd/encounters/:id/diagnoses` (`opd.consultation.create`) — guarded by `assertOpenEncounter`.
- `POST /api/v1/opd/encounters/:id/prescriptions` (`opd.prescriptions.create`) — guarded by `assertOpenEncounter`; checks drug-allergy conflicts (`400 DRUG_ALLERGY_CONFLICT` unless `overrideAllergyAlerts: true`).
- `POST /api/v1/opd/encounters/:id/close` (`opd.consultation.update`) — rejects already `COMPLETED` or `CANCELLED` (`400 ENCOUNTER_ALREADY_CLOSED`); sets `COMPLETED`, completes linked appointment & queue, posts `CONSULT-OPD` charge, emits `encounter.closed`.

---

## 2. Frontend Gaps Identified

### A. Appointment Scheduling (`apps/web/src/app/(dashboard)/appointments/page.tsx`)
1. **No Calendar / Day-Agenda View:** Only a flat table exists; needs a Calendar/List view toggle with a day/date-grouped schedule view.
2. **Missing Filters:** Only `date` and `status` filters exist; missing `doctorId`, `branchId`, and patient/MRN search filters.
3. **No Slot Selection (`GET /scheduling/slots`):** Booking and rescheduling hardcode `09:00–09:15` and `10:00–10:15` UTC instead of querying `schedulingApi.getSlots(doctorId, date, branchId)` and letting the user pick an available slot (with manual fallback if no schedule is configured).
4. **No Appointment Detail View:** No modal/drawer to inspect full appointment details, reason, notes, and timestamps.
5. **Duplicate Submission & Feedback:** Check-in button has no per-row loading guard; validation/API errors use `alert()` instead of inline feedback banners; permissions (`scheduling.appointments.create`, `scheduling.appointments.update`, `scheduling.queue.manage`) are not checked in UI.

### B. OPD Queue (`apps/web/src/app/(dashboard)/queue/page.tsx`)
1. **Invalid Transition Exposed:** `IN_CONSULTATION` rows render a `NO_SHOW` button, which the backend rejects (`ALLOWED_QUEUE_TRANSITIONS.IN_CONSULTATION = ['COMPLETED', 'CANCELLED']`).
2. **Missing Valid Transitions:** `WAITING` lacks `CANCELLED` / direct `Start Consult`; `CALLED` lacks `Return to Waiting` (`WAITING`) and `CANCELLED`; `IN_CONSULTATION` lacks `CANCELLED`.
3. **Missing Filters & Details:** No `doctorId`, `status`, or `date` filters; missing `calledTime` / `consultStartTime` / `consultEndTime` and linked appointment/encounter indicators.
4. **Concurrent / Stale State:** No per-row in-flight lock (`updatingId`) on status transitions or start/open consult; uses `alert()` on errors.

### C. OPD Consultation (`apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx`)
1. **Read-Only Guard Incomplete:** Only checks `encounter.status === 'COMPLETED'` on the Close button; `CANCELLED` encounters are not locked, and clinical forms (Vitals, SOAP, Diagnosis, Prescription) remain editable after closure.
2. **No Saved vs Unsaved Tracking:** Doctors have no dirty-state indicators for Vitals, SOAP, Diagnosis, or Prescription sections.
3. **Hardcoded Diagnosis Default:** Diagnosis form pre-fills `J06.9` / `Acute upper respiratory infection, unspecified` instead of starting clean.
4. **Incomplete History & Banner Hydration:** `patientBanner` uses `pb.id` (backend sends `pb.patientId`) and does not guard against malformed `pb.name`; `pastMedical`, `pastSurgical`, `examinationFindings`, and `assessmentPlan` are not hydrated from `encounter` on load.
5. **Completion Confirmation & Feedback:** Uses `window.confirm`/`alert` instead of a structured completion confirmation dialog showing recorded clinical summary; API errors use `alert()` instead of inline banners that preserve entered data.
6. **Coordination Note:** Existing `OPD Follow-Up Plan & History` section (added by peer agent) must be preserved intact.

---

## 3. Backend Defects Observed (Documented — Not Modified)

1. **`apps/api/src/routes/opd.ts:420`:** `patientBanner.name` contains an escaped template literal `` `\${p.firstName} \${p.lastName}` ``, returning a literal string instead of the patient's name. Frontend will fall back to `encounter.patient.firstName` + `lastName` when `pb.name` contains `${`.
2. **`apps/api/src/routes/opd.ts:930`:** `POST /encounters/:id/close` posts `unitPrice: 50.0` to `chargeCapturePort.postCharge` while returning `chargeAmount: 150.0` in the response payload.
3. **`apps/api/src/routes/scheduling.ts:782`:** `GET /queue` normalizes `date` via `new Date(date)` + `setUTCHours(0,0,0,0)`, which assumes `YYYY-MM-DD` UTC alignment.
