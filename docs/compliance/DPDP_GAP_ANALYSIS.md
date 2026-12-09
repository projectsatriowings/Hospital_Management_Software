# DPDP Act, 2023 & DPDP Rules, 2025 — Honest Gap Analysis & Action Plan

> **Important:** Software implementation alone does not achieve statutory compliance. The table below distinguishes what is **already implemented and verified in code** from what **requires hospital configuration, contractual/organisational action, or legal review**.

---

## 1. Implementation & Readiness Matrix

| Area | Current Status | Details & Remaining Actions |
| :--- | :--- | :--- |
| **Privacy Notice & Purpose Registry (`/settings/privacy`)** | **Implemented and tested** | Versioned notice, categories, itemized purposes, and DPO/Grievance Officer fields are live and DB-backed. **Hospital action:** Hospital Admin must populate real DPO/Grievance contact details before go-live. |
| **Granular Consent & Easy Withdrawal** | **Implemented and tested** | `PatientConsent` captures `noticeVersion`, `purposeCode`, `legalBasis`, `collectionMethod`, and withdrawal timestamps/reasons. |
| **Child / Minor (<18) Guardian Safeguards (Sec. 9)** | **Implemented and tested** | API enforces `guardianVerified`, `guardianName`, and `guardianRelation` for consent of patients under 18. **Hospital action:** Reception/front-desk SOP must verify parent/guardian identity documents in person or via DigiLocker/OTP. |
| **Data Principal Access, Correction, Erasure & 90-Day Grievance SLA** | **Implemented and tested** | `GET /patients/:id/export` (masked Aadhaar), `CORRECTION` workflow, `ERASURE` statutory hold check (`REJECTED_RETENTION`), and 90-day Rule 14 `dueAt` tracking implemented. |
| **PII-Safe Server Error Logging & Aadhaar Masking** | **Implemented and tested** | `errorHandler` redacts raw error objects/messages from `console.error`; exports mask Aadhaar. |
| **72-Hour Breach Tracking (`/platform/privacy`)** | **Implemented and tested** | `SecurityIncident` tracks 72-hour DPB deadline and Hospital/DPB/Principal notification timestamps. **Organisational action:** Atriowings & Hospital must run tabletop incident drills and maintain 24x7 security contact escalation. |
| **DPA Management (`/platform/privacy`)** | **Implemented and tested** (tracking) / **Requires contractual action** | DB & UI track `DataProcessingAgreement` versions and signatories; **Legal action:** Counsel must finalize and counter-sign the written DPA PDF/contract with each hospital customer. |
| **Automated Retention Purge Worker** | **Partially implemented** | Retention policies and erasure holds are enforced on requests; a scheduled BullMQ worker job to auto-anonymize expired `VOICE_TRANSCRIPTS` / non-clinical records is a recommended next operational enhancement. |
| **Encryption at Rest (Field-Level) & Backup Key Rotation** | **Requires hospital/infra configuration** | Transport TLS and DB-level encryption are supported; field-level encryption for `aadhaarNumber` with KMS key rotation and verified India-region (`ap-south-1`) hosting should be enforced in production infrastructure. |
| **Significant Data Fiduciary (SDF) & DPIA** | **Requires legal review** | Whether a hospital or Atriowings is notified as an SDF under Sec. 10 depends on Central Government notification; legal counsel should confirm DPIA and independent data auditor requirements. |
