# Developer B — Operational Workflow Audit

**Repository:** `Hospital_Management_Software`  
**Branch:** Developer B operations feature branch (branched from `padhma-priya` at accepted security baseline `aed470bdd6cd5b8033d47e74900b2c4f57d51c02`)  
**Scope:** Operational Hospital Workflows, Financial Management, Inventory & Procurement, and Reporting & Analytics.

---

## Executive Summary

| Domain | Workflow | Classification | Primary Gaps |
|---|---|---|---|
| Laboratory | Test ordering -> sample collection -> results -> validation -> PDF report | **PARTIAL** | In-memory cross-tenant `criticalAlerts` store; missing status transition & duplicate-collection guards; no `$transaction` atomicity; no automatic charge capture; dashboard KPI/critical-alert contract mismatch |
| Radiology | Imaging order -> schedule/perform -> report -> verification -> PACS/images | **PARTIAL** | Verification succeeds without a `RadiologyReport`; missing status transition guards & `$transaction`; unused `ScheduleStudySchema`; `indication` vs `clinicalIndication` UI mismatch; no automatic charge capture or order creation UI |
| Pharmacy | Prescription queue -> FEFO dispensing -> stock deduction -> return/reversal | **PARTIAL** | `drugName` vs `medicationName` bug breaks Rx-to-product FEFO lookup; `/dispense` not atomic (`$transaction`) & vulnerable to negative stock races and duplicate Rx dispensing; `/returns` lacks item/qty validation against original dispensing & billing reversal |
| Inventory | Item master -> batch receipt -> FEFO tracking -> adjustments -> transfers | **PARTIAL** | No stock transfer endpoint (`TRANSFER_OUT`/`TRANSFER_IN`); `/batches` and `/adjustments` non-transactional with concurrency race; missing batch-product-location consistency check; no UI for product creation, ledger history, or transfers |
| Procurement | Suppliers -> Purchase Requests -> Purchase Orders -> Goods Receipts (GRN) | **PARTIAL** | `/orders` and `/goods-receipts` non-transactional; missing tenant/status guards on PR approval, PO creation, and GRN receipt; `GoodsReceipt` lacks `purchaseOrderId` link; UI omits PO-to-GRN & location selection |
| Billing & RCM | Charge capture -> invoices -> payments -> receipts -> refunds -> advances -> shifts | **PARTIAL** | `getInvoicePdfUrl` broken (`/pdf` vs `/invoice-pdf`); `INVOICED` vs `FINALIZED` mismatch; non-transactional payments allow overpayment & lost updates; missing Refunds & Advances endpoints/UI; non-persistent cashier shifts; missing `ChargeMaster` tenant scoping & idempotency |
| Discharge Dependency | IPD discharge billing clearance (shared boundary with Developer A) | **PARTIAL** | `ipd.ts` filters `status === 'FINALIZED'` while `billing.ts` sets `INVOICED`/`PARTIALLY_PAID`/`DRAFT`; `outstandingAmount` not consistently synced in DB |
| Financial Management | Chart of Accounts -> journals -> trial balance -> AP/AR -> reconciliation | **PARTIAL** | `finance/ledger/page.tsx` field mismatches (`entryDate`/`referenceNumber`/`debit` vs `date`/`reference`/`totalDebit`); `/journals` lacks tenant ownership check on `accountId`; `/ap-ar-summary` queries `FINALIZED` instead of `INVOICED`/`PARTIALLY_PAID`; no reconciliation endpoint |
| Insurance & Claims | Providers/TPAs -> patient policies -> pre-auth -> claims -> settlement | **PARTIAL** | Missing tenant ownership checks on `patientId`/`providerId`/`billId`; non-transactional claim settlement; `bill.status` & `patientPayable` not reconciled accurately on settle; pre-auth non-persistent (noted as later enhancement) |
| Reporting & Analytics | Operational KPIs -> MIS pack -> trends -> billing/inventory/pharmacy reports -> export | **PARTIAL** | Hardcoded `3.8` ALOS & `5` min pharmacy TAT fallbacks; cancelled bills included in revenue sums; missing dedicated billing/inventory/pharmacy summary reports; CSV export fails in browser `api.ts` JSON parser |

