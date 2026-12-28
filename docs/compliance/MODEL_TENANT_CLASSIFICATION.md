# Prisma Model Tenant-Ownership Classification

This document classifies every Prisma model in `packages/database/prisma/schema.prisma` as enforced by `createTenantClient(tenantId, basePrisma)` in `packages/database/src/tenancy.ts`.

---

## 1. Truly Global Reference & Platform Models (`GLOBAL_OR_PLATFORM_MODELS`)

Only 5 models are excluded from automatic single-tenant `req.prismaTenant` scoping, each for a documented architectural reason:

| Model | Classification | Reason for Global / Platform Access |
| :--- | :--- | :--- |
| `Tenant` | Platform Registry | Represents customer organizations; accessed only during authentication (`auth.ts`) or by `requirePlatformTenant` (`tenants.ts`, `platformAdmin.ts`). |
| `Permission` | Global Catalog | Immutable RBAC permission definitions shared across all tenants (`category.action`). |
| `DiagnosisTerminology` | Global Reference | Shared ICD-10 / SNOMED clinical terminology dictionary (read-only reference). |
| `MedicationReference` | Global Reference | Shared medication formulary reference dictionary (read-only reference). |
| `Subprocessor` | Platform Register | Atriowings subprocessor register managed exclusively by `Platform Super Admin` (`platformAdmin.ts`). |

---

## 2. Reclassified Security, RBAC, Payroll & Incident Models

Previously in `GLOBAL_OR_UNSCOPED_MODELS`, the following models are now strictly tenant-isolated:

