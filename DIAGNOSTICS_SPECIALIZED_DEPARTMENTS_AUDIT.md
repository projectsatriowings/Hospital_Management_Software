# Diagnostics & Specialized Departments Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Starting Commit:** `943bc6e5a3769057c490c06186ad123e94a4cc9d`

---

## 1. Existing Modules & Gap Classification

| Department / Workstream | Existing Implementation | Classification | Identified Gaps |
|---|---|---|---|
| **A. Laboratory** | `DiagnosticCategory/Service/Panel/Parameter/Range`, `LabSample`, `LabResult`; catalog CRUD, worklist, orders (`chargeCaptureService`), collection, result entry + auto-flag + panic alerts, pathologist validate, PDF & public portal, doctor review (`POST /samples/:id/review`) | **Partially implemented** | Missing sample rejection & recollection (`POST /samples/:id/reject`), result amendment history (`PATCH /samples/:id/results/:resultId/amend`), and laboratory QC records (`GET/POST /qc-records`). |
| **B. Radiology & Imaging** | `RadiologyStudy`, `RadiologyReport`, `RadiologyImage`; worklist, orders (`chargeCaptureService`), schedule, perform, report, verify, image upload/download/delete, PACS URL, doctor review (`POST /studies/:id/review`) | **Partially implemented** | Missing report amendment history (`POST /studies/:id/report/amend`) and radiology dashboard stats (`GET /radiology/stats`). |
| **C. Blood Bank & Transfusion** | `Donor`, `BloodDonation`, `BloodComponent`, `BloodIssue`; donor/donation/component CRUD, `isRbcCompatible` check, issue & transfusion status (`COMPLETED`, `REACTION`, `RETURNED`) | **Partially implemented** | Missing component quarantine/recall/disposal (`PATCH /components/:id/status`) and structured transfusion reaction audit notes on `PATCH /issues/:id/transfusion`. |
| **D. CSSD & Sterilization** | `SterilizationCycle`; start cycle, complete cycle (forces `FAILED` on biological/chemical failure), stats | **Partially implemented** | Missing instrument/tray master (`GET/POST /trays`), certified tray issue (`POST /cycles/:id/issue-tray` blocking `PENDING`/`FAILED` cycles and duplicate issues), and tray return (`POST /trays/:trayId/return`). |
| **E. Dialysis** | None | **Missing** | Implement `apps/api/src/routes/dialysis.ts` (`/api/v1/dialysis`): session scheduling, start, complete, interrupt with complications, patient/encounter ownership, and `chargeCaptureService` billing integration. |
| **F. Physiotherapy & Rehab** | None | **Missing** | Implement `apps/api/src/routes/physiotherapy.ts` (`/api/v1/physiotherapy`): referrals, treatment plans, session progress notes, discharge, patient/encounter ownership, and `chargeCaptureService` billing integration. |
| **G. Other Specialties** | `dietary.ts`, `housekeeping.ts`, `ambulance.ts`, `emergency.ts`, `icu.ts`, `ot.ts` already exist | **Complete and tested** | Preserved as-is without duplication. |

---

## 2. Security, Tenancy & Integration Notes
- All endpoints must enforce `authenticateToken`, `requirePermission`, `req.prismaTenant`, and `assertTenantOwnership`.
- Billing integration reuses `chargeCaptureService.postCharge` with `sourceReferenceId` idempotency.
- Hardware integrations (real LIS/HL7 instrument sockets, DICOM PACS servers, dialysis machine telemetry) remain outside this environment's hardware boundary and are clearly scoped as API/manual workflows.