---

## Detailed End-to-End Trace & Findings

### 1. Laboratory Workflow
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/laboratory/page.tsx`, `apps/web/src/app/(dashboard)/laboratory/worklist/page.tsx`, `apps/web/src/app/(dashboard)/laboratory/catalog/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`laboratoryApi`)
- Backend: `apps/api/src/routes/laboratory.ts`
- Services/DB: `packages/database/prisma/schema.prisma` (`DiagnosticCategory`, `DiagnosticService`, `LabSample`, `LabResult`, `CriticalResult`, `CriticalResultAcknowledgment`), `apps/api/src/services/pdfService.ts`, `apps/api/src/services/integrations/analyzers.ts`

**Audit Findings:**
1. **Cross-tenant leak & non-persistent critical alerts:** `apps/api/src/routes/laboratory.ts` stores alerts in an in-memory array `criticalAlerts` (L163) instead of `CriticalResult` / `CriticalResultAcknowledgment` in Prisma. `GET /api/v1/laboratory/critical-results` (L844) returns all `UNACKNOWLEDGED` alerts across all tenants, and `POST /api/v1/laboratory/critical-results/:id/acknowledge` (L854) lacks tenant validation.
2. **UI-API contract mismatches:** `laboratory/page.tsx` (L93-94, L178, L185, L225) checks `s.status === 'COMPLETED'` and `c.status === 'PENDING'` and reads `c.resultValue` and `c.patient`, whereas the API returns `VERIFIED` for samples and `UNACKNOWLEDGED` / `criticalMessage` without `patient`.
3. **Missing workflow state guards & transactions:**
   - `POST /samples/collect` (L609) does not validate `orderItem.category === 'LABORATORY'`, does not block duplicate collection for the same `orderItemId`, and does not wrap `labSample.create` + `investigationOrderItem.update` in `$transaction`.
   - `POST /samples/:id/results` (L716) allows entering results on `VERIFIED`/`CANCELLED` samples and executes multiple `labResult.create` calls outside `$transaction`.
   - `POST /samples/:id/validate` (L888) does not verify `sample.results.length > 0` or that the sample is in `TESTED`/`CRITICAL`, does not update `InvestigationOrder.status`, and lacks `$transaction`.
4. **Charge capture unused:** `chargeCaptureService` is imported (L7) and `price` is accepted in `CreateOrderSchema`, but `POST /orders` never posts billable charges.
5. **UI error/loading handling:** `laboratory/page.tsx` and `laboratory/worklist/page.tsx` use `window.alert` and lack inline/toast error banners.

---

### 2. Radiology Workflow
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/radiology/page.tsx`, `apps/web/src/app/(dashboard)/radiology/worklist/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`radiologyApi`)
- Backend: `apps/api/src/routes/radiology.ts`
- DB: `RadiologyStudy`, `RadiologyReport`, `RadiologyImage`

**Audit Findings:**
1. **Missing status transition & report presence guards:**
   - `POST /studies/:id/perform` (L309) can transition a `REPORTED` or `VERIFIED` study back to `IN_PROGRESS`.
   - `POST /studies/:id/report` (L346) can overwrite a `VERIFIED` study's report and is not wrapped in `$transaction`.
   - `POST /studies/:id/verify` (L408) succeeds even when `study.report` is `null` (signs off an un-reported study) and lacks `$transaction`.
2. **Unused scheduling schema:** `ScheduleStudySchema` (L50) is defined in `radiology.ts` with no corresponding scheduling endpoint or UI modal.
3. **Frontend/backend field mismatch:** `radiology/worklist/page.tsx` (L67, L448) reads `study.report?.indication`, whereas `RadiologyReport` stores and returns `clinicalIndication`.
4. **Charge capture unused & missing order UI:** `chargeCaptureService` is imported (L7) but never called on `POST /orders`; `radiology/page.tsx` and `radiology/worklist/page.tsx` lack an order placement modal.

---

