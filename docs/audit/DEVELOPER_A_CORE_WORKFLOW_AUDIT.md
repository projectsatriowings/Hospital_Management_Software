# Developer A — Core & Clinical Workflow Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Feature Branch:** Developer A Core Workflows Feature Branch    
**Security Baseline Ancestor:** `aed470bdd6cd5b8033d47e74900b2c4f57d51c02`  

This audit traces the actual frontend -> API -> service -> Prisma database -> response flows across Developer A's assigned core hospital, clinical, and limited department/staff workflows.

---

## 1. Workflow Classification Summary

| Workflow | Classification | Key Files Inspected | Actual Gaps / Findings |
| :--- | :--- | :--- | :--- |
| Patient registration & profile management | **COMPLETE** | `apps/api/src/routes/patients.ts`, `apps/web/src/app/(dashboard)/patients/page.tsx`, `apps/web/src/app/(dashboard)/patients/[id]/page.tsx` | Validation, Indian mobile/PIN/minor-guardian rules, emergency contacts, tenant/hospital ownership, and 360 profile retrieval work end-to-end. |
| Patient search & duplicate prevention | **PARTIAL** | `apps/api/src/routes/patients.ts` (`/duplicates`, `/merge`) | Duplicate detection works, but `POST /patients/merge` executes 5 sequential `updateMany`/`update` queries outside a database transaction (`$transaction`) and skips merging `prescriptions`, `admissions`, `bills`, and `documents`. |
| OPD appointments, queue & display | **PARTIAL** | `apps/api/src/routes/scheduling.ts`, `apps/web/src/app/(dashboard)/appointments/page.tsx`, `queue/page.tsx` | `POST /appointments/:id/check-in` does not guard against `CANCELLED`/`COMPLETED` or duplicate check-ins and runs queue creation + appointment update non-transactionally. `PUT /queue/:id/status` does not validate status transitions (e.g., `COMPLETED -> WAITING`). |
| Doctor consultation & encounter linkage | **PARTIAL** | `apps/api/src/routes/opd.ts`, `apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx` | Encounter creation/read/close work, but `POST /encounters/:id/diagnoses` lacks explicit encounter ownership/status guard (allows adding diagnoses to `COMPLETED` encounters) and `POST /encounters/:id/close` allows double-closing an already `COMPLETED` encounter (double charge capture). |
| IPD admission & bed/ward allocation | **PARTIAL** | `apps/api/src/routes/ipd.ts`, `apps/web/src/app/(dashboard)/ipd/admissions/page.tsx`, `ipd/bed-board/page.tsx` | `POST /admissions/:id/allocate-bed` runs multi-step bed release/allocation/status updates outside a transaction and does not reject `DISCHARGED`/`CANCELLED` admissions. |
| Nursing observations & patient transfer | **PARTIAL** | `apps/api/src/routes/ipd.ts`, `apps/web/src/app/(dashboard)/ipd/nursing/page.tsx`, `ipd/chart/[id]/page.tsx` | `GET /admissions/:id/nursing-assessments` and `GET /admissions/:id/intake-output` require `ipd.nursing.create` instead of `ipd.nursing.read`. `POST /admissions/:id/transfer` runs outside a transaction, does not block transferring `DISCHARGED` admissions, lacks cross-branch bed validation (`targetBed.ward.branchId !== admission.branchId`), and does not support inter-department transfer (`toDepartmentId`). |
| IPD discharge workflow | **PARTIAL** | `apps/api/src/routes/ipd.ts` (`POST /admissions/:id/discharge`, `billing-clearance`) | Billing clearance check works (coordinating with Developer B's `Bill` records), but bed release, housekeeping task creation, encounter closure, and admission `DISCHARGED` update run outside a transaction; fallback `branch.findFirst()` without hospital filter exists on line 1260. |
| Medical history, vitals, clinical notes & diagnoses | **COMPLETE** (with `opd.ts` status guard needed) | `apps/api/src/routes/opd.ts` (`/vitals`, `/soap`, `/diagnoses`) | `VitalRecord`, `EncounterNote`, `ClinicalHistory`, `ClinicalExamination`, and `EncounterDiagnosis` persist and render in consultation & timeline views; needs `COMPLETED` encounter mutation guard. |
| Prescriptions & medication orders | **COMPLETE** | `apps/api/src/routes/opd.ts` (`/prescriptions`), `apps/api/src/routes/ipd.ts` (`/medication-orders`, `/mar/:id/administer`) | Drug-allergy cross-reactivity check + mandatory override rationale work on OPD; 5-rights MAR verification works on IPD. |
| Care plans & follow-up | **COMPLETE** | `packages/database/prisma/schema.prisma` (`CarePlan`, `CarePlanItem`, `FollowUp`), `apps/api/src/routes/opd.ts`, `ipd.ts`, `apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx`, `apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx` | Full backend APIs and frontend UIs integrated with permission-aware controls, loading/empty/error/success states, and closed-admission/closed-encounter locks. |
| Clinical alerts & workflow safeguards | **COMPLETE** | `apps/api/src/routes/patients.ts` (`/:id/alerts`, `/:id/allergies`, `/:id/nkda`), `opd.ts` | Allergy/NKDA and patient alerts persist and feed drug-allergy checks. |
| Department, staff & doctor read endpoints (limited admin) | **COMPLETE** | `apps/api/src/routes/departments.ts`, `staff.ts`, `doctors.ts`, `apps/api/src/utils/standardRoles.ts` | Added `departments.read`, `doctors.read`, `staff.read` permissions, enforced `requireAnyPermission` on `GET /` and `GET /:id`, and enforced hospital scope on `GET /:id`. |

---

## 2. Prioritized Implementation Plan

### P0 Gaps Targeted Now
1. **Transactional Patient Merge (`patients.ts`)**: Wrap `POST /patients/merge` in `prisma.$transaction` with `createTenantClient`, merge clinical/encounter/appointment/allergy/alert/document/prescription/admission records atomically, and write an `AuditLog` entry.
2. **Scheduling & Queue State-Transition & Transaction Safeguards (`scheduling.ts`)**:
   - Guard `POST /appointments/:id/check-in` against `CANCELLED` / `COMPLETED` / duplicate `ARRIVED` check-in, and wrap queue creation + appointment update in a transaction.
   - Enforce valid queue status transitions in `PUT /queue/:id/status` (`WAITING -> CALLED | IN_CONSULTATION | CANCELLED | NO_SHOW`, `CALLED -> IN_CONSULTATION | COMPLETED | CANCELLED | NO_SHOW`, `IN_CONSULTATION -> COMPLETED | CANCELLED`).
3. **OPD Encounter Status & Ownership Guards (`opd.ts`)**:
   - Guard `POST /encounters/:id/diagnoses`, `vitals`, `soap`, and `prescriptions` against closed/completed encounters and verify encounter ownership.
   - Make `POST /encounters/:id/close` idempotent/reject double-close (`400 ENCOUNTER_ALREADY_CLOSED`) so duplicate consultation charges are never posted.
4. **IPD Bed Allocation, Transfer & Discharge Hardening (`ipd.ts`)**:
   - Wrap `allocate-bed`, `transfer`, and `discharge` in tenant-scoped transactions.
   - Block `allocate-bed` and `transfer` on `DISCHARGED`/`CANCELLED` admissions.
   - Enforce `targetBed.ward.branchId === admission.branchId` on `transfer`, support optional `toDepartmentId` (inter-department transfer updating `admission.departmentId` after validating branch ownership), and remove the unscoped `branch.findFirst()` fallback in `discharge`.
   - Fix `GET /admissions/:id/nursing-assessments`, `GET /admissions/:id/intake-output`, and `GET /admissions/:id/rounds` permission checks to accept `read` permissions (`ipd.nursing.read`, `ipd.rounds.read`, `ipd.admissions.read`).

### P1 Gaps Targeted Now
1. **IPD Care Plans (`ipd.ts`)**: Add `POST /admissions/:id/care-plans`, `GET /admissions/:id/care-plans`, and `PATCH /care-plans/:planId/items/:itemId` using `CarePlan` and `CarePlanItem` with tenant/admission ownership validation.
2. **OPD Follow-Up Endpoints (`opd.ts`)**: Add `POST /encounters/:id/follow-ups` and `GET /follow-ups` backed by `FollowUp` so clinicians can schedule and retrieve structured follow-up plans.
3. **Read Permissions on `departments.ts`, `staff.ts`, `doctors.ts`**: Keep existing clinical read access intact while requiring authentication (already enforced) and documenting read scope. (Avoid breaking existing scheduling/dashboard callers that lack explicit `departments.read` unless tested.)

### P2 Gaps Deferred
- External HL7/FHIR clinical decision support rules engine.
- Non-essential UI redesign.
