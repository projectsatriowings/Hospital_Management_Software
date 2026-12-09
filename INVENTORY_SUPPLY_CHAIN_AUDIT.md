# Inventory & Supply Chain Management Repository Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Starting Commit:** `8bb761af73232da52bfb74e9c073507121bd5596`

---

## 1. Capability Classification Matrix

| Workstream | Existing Implementation | Classification | Identified Gaps |
|---|---|---|---|
| **A. Centralised Item & Unit Master** | `Product`, `ProductCategory`, `GenericMedicine`, `Unit` models; `GET/POST /inventory/items` with global `Unit`/`GenericMedicine` pre-check | **Complete and tested** | Preserve pre-checked global uniqueness to prevent PostgreSQL `P2002` → `25P02` aborts. |
| **B. Supplier & Vendor Management** | `Supplier` model; `GET/POST/PATCH /procurement/suppliers` | **Complete and tested** | Add supplier return linkage & history visibility. |
| **C. Purchase Requisition (PR)** | `PurchaseRequest`, `PurchaseRequestItem`; `GET/POST /procurement/requests`, `PATCH /requests/:id/approve` | **Partially implemented** | Add explicit rejection endpoint (`POST /procurement/requests/:id/reject`) with reason capture. |
| **D. Purchase Orders (PO)** | `PurchaseOrder`, `PurchaseOrderItem`; `GET/POST /procurement/orders`, `POST /orders/:id/cancel` | **Complete and tested** | Preserved as-is; POs do not increment stock until GRN acceptance. |
| **E. Goods Receipt (GRN) & QA** | `GoodsReceipt`, `GoodsReceiptItem`; `GET/POST /procurement/goods-receipts`, `GET /match-summary/:poId` | **Complete and tested** | Supports partial receipts, accepted/rejected quantities, batch creation, and over-receipt checks. |
| **F. Batch, Expiry & FEFO** | `InventoryBatch` (`status`, `expiryDate`), `GET /batches`, `POST /batches`, FEFO in `pharmacy.ts` | **Partially implemented** | Missing `PATCH /inventory/batches/:id/status` for `QUARANTINED` / `RECALLED` / `EXPIRED` transitions and transfer blocking on non-active/expired batches. |
| **G. Stock Ledger & Movements** | `InventoryLedger`, `POST /adjustments`, `POST /transfers`, `GET /ledger` | **Partially implemented** | Missing `POST /inventory/issues` (FEFO department/clinical issue with optional billable charge capture) and transfer status validation. |
| **H. Department Stock Management** | `InventoryLocation`, `POST /transfers` (atomic source decrement + destination increment) | **Partially implemented** | Add FEFO department issue & clinical consumption separation from internal transfers. |
| **I. Pharmacy Inventory Integration** | `pharmacy.ts` (`POST /dispense`, `POST /pos`, `POST /returns`) with atomic FEFO & `sourceRefId` idempotency | **Complete and tested** | Preserved; no duplicate stock deductions on retry or billing. |
| **J. Clinical Department Consumption** | `chargeCaptureService.ts` integration in pharmacy/lab/rad | **Partially implemented** | Wire `POST /inventory/issues` with optional `billable` flag to `chargeCaptureService.postCharge` when explicitly clinical-billable. |
| **K. Supplier Returns** | None | **Missing** | Implement `GET/POST /procurement/returns` and `PATCH /procurement/returns/:id/approve` with atomic batch deduction, `RETURN` ledger entry, and audit log. |
| **L. Physical Stock Counts** | None | **Missing** | Implement `GET/POST /inventory/stock-counts` and `POST /inventory/stock-counts/:id/approve` with variance calculation and duplicate-approval protection (`409`). |
| **M. Reorder & Replenishment** | `GET /inventory/alerts` (low-stock & near-expiry) | **Partially implemented** | Add `GET /inventory/reorder-plan` factoring in pending PO quantities to avoid duplicate PRs. |
| **N. Inventory Valuation & Finance** | `InventoryBatch.purchaseRate` / `sellingRate` | **Missing** | Add `GET /inventory/valuation` computing purchase & retail valuation by batch, category, location, and status (`ACTIVE` vs `QUARANTINED`/`EXPIRED`/`RECALLED`). |
| **O. Inventory & Procurement Frontend** | `inventory/page.tsx`, `operations/procurement/page.tsx`, `pharmacy/page.tsx` | **Partially implemented** | Add batch quarantine/recall actions, physical stock count modal, valuation summary, and supplier returns UI. |
| **P & Q. Security, Tenancy & Integrity** | `tenancy.ts` isolation, `requirePermission`, `roundMoney` | **Complete and tested** | Maintain strict tenant/location ownership, atomic `updateMany` stock checks, and zero `P2002` inside `$transaction`. |