### 3. Pharmacy Dispensing & Reversal Workflow
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/pharmacy/page.tsx`, `apps/web/src/app/(dashboard)/pharmacy/prescriptions/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`pharmacyApi`)
- Backend: `apps/api/src/routes/pharmacy.ts`
- Services/DB: `chargeCaptureService.ts`, `Prescription`, `PrescriptionItem`, `PharmacyDispensing`, `PharmacyDispensingItem`, `InventoryBatch`, `InventoryLedger`

**Audit Findings:**
1. **Broken prescription item field name (`drugName` vs `medicationName`):** `PrescriptionItem` in `schema.prisma` (L793) uses `medicationName`, but `GET /api/v1/pharmacy/prescriptions/:id` (L137-138) queries `{ name: { contains: item.drugName } }` (`undefined`), and `pharmacy/prescriptions/page.tsx` (L107, L111, L304) references `item.drugName`.
2. **Non-transactional dispense & concurrency/duplicate vulnerabilities:**
   - `POST /api/v1/pharmacy/dispense` (L175) updates `InventoryBatch`, writes `InventoryLedger`, creates `PharmacyDispensing`, updates `Prescription`, and posts charges outside `$transaction`. Failure mid-loop leaves partial stock deductions persisted.
   - Stock decrement lacks an atomic conditional check (`where: { id, availableQty: { gte: item.quantity } }`), allowing concurrent dispenses to cause negative inventory.
   - Missing checks that `locationId` belongs to `tenantId`, that `prescriptionId` belongs to `tenantId`/`patientId`, and that the prescription is not already `DISPENSED`/`CANCELLED`.
   - No idempotency key support to guard against duplicate submissions on `/dispense` or `/pos`.
3. **Unsafe medication returns:** `POST /api/v1/pharmacy/returns` (L585) does not verify returned items/quantities against `PharmacyDispensingItem`, allowing arbitrary stock inflation beyond dispensed quantities, does not update `PharmacyDispensing.status`, lacks `$transaction`, and does not reverse/adjust billing charges.

---

### 4. Inventory & Batch Tracking Workflow
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/inventory/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`inventoryApi`)
- Backend: `apps/api/src/routes/inventory.ts`
- DB: `Product`, `InventoryLocation`, `InventoryBatch`, `InventoryLedger`

**Audit Findings:**
1. **Non-transactional writes & race conditions:** `POST /batches` (L298) and `POST /adjustments` (L423) do not use `$transaction`. `POST /adjustments` computes `newQty` in JS and writes it without an atomic conditional guard, allows `quantity === 0`, and does not verify `productId` and `locationId` match the batch.
2. **Missing stock transfer workflow:** `InventoryLedger` supports `TRANSFER_OUT` / `TRANSFER_IN`, and permissions mention transfers, but no `/transfers` API endpoint or UI workflow exists.
3. **Past-expiry guard missing:** `POST /batches` accepts expired `expiryDate` values as `ACTIVE` batches without marking them `EXPIRED` or rejecting expired inward stock.
4. **UI gaps:** `inventory/page.tsx` lacks product creation modal, stock ledger movement history tab, and inter-location stock transfer UI, and uses `window.alert`.

---

### 5. Procurement & Vendor Workflows
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/operations/procurement/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`procurementApi`)
- Backend: `apps/api/src/routes/procurement.ts`
- DB: `Supplier`, `PurchaseRequest`, `PurchaseRequestItem`, `PurchaseOrder`, `PurchaseOrderItem`, `GoodsReceipt`, `GoodsReceiptItem`

**Audit Findings:**
1. **Non-transactional PO & GRN creation:** `POST /orders` (L293) and `POST /goods-receipts` (L378) perform multi-table writes without `$transaction`.
2. **Missing ownership & status transition checks:**
   - `PATCH /requests/:id/approve` (L230) does not restrict transitions from `PENDING_APPROVAL` and does not validate `itemId` belongs to the PR.
   - `POST /orders` (L293) does not verify `supplierId`, `requestId` (`APPROVED`), or `items[].productId` belong to `tenantId`.
   - `POST /goods-receipts` (L378) does not validate `supplierId`, `purchaseOrderId`, `destinationLocationId`, or `productId` belong to `tenantId`, and line 400 queries `branch.findFirst({ where: { tenantId } })` (where `Branch` has no direct `tenantId` column).
