# Analytics, Reporting & Intelligence — Repository Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Development Branch:** `feature/phase-9-analytics-intelligence`  
**Isolated Worktree:** `C:/Atriowings/hms-analytics-worktree` (actual local worktree folder)  
**Starting Baseline SHA:** `5217f42690f6a748ad2bbef6e9f906ad38f9febb8f` (`padhma-priya`)  
**Parallel Isolation:** Isolated from active Stage 8 uncommitted changes in `C:/Atriowings/enterprise-HMS-` (`patientPortal.ts`, `portal/`, `PATIENT_EXTERNAL_INTEGRATIONS_AUDIT.md`).

---

## 1. Existing Analytics and Reports
- **`apps/api/src/routes/analytics.ts`** (797 lines):
  - `GET /api/v1/analytics/kpis`: Clinical census, bed occupancy, today's encounters/OPD/emergency/dispenses, billed/collected/outstanding AR, ALOS (capped at `take: 100`), mortality rate, diagnostics TAT (capped at `take: 50`).
  - `GET /api/v1/analytics/dashboard`: Today's operational counts, hourly distribution (`8:00`–`19:00`), queue on-time `<= 30m` percentage, recent 10 `AuditLog` entries.
  - `GET /api/v1/analytics/mis-pack`: Top 10 departments by encounter count & `BillItem` revenue, top 10 prescribed medications.
  - `GET /api/v1/analytics/trends`: Daily trends (encounters, billed, collected) for `N` days.
  - `GET /api/v1/analytics/reports/billing-summary`: Bills, payments (excluding `ADVANCE`), refunds, `byBillType`, `byPaymentMethod`, `netCollections`.
  - `GET /api/v1/analytics/reports/inventory-summary`: Active SKUs, batches, units, cost/selling value, expired/near-expiry (`90d`), low-stock, last 500 `InventoryLedger` movements.
  - `GET /api/v1/analytics/reports/pharmacy-summary`: Last 200 dispensings, completed/returned counts, controlled substance count, top 10 dispensed products.
  - `GET /api/v1/analytics/reports/diagnostics-summary`: Lab order items, lab sample status breakdown, pending `CriticalResult` count, radiology studies by modality & status.
  - `POST /api/v1/analytics/export`: Sync `json`/`csv` (6-line generic summary only) or async `workerQueue.enqueue('report_generation', ...)`.
- **`apps/api/src/routes/finance.ts`**:
  - `GET /api/v1/finance/trial-balance`, `GET /api/v1/finance/ap-ar-summary` (`/aging-summary`), `GET /api/v1/finance/reconciliation`, `GET /api/v1/finance/reports/summary` (comprehensive revenue, collections, ageing `0-30`/`31-60`/`61-90`/`90+`, branch, cashier, refunds, claims).

## 2. Existing Dashboards
- **`apps/web/src/app/(dashboard)/analytics/page.tsx`** (638 lines):
  - 4 tabs (`kpis`, `mis`, `trends`, `reports`) + Export modal (`json`/`csv`, sync/async).
  - No date-range filter UI, no department/branch filter UI, no previous-period comparison, no drill-down tables, no custom report builder UI, no scheduled reports UI, no PDF/XLSX export.