| Model | New Classification | Ownership Relation / Enforcement |
| :--- | :--- | :--- |
| `Session` | Parent-Owned | `Session.user.tenantId === tenantId`. Prevents cross-tenant session enumeration/revocation via `req.prismaTenant`. (`authService` uses global `prisma.session` only during pre-auth login/refresh/logout.) |
| `UserRole` | Dual Parent-Owned | `AND: [{ user: { tenantId } }, { role: { tenantId } }]`. Rejects assigning a role from Tenant B to a user in Tenant A. |
| `RolePermission` | Parent-Owned | `RolePermission.role.tenantId === tenantId`. Prevents modifying another tenant's role permissions while referencing global `Permission` rows. |
| `SalaryStructure` | Parent-Owned | `SalaryStructure.employee.tenantId === tenantId`. Isolates payroll salary records per tenant. |
| `SecurityIncident` | Direct Tenant-Owned | Scoped to `{ tenantId }` in `req.prismaTenant` (never returns `tenantId: null` platform incidents or other tenants' incidents). Platform-wide view requires `requirePlatformTenant`. |
| `IncidentNotification` | Direct Tenant-Owned | Scoped to `{ tenantId }` in `req.prismaTenant`. Platform-wide delivery/retry requires `requirePlatformTenant`. |

---

## 3. Parent-Owned Clinical, Operational & Org Models (`PARENT_OWNERSHIP_PATH`)

All child models without a direct `tenantId` column are scoped at the database query level via their parent ownership chain on `findMany`, `findFirst`, `findFirstOrThrow`, `findUnique`, `findUniqueOrThrow`, `count`, `aggregate`, `groupBy`, `create`, `createMany`, `update`, `updateMany`, `delete`, `deleteMany`, and `upsert`:

- **Hospital / Org Hierarchy:** `Branch` (`hospital.tenantId`), `Department` (`branch.hospital.tenantId`), `HospitalSetting` (`hospital.tenantId`), `Staff` (`user.tenantId`), `Doctor` (`user.tenantId`), `UserMfa` (`user.tenantId`), `Enterprise` (`hospitals.some.tenantId`), `Subscription` (`enterprise.hospitals.some.tenantId`), `FeatureEntitlement` (`subscription.enterprise.hospitals.some.tenantId`).
- **Patient Child Records:** `PatientIdentifier`, `EmergencyContact`, `PatientAllergy`, `PatientAlert`, `BedReservation`, `ImplantRecord`, `PatientInsurance` (`patient.tenantId`).
- **Encounter / OPD / ER / ICU Child Records:** `EncounterNote`, `ClinicalHistory`, `VitalRecord`, `ClinicalExamination`, `EncounterDiagnosis`, `FollowUp`, `EncounterReferral`, `CareTeam`, `TriageAssessment`, `EmergencyResuscitationEvent`, `ICUFlowsheet`, `BloodIssue`, `DietOrder` (`encounter.tenantId`); `CareTeamMember` (`careTeam.encounter.tenantId`); `NurseAssignment` (`nurse.tenantId`).
- **Prescriptions, Labs & Radiology:** `PrescriptionItem` (`prescription.tenantId`); `InvestigationOrderItem` (`order.tenantId`); `LabResult`, `SampleResult` (`sample.tenantId`); `CriticalResultAcknowledgment` (`criticalResult.tenantId`); `RadiologyReport` (`study.tenantId`); `DiagnosticPanel` (`service.tenantId`); `DiagnosticParameterRange` (`parameter.tenantId`).
- **IPD & Nursing:** `Room`, `Bed` (`ward.tenantId`); `BedAllocation`, `NursingAssessment`, `NursingNote`, `IntakeOutputRecord`, `CarePlan`, `DoctorRound`, `ClinicalProcedure`, `InpatientOrder`, `MedicationOrder`, `Transfer`, `DischargePlan`, `DischargeSummary` (`admission.tenantId`); `CarePlanItem` (`carePlan.admission.tenantId`); `InpatientOrderItem` (`order.admission.tenantId`); `MedicationAdministration` (`order.admission.tenantId`); `DischargeDiagnosis`, `DischargeMedication`, `DischargeInstruction`, `DischargeFollowUp`, `DischargeApproval` (`summary.admission.tenantId`).
- **Billing, Inventory, Procurement, OT, Blood Bank, HR & Finance:** `BillItem` (`bill.tenantId`), `PaymentAllocation` (`payment.tenantId`), `TariffItem` (`tariff.tenantId`), `InsuranceClaimItem`, `ClaimSettlement` (`claim.tenantId`), `GoodsReceiptItem` (`receipt.tenantId`), `PharmacyDispensingItem` (`dispensing.tenantId`), `StockBatch`, `StockLedger`, `StockMovement` (`product.tenantId`), `GRNItem` (`grn.tenantId`), `SurgerySchedule` (`request.tenantId`), `SurgicalTeam`, `OTProcedureNote` (`schedule.request.tenantId`), `PurchaseRequestItem` (`request.tenantId`), `PurchaseOrderItem` (`po.tenantId`), `BloodDonation` (`donor.tenantId`), `BloodComponent` (`donation.donor.tenantId`), `EmployeeCredential`, `Attendance`, `LeaveRequest`, `Payslip` (`employee.tenantId`), `JournalLine` (`journal.tenantId`), `DocumentVersion` (`document.tenantId`).

---

## 4. Direct Tenant-Owned Models

All remaining models in `schema.prisma` carry a direct `tenantId` column and are strictly scoped to `{ tenantId }` on every Prisma operation:

- **Core Org, Auth, Entitlements & Config:** `Hospital`, `User`, `Role`, `SystemSetting`, `TenantEntitlement`, `SystemConfiguration`, `Integration`.
- **Patients, Consent, Documents & Scheduling:** `Patient`, `DoctorSchedule`, `Appointment`, `Queue`, `PatientConsent`, `PatientDocument`, `DocumentCategory`, `MedicalDocument`, `DocumentAuditLog`, `MedicalCertificate`, `PatientFeedback`, `TelemedicineSession`.
- **Clinical & Diagnostics:** `Encounter`, `Prescription`, `DiagnosticCategory`, `DiagnosticService`, `DiagnosticParameter`, `SpecimenType`, `InvestigationOrder`, `LabSample`, `CriticalResult`, `RadiologyStudy`, `RadiologyImage`, `VitalsConfigField`, `PatientVitalsAssessment`, `AssessmentHandover`, `AssessmentAuditLog`.
- **IPD, Wards, OT, Blood Bank & Support Services:** `Ward`, `Admission`, `OperatingTheatre`, `SurgeryRequest`, `Donor`, `SterilizationCycle`, `DietType`, `HousekeepingTask`, `Ambulance`, `AmbulanceTrip`.
- **Pharmacy, Inventory & Procurement:** `ProductCategory`, `GenericMedicine`, `Unit`, `Supplier`, `Product`, `InventoryLocation`, `InventoryBatch`, `InventoryLedger`, `GoodsReceipt`, `PharmacyDispensing`, `PurchaseRequest`, `PurchaseOrder`.
- **Billing, Insurance, Finance, HR & Assets:** `ChargeMaster`, `Bill`, `Payment`, `Refund`, `Tariff`, `InsuranceProvider`, `Tpa`, `Claim`, `Employee`, `PayrollPeriod`, `ChartOfAccount`, `Journal`, `Asset`, `MaintenanceTask`.
- **Audit, Security & DPDP Privacy Compliance:** `AuditLog`, `SecurityEvent`, `SecurityIncident`, `IncidentNotification`, `PrivacyNotice`, `DataProcessingPurpose`, `DataPrincipalRequest`, `DataExportJob`, `DataRetentionPolicy`, `RetentionExecutionLog`, `DataProcessingAgreement`.
- **Analytics & Reporting:** `SavedReport`, `ScheduledReport`, `ScheduledReportRun`.