3. **PO-to-GRN linking & UI gaps:** `GoodsReceipt` schema lacks `purchaseOrderId`, so `GET /match-summary/:poId` falls back to recent GRNs by `supplierId`. `operations/procurement/page.tsx` does not expose `purchaseOrderId` or `destinationLocationId` in the GRN modal or `requestId` in the PO modal.

---

### 6. Billing, Charge Capture, Payments, Receipts, Refunds & Advances
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/billing/page.tsx`, `apps/web/src/app/(dashboard)/billing/invoices/page.tsx`, `apps/web/src/app/(dashboard)/billing/payments/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`billingApi`)
- Backend: `apps/api/src/routes/billing.ts`, `apps/api/src/services/chargeCaptureService.ts`, `apps/api/src/services/pdfService.ts`, `apps/api/src/services/integrations/payments.ts`
- DB: `ChargeMaster`, `Tariff`, `TariffItem`, `Bill`, `BillItem`, `Payment`, `Refund`

**Audit Findings:**
1. **Broken Invoice PDF URL & auth transport:** `apps/web/src/lib/api.ts` (L863) uses `/billing/bills/${billId}/pdf`, while `billing.ts` (L861) serves `/billing/bills/${billId}/invoice-pdf`. Direct `<a href=...>` links also omit in-memory `Authorization: Bearer` headers.
2. **Status mismatch (`INVOICED` vs `FINALIZED`):** `billing.ts` finalize sets `INVOICED`, whereas `billing/invoices/page.tsx` filters `FINALIZED`, `finance.ts` AR queries `FINALIZED`, and `ipd.ts` checks `FINALIZED`.
3. **Payment concurrency, overpayment, rounding & duplicate risks:**
   - `POST /bills/:id/payments` (L588) is not wrapped in `$transaction`, allows payments on `PAID` or `CANCELLED` bills, allows overpayments exceeding `outstandingAmount`, lacks idempotency/duplicate protection, and omits 2-decimal currency rounding (`Math.round(n * 100) / 100`).
   - `POST /bills/:id/pay-online/verify` (L743) does not update `outstandingAmount` on `Bill` and lacks `$transaction`.
   - `POST /bills/:id/items` (L452) does not update `outstandingAmount` on `Bill` and lacks `$transaction`.
4. **Missing Refunds & Patient Advances:** `Refund` model exists (`schema.prisma` L2028) and `Payment` supports `ADVANCE` (`L2012`, `L2017`), but `billing.ts` has no refund endpoints (`POST /payments/:id/refund`, `GET /refunds`) and no advance deposit/application endpoints.
5. **Ephemeral Cashier Shifts:** `POST /cashier/shifts/open` and `/close` (L823-854) return non-persisted objects and do not reconcile actual `Payment`/`Refund` totals.
6. **Charge capture tenant scoping & idempotency:** `chargeCaptureService.ts` (L173) queries `chargeMaster.findFirst({ where: { code: input.chargeCode } })` without `tenantId` (note `ChargeMaster.code` is globally `@unique` in schema, causing cross-tenant reuse if code collides), does not round amounts, does not guard against duplicate `sourceModule` + `sourceReferenceId` posting, and forces `OPD` `billType` for `IPD`/`EMERGENCY`.

---

### 7. IPD Discharge Billing Dependency (Coordinated Boundary with Developer A)
**Files traced:**
- Backend: `apps/api/src/routes/ipd.ts` (L1175-1240, owned by Developer A)
- Tests: `tests/inpatient-operations.test.ts` (L392-400, L1347-1382)