## 3. Existing Data Sources (Stages 1–7)
- **Patients & Scheduling:** `Patient`, `Appointment`, `Queue`, `FollowUp`
- **OPD / IPD / Clinical:** `Encounter`, `VitalRecord`, `EncounterNote`, `EncounterDiagnosis`, `Prescription`, `PrescriptionItem`, `Admission`, `Ward`, `Bed`, `BedAllocation`, `NursingAssessment`, `IntakeOutput`, `DoctorRound`, `DischargeSummary`, `EmergencyVisit`, `IcuFlowsheet`, `SurgeryRequest`, `Surgery`
- **Billing & Finance:** `Bill`, `BillItem`, `Payment`, `Refund`, `CreditNote`, `Claim`, `InsurancePolicy`, `ChartOfAccount`, `JournalEntry`, `JournalLine`
- **Inventory & Procurement:** `Product`, `InventoryBatch`, `InventoryLedger`, `PurchaseRequest`, `PurchaseOrder`, `GoodsReceipt`, `SupplierReturn`, `StockAdjustment`, `StockTransfer`
- **HR & Assets:** `Employee`, `AttendanceRecord`, `Shift`, `ShiftAssignment`, `LeaveRequest`, `Payslip`, `PayrollRun`, `Asset`, `MaintenanceTask`
- **Diagnostics & Specialized Depts:** `InvestigationOrder`, `InvestigationOrderItem`, `LabSample`, `LabResult`, `LabQcLog`, `CriticalResult`, `RadiologyStudy`, `BloodComponent`, `BloodIssue`, `BloodReaction`, `BloodDonation`, `SterilizationCycle`, `CssdTray`, `DialysisSession`, `PhysioTreatmentPlan`, `PhysioSession`

## 4. Existing Calculation Services
- `apps/api/src/utils/money.ts`: `roundMoney()` for deterministic currency rounding.
- `apps/api/src/routes/finance.ts`: `GET /reports/summary`, `/trial-balance`, `/reconciliation` (authoritative GL & billing ageing).
- `apps/api/src/routes/analytics.ts`: Inline calculations (no shared analytics service layer yet).

## 5. Existing Export & Background Job Functionality
- **`apps/api/src/services/pdf-engine.ts`**: `PdfEngine` using `pdfkit` (`A4`, header branding, tables/sections). Supports `invoice`, `receipt`, `prescription`, `lab_report`, `radiology_report`, `discharge_summary`, `wristband`, `barcode_label` — lacks analytics report PDF template (`analytics_report`).
- **`apps/api/src/services/worker.ts`**: `workerQueue` (`BullMQ` + `InMemoryWorkerSimulator`) already defines `JobType`: `'report_generation'` and `'scheduled_exports'`.
- **XLSX Export:** Not yet implemented (`apps/api/package.json` has `pdfkit` and `zod`; a clean lightweight OOXML/SpreadsheetML or CSV/PDF generator can be added without unvetted dependencies).

## 6. Existing Authorization Model
- `apps/api/src/utils/standardRoles.ts`: Defines `'analytics.view'`, `'finance.ledger.view'`, `'hr.employees.manage'`, `'bloodbank.donors.read'`, `'cssd.cycles.read'`, etc.
- Currently all routes in `analytics.ts` only check `requirePermission('analytics.view')` — they do not enforce domain-sensitive guards (e.g., `finance.ledger.view` for GL/profitability/payroll expenditure, `hr.employees.manage` for HR/salary details, `bloodbank.donors.read` for donor details, or export/custom-report/schedule permissions).

## 7. Existing Tenant-Isolation Safeguards
- `req.prismaTenant` enforces tenant isolation across Prisma operations (`packages/database/src/tenancy.ts`).
- **Gap found in `analytics.ts`:** Lines 18–21, 166–167, and 743–744 call raw `prisma.bed.count({ where: { ward: { tenantId } } })` instead of `req.prismaTenant.bed.count(...)`, and `req.prismaTenant.role.count()` does not scope to tenant.

## 8. Missing Reports and Analytics
- Executive dashboard date-range, branch/department filtering, and previous-period comparisons.
- Dedicated Financial Analytics (revenue by period/dept/service/doctor, collections by method, ageing, refunds/discounts/credit notes/advances, GL revenue vs expense).
- Patient Analytics (new vs returning, visit frequency, age-group distribution, admission/discharge/readmission, follow-up completion, waiting time).
- OPD Analytics (walk-in vs scheduled, cancellation/no-show rates, waiting time, consultation duration, peak hours, doctor/dept workload).
- IPD Analytics (ward/dept/ICU occupancy, ALOS, discharge turnaround, transfer-safe occupancy without double-counting).
- Clinical & Quality Analytics (encounter/ER/ICU/OT/MAR volume, discharge summary completion, critical-result ack time, diagnostic TAT).
- Lab, Radiology, Blood Bank, CSSD, Dialysis, and Physiotherapy analytics.
- Procurement & Inventory deep analytics (by category/location, supplier returns, PO turnaround, receipt expenditure).
- HR & Asset analytics (staffing, attendance/absenteeism/late/overtime, leave, payroll totals, asset inventory/status/maintenance).
- Custom Report Builder (allowlisted field registry, filter/group/sort, saved reports, pagination, zero raw SQL).
- Scheduled Reports (persisted schedule definitions, frequency, authorized recipients, execution history, failure/retry tracking).
- Export formats: Branded PDF + XLSX + CSV matching the exact authorized on-screen dataset.
- Stage 8 extension points (patient portal, ABHA/ABDM, teleconsultation, external claims) documented without hard dependencies.

