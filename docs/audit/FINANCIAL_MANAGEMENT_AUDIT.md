# Financial Management Repository Audit Report

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Starting Commit:** `1f876510b7e2e9e8cf7a2689bb22d9d5e54fbb9d`

---

## 1. Existing Capabilities & Reuse Matrix

| Workstream | Existing Implementation | Status | Identified Gaps |
|---|---|---|---|
| **A. Centralised Billing** | `chargeCaptureService.ts` (`postCharge` with `sourceModule`+`sourceRefId` idempotency, `createBillWithUniqueNumber`), `billing.ts` (`POST /bills`, `POST /bills/:id/items`, `POST /bills/:id/finalize`, `POST /bills/:id/cancel`) | **Partial** | Missing controlled bill-item reversal (`POST /bills/:id/items/:itemId/reverse`) and IPD admission bill consolidation (`POST /bills/consolidate-admission/:admissionId`). |
| **B. Invoices & Documents** | `Bill.billNumber` (`INV-YYYYMMDD-XXXX`), `POST /bills/:id/finalize`, `GET /bills/:id/invoice-pdf` (`pdfService.generateInvoicePdf`) | **Partial** | Missing controlled Credit Notes / adjustment documents (`POST /bills/:id/credit-notes`, `GET /credit-notes`) for finalized invoices. |
| **C. Payments & Receipts** | `POST /bills/:id/payments`, `POST /payments/:id/refund`, `GET /advances`, `POST /advances`, `POST /bills/:id/apply-advance`, `POST /bills/:id/pay-online`, `POST /bills/:id/pay-online/verify`, `POST /payments/webhook`, `GET /payments/:id/receipt-pdf` | **Partial** | Missing multi-bill advance/payment allocation (`POST /payments/allocate`). |
| **D. Patient Accounts & Balances** | Bill `outstandingAmount` & `patientPayable` maintained via `withOutstanding()` and payment transactions; `GET /advances` aggregates deposits | **Partial** | Missing unified Patient Account Statement endpoint (`GET /patients/:patientId/account`) with billed/paid/outstanding/deposit/refund totals, ageing buckets, and transaction ledger. |
| **E. Insurance & TPA** | `InsuranceProvider`, `Tpa`, `PatientInsurance`, `Claim`, `ClaimSettlement` models; `insurance.ts` CRUD + `POST /claims/:id/settle` | **Partial** | `POST /pre-auth` was ephemeral (not persisted to DB, no list/approval/rejection); missing `PATCH /claims/:id/adjudicate` for pre-settlement approval/partial approval/rejection. |
| **F. Tariffs, Packages & Pricing** | `ChargeMaster`, `Tariff`, `TariffItem` models; `GET/POST /tariffs`, `GET /charges` | **Partial** | Missing tariff update/item-upsert endpoints and configurable Package definitions (`GET/POST /packages`). |
| **G. Discounts, Refunds & Credit Notes** | Line-level `discountAmount` on bill creation/item addition; `POST /payments/:id/refund` | **Partial** | Missing controlled bill-level discount application with category/reason/limit checks (`POST /bills/:id/apply-discount`), credit notes, and charge reversal. |
| **H. IPD Billing & Discharge** | `billingClearanceService.ts` (`evaluateBillsClearance`) integrated into `ipd.ts` discharge & `billing.ts` clearance | **Implemented** | Add admission bill consolidation support and verify all 6 bill statuses (`DRAFT`, `INVOICED`, `FINALIZED`, `PARTIALLY_PAID`, `PAID`, `CANCELLED`). |
| **I. Reconciliation & Cash Mgmt** | `GET /cashier/shifts/current`, `POST /cashier/shifts/open`, `POST /cashier/shifts/close`, `GET /finance/reconciliation` | **Partial** | Missing branch/cashier/unsettled-online breakdown in financial reconciliation & reporting. |
| **J. Financial Reports & Dashboards** | `GET /finance/trial-balance`, `GET /finance/aging-summary`, `GET /finance/reconciliation`, `analytics.ts` KPIs | **Partial** | Missing dedicated `GET /finance/reports/summary` with date/branch/department/category filters, billed vs collected vs outstanding separation, and ageing. |
| **K. Financial Frontend** | `billing/page.tsx`, `billing/invoices/page.tsx`, `billing/payments/page.tsx`, `billing/insurance/page.tsx`, `finance/ledger/page.tsx` | **Partial** | Need UI wiring for Credit Notes, Discounts, Patient Account Statements, Pre-Auth lifecycle & Claim Adjudication, and Financial Reports/Ageing. |
| **L. Backend & DB Integrity** | `packages/database/src/tenancy.ts`, `apps/api/src/utils/money.ts` (`roundMoney`, `calculateLineTotal`, `computeBillTotals`), pre-checked global uniques | **Implemented** | Maintain zero `P2002` inside `$transaction`, strict tenant/branch ownership, and decimal-safe `roundMoney` rounding. |

---

## 2. Data Model Decision
Existing Prisma models (`ChargeMaster`, `Tariff`, `TariffItem`, `Bill`, `BillItem`, `Payment`, `Refund`, `InsuranceProvider`, `Tpa`, `PatientInsurance`, `Claim`, `ClaimSettlement`, `ChartOfAccount`, `Journal`, `JournalLine`, `SystemSetting`, `AuditLog`) already cover core financial tables with full `tenancy.ts` isolation and `check-prisma-fk-coverage.ts` verification. Tenant-scoped structured records for Credit Notes, Packages, and Pre-Authorisations can be persisted cleanly using `SystemSetting` (matching the existing `cashier_shift_${userId}` pattern) alongside `AuditLog` entries and `Bill`/`Claim` transactional updates, avoiding unnecessary schema churn while preserving full tenant isolation.