**Audit Findings:**
1. `ipd.ts` (`GET /admissions/:id/billing-clearance` and `POST /admissions/:id/discharge`) checks `b.status === 'FINALIZED' && b.outstandingAmount > 0`.
2. Because `billing.ts` uses `DRAFT`, `INVOICED`, and `PARTIALLY_PAID` statuses, unpaid inpatient bills never match `FINALIZED`, allowing un-cleared discharges. Additionally, `outstandingAmount` can drift if `addItem` or `pay-online/verify` do not maintain it.
3. **Coordination Plan:** Developer B will keep `Bill.outstandingAmount` strictly accurate across all billing mutations, expose `billingClearanceService` + `GET /api/v1/billing/clearance/admission/:admissionId`, and hand off the exact 2-line filter alignment to Developer A for `ipd.ts` without unilaterally modifying Developer A's module.

---

### 8. Financial Management & Insurance
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/finance/ledger/page.tsx`, `apps/web/src/app/(dashboard)/billing/insurance/page.tsx`
- Backend: `apps/api/src/routes/finance.ts`, `apps/api/src/routes/insurance.ts`

**Audit Findings:**
1. **Finance UI/API contract mismatches:**
   - `finance/ledger/page.tsx` posts `{ entryDate, referenceNumber, lines: [{ memo }] }` and reads `jrn.referenceNumber`, `jrn.entryDate`, `row.debit`, `row.credit`; `finance.ts` expects `{ date, reference, lines: [{ description }] }` and returns `journalNumber`, `date`, `totalDebit`, `totalCredit`.
2. **Journal tenant validation & AR mismatch:**
   - `POST /finance/journals` (L168) does not verify `lines[].accountId` belongs to `tenantId` and lacks `$transaction` / zero-line rejection.
   - `GET /finance/ap-ar-summary` (L297) queries `status: 'FINALIZED'` (returns ₹0 AR for `INVOICED`/`PARTIALLY_PAID` bills).
   - Missing financial reconciliation endpoint (comparing billed totals, collected payments, refunds, and posted GL journals).
3. **Insurance ownership & settlement math:**
   - `POST /insurance/policies` (L177) and `POST /insurance/claims` (L373) do not validate `patientId`/`providerId`/`tpaId` tenant ownership via `assertTenantOwnership`.
   - `POST /insurance/claims/:id/settle` (L426) is not wrapped in `$transaction`, does not update `bill.status` (`PAID`/`PARTIALLY_PAID`), and overwrites `patientPayable` without accounting for prior `paidAmount`.
   - `POST /insurance/pre-auth` (L267) is non-persistent (recorded as P2 gap).

---

### 9. Reporting & Analytics
**Files traced:**
- Frontend: `apps/web/src/app/(dashboard)/analytics/page.tsx`
- Client: `apps/web/src/lib/api.ts` (`analyticsApi`)
- Backend: `apps/api/src/routes/analytics.ts`

**Audit Findings:**
1. **Hardcoded metric fallbacks & cancelled-bill inclusion:** `analytics.ts` falls back to `alosDays = 3.8` (L91) and `pharmacyDispenseMinutes = 5` (L390) instead of `0` when no records exist, and aggregates `CANCELLED` bills in revenue totals (L75, L304, L425, L476).
2. **Broken CSV export in UI:** `POST /analytics/export` returns `text/csv`, but `analyticsApi.exportReport` uses `request()` which calls `res.json()`, and `analytics/page.tsx` never triggers a file download.
3. **Missing operational summary reports & branch scoping:** Lacks dedicated operational billing summary (by mode/module/refunds), inventory valuation/expiry summary, pharmacy dispensing summary, and diagnostic TAT summary endpoints; KPI/trend queries do not honor `req.branchId` when branch context is selected.

---

## Prioritized Implementation Roadmap

### P0 (Must Work End-to-End)
1. **Laboratory (`laboratory.ts` + UI):** Persist critical alerts in `CriticalResult` / `CriticalResultAcknowledgment` with strict `tenantId` isolation; enforce state machine & duplicate collection checks inside `$transaction`; wire `chargeCaptureService.postCharge` on lab orders (using catalog price when available); fix `laboratory/page.tsx` KPI & critical alert bindings and toast error handling.
2. **Radiology (`radiology.ts` + UI):** Enforce state machine (`SCHEDULED` -> `IN_PROGRESS` -> `REPORTED` -> `VERIFIED`), require `RadiologyReport` before `verify`, add `PATCH /studies/:id/schedule` using `ScheduleStudySchema`, wrap mutations in `$transaction`, wire `chargeCaptureService.postCharge` on orders, fix `clinicalIndication` UI binding, and add order/schedule UI support.
3. **Pharmacy (`pharmacy.ts` + UI):** Fix `medicationName` lookup (supporting `drugName` fallback for safety); wrap `/dispense` and `/pos` in `$transaction` with atomic conditional batch stock decrement (`availableQty: { gte: qty }`), `locationId`/`prescriptionId` tenant validation, duplicate Rx dispense guard, and idempotency key support; fix `/returns` to validate dispensed quantities, update dispensing status, and create billing adjustment/refund visibility; fix `pharmacy/prescriptions/page.tsx`.
4. **Inventory (`inventory.ts` + UI):** Wrap `/batches` and `/adjustments` in `$transaction` with atomic conditional stock updates and batch-product-location consistency checks; implement `POST /api/v1/inventory/transfers` for atomic `TRANSFER_OUT` + `TRANSFER_IN` batch movement; reject invalid/zero adjustments and mark expired inward batches; enhance `inventory/page.tsx` with ledger history, product creation, and stock transfer modals.
5. **Billing & Charge Capture (`billing.ts`, `chargeCaptureService.ts`, `api.ts`, UI):** Fix `getInvoicePdfUrl` and authenticated PDF downloads; align `INVOICED` / `FINALIZED` status handling; wrap `addItem`, `finalize`, `processPayment`, and `pay-online/verify` in `$transaction` with 2-decimal rounding, overpayment prevention, atomic `outstandingAmount` sync, and duplicate payment / idempotency protection; tenant-scope `ChargeMaster` lookup and add charge-capture idempotency; expose `billingClearanceService` and `GET /api/v1/billing/clearance/admission/:admissionId` for Developer A's IPD discharge coordination.

### P1 (Implement on Existing Foundations)
1. **Procurement (`procurement.ts` + UI):** Wrap `/orders` and `/goods-receipts` in `$transaction`; enforce tenant ownership on suppliers, PRs, POs, products, and locations; enforce PR `PENDING_APPROVAL` -> `APPROVED`/`REJECTED` -> `PO_CREATED` state transitions; support `PARTIAL` vs `COMPLETED` PO receipt tracking and supplier updates; expose PO/location linking in `operations/procurement/page.tsx`.
2. **Refunds, Advances & Cashier Shifts (`billing.ts` + UI):** Implement `POST /api/v1/billing/payments/:id/refund`, `GET /api/v1/billing/refunds`, `POST /api/v1/billing/advances`, `POST /api/v1/billing/bills/:id/apply-advance`, and real payment/refund-backed cashier shift reconciliation + UI on `/billing/invoices` and `/billing/payments`.
3. **Financial Reconciliation & Insurance (`finance.ts`, `insurance.ts`, UI):** Fix `finance/ledger/page.tsx` field mappings; validate `accountId` tenant ownership and `$transaction` on `/journals`; fix AR query (`INVOICED`, `PARTIALLY_PAID`, `FINALIZED`); add `GET /api/v1/finance/reconciliation`; enforce tenant ownership & transactional bill settlement on `insurance.ts`.
4. **Operational, Billing & Inventory Reports (`analytics.ts` + UI):** Remove hardcoded `3.8` / `5` fallbacks; exclude `CANCELLED` bills; add `/reports/billing-summary`, `/reports/inventory-summary`, `/reports/pharmacy-summary`, `/reports/diagnostics-summary`; fix CSV/JSON download in `analyticsApi` & `analytics/page.tsx` and add report views.

### P2 (Recorded for Later)
- Persistent `PreAuth` database table and insurer EDI integration.
- External payment gateway integrations beyond existing Razorpay/simulator configuration.
- Advanced BI visualizations and scheduled email report delivery redesign.