## 9. Data-Quality Limitations
- `infectionRatePercent: 0` in `GET /kpis` is a hardcoded zero placeholder because no structured HAI (Hospital-Acquired Infection) surveillance table exists in `schema.prisma` — must be removed/replaced with `null` / `"NOT_TRACKED"` or a clearly documented unavailable indicator rather than fabricating `0%`.
- `today.setHours(0, 0, 0, 0)` in `analytics.ts` uses host local timezone instead of consistent UTC day boundaries.
- Machine-level radiology utilization and depreciation accounting are not tracked in `schema.prisma` and will be explicitly noted as unsupported rather than fabricated.
- Predictive forecasting: only simple, clearly labelled historical moving-average / linear trend projections will be offered where >= 3 data points exist, never clinical predictions or fabricated AI numbers.

## 10. Performance Issues
- `GET /kpis` and `GET /reports/billing-summary` load all `Bill` rows via `findMany` and sum in JS instead of using Prisma `aggregate` / `groupBy`.
- `GET /mis-pack` runs an N+1 loop (`departments.map` issuing `encounter.count` + `billItem.aggregate` per department).
- `GET /kpis` caps ALOS at `take: 100` and TAT at `take: 50`, which skews metrics on larger datasets.
- No short-lived tenant-scoped response caching for heavy non-sensitive aggregate queries (with explicit cache invalidation / bypass for live financial reconciliation).

## 11. Duplicate or Inconsistent Calculations
- `analytics.ts` (`/reports/billing-summary`) and `finance.ts` (`/reports/summary`) both compute billed, collected, outstanding, and refunds independently. A shared `analyticsService` / `financialAnalytics` helper should unify billing & GL metrics so all reports reconcile 1:1.

## 12. Recommended Implementation Sequence
1. **Stage 2 — Analytics Foundation:** Shared date-range/period-comparison utilities, tenant-aware aggregation helpers (`req.prismaTenant`), Prisma schema models for `SavedReport`, `ScheduledReport`, `ScheduledReportRun`, plus granular `analytics.*` permissions in `standardRoles.ts`.
2. **Stage 3–7 — Domain Analytics Services & Endpoints:** Executive KPIs, Financial, Billing, Patient, OPD, IPD, Clinical/Quality, Lab, Radiology, Blood Bank, CSSD, Dialysis/Physio, Inventory, Procurement, HR, Assets, and Historical Trend Forecasting.
3. **Stage 8 — Custom Report Builder & Multi-Format Exports:** Allowlisted field registry (no raw SQL), saved reports CRUD/execution, branded PDF (`PdfEngine`), CSV, and XLSX exports enforcing identical permissions.
4. **Stage 9 — Scheduled Reports & Performance:** Persisted schedule management, recipient authorization, `workerQueue` execution & retry tracking, N+1 elimination, and short-TTL tenant-scoped caching.
5. **Stage 10 — Frontend Dashboards & Full Verification:** Complete `/analytics` workspace (Executive, Financial, Clinical/OPD/IPD, Diagnostics & Specialized, Inventory/Procurement/HR/Assets, Custom Report Builder, Scheduled Reports), comprehensive Vitest suites, `check:integrity`, builds, and CI verification.
