# Developer A — Stage 2A Core Clinical Workflow Completion Plan

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Baseline Commit:** `1f88701071ef2d9890a53270fbcf28858cdb0bb6`  
**Accepted Security Baseline:** `aed470bdd6cd5b8033d47e74900b2c4f57d51c02`  

---

## 1. Current Gap Assessment

| Item | Current Status | Gap Identified | Target Action |
| :--- | :--- | :--- | :--- |
| OPD Follow-Up UI (`opd/consultation/[id]`) | **MISSING** (API exists) | `opdApi` and `apps/web/src/app/(dashboard)/opd/consultation/[id]/page.tsx` lack follow-up scheduling form and follow-up history list. | Add `createFollowUp` and `getFollowUps` to `opdApi` and integrate Follow-Up section (with date/reason validation, duplicate-submit guard, loading/empty/error/success states, and permission check) into the consultation workspace. |
| IPD Care Plans UI (`ipd/chart/[id]`) | **MISSING** (API exists) | `ipdApi` and `apps/web/src/app/(dashboard)/ipd/chart/[id]/page.tsx` lack Care Plan tab, creation modal, item status transitions, and discharged/cancelled edit lock. | Add `getCarePlans`, `createCarePlan`, `updateCarePlanItem` to `ipdApi` and add a `Care Plans` tab to `ipd/chart/[id]/page.tsx` with loading/empty/error/success states and discharged/cancelled lock. |
| Granular Read Permissions (`departments`, `staff`, `doctors`) | **PARTIAL** | `departments.read`, `staff.read`, `doctors.read` do not exist in `standardRoles.ts`, and `GET /` & `GET /:id` on `departments.ts`, `staff.ts`, `doctors.ts` have no `requireAnyPermission` or `GET /:id` branch/hospital check. | Add `departments.read`, `staff.read`, `doctors.read` to `standardRoles.ts`, assign to appropriate clinical/admin roles, enforce `requireAnyPermission` on `GET /` & `GET /:id`, and enforce hospital/branch scope on `GET /:id`. |
| End-to-End 4-Journey Test Coverage | **PARTIAL** | Existing tests cover slices, but full E2E Journey 1 (Registration -> OPD close), Journey 2 (Follow-Up), Journey 3 (Full IPD lifecycle -> Discharge), and Journey 4 (Patient Merge + dependent transfer verification) need dedicated E2E assertions including negative cases. | Expand `tests/core-clinical-workflows.test.ts` with all 4 complete journeys and granular read-permission positive/negative/cross-tenant/cross-branch tests. |

---

## 2. Coordination & Security Guardrails
- Do NOT modify Developer B modules (`laboratory`, `radiology`, `pharmacy`, `inventory`, `procurement`, `billing`, `finance`).
- Only make minimal, additive changes to shared `apps/web/src/lib/api.ts` (appending `opdApi` and `ipdApi` methods) and `apps/api/src/utils/standardRoles.ts` (adding `.read` permissions).
- Preserve all Stage 1 tenant isolation (`req.prismaTenant`, `assertTenantOwnership`), HttpOnly cookie/CSRF rules, and audit logging.
