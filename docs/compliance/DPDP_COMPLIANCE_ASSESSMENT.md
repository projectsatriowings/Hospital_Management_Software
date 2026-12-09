# DPDP Act, 2023 & DPDP Rules, 2025 — Technical & Organisational Assessment

> **Disclaimer:** This document describes technical and organisational controls implemented in the **Atriowings Hospital Management Software (enterprise-HMS)** codebase to *support* compliance with India's Digital Personal Data Protection Act, 2023 (DPDP Act) and the Digital Personal Data Protection Rules, 2025. Implementing software controls does **not** constitute legal certification or guaranteed statutory compliance; hospitals and Atriowings must pair these controls with executed Data Processing Agreements (DPAs), hospital governance, and independent legal review.

---

## 1. Statutory Roles & Responsibilities

| Entity | DPDP Act Role | Scope of Responsibility |
| :--- | :--- | :--- |
| **Customer Hospital / Clinic** | **Data Fiduciary** (Sec. 2(i)) | Determines the purposes and means of processing patient, guardian, and staff personal data; publishes the hospital Privacy Notice; obtains valid consent / relies on Sec. 7 statutory/medical bases; fulfills Data Principal rights and grievances; maintains statutory clinical retention. |
| **Atriowings (Platform Hosting)** | **Data Processor** (Sec. 2(k)) | Processes hospital tenant data strictly on documented Fiduciary instructions under an executed DPA; enforces tenant isolation, RBAC, encryption-in-transit/at-rest, security logging, subprocessor governance, and 72-hour breach notification support. |
| **Atriowings (Corporate Operations)** | **Data Fiduciary** (Separate Scope) | Acts as a Data Fiduciary only for its own B2B customer contacts, billing/licensing records, and platform administrator accounts (`ATRIOWINGS-PLATFORM` tenant). |
| **External Cloud / Infra Vendors** | **Subprocessors** | Process limited personal data strictly under Atriowings' DPA terms (listed in `SUBPROCESSOR_REGISTER.md` and `/platform/privacy`). |

---

## 2. Control Mapping & Honest Implementation Status

| DPDP Provision | Requirement Summary | Implemented Controls | Status |
| :--- | :--- | :--- | :--- |
| **Sec. 4 & 5** | Clear, standalone Privacy Notice with categories, itemized purposes, and DPO/Grievance contact | `PrivacyNotice` & `DataProcessingPurpose` models; `/api/v1/privacy/notice` (`GET`/`PUT`); Hospital UI `/settings/privacy` | **Implemented and tested** |
| **Sec. 6** | Free, specific, informed, unconditional, unambiguous consent & easy withdrawal | `PatientConsent` extended with `noticeVersion`, `purposeCode`, `legalBasis`, `collectionMethod`, `withdrawnAt`, `withdrawalReason`; `/api/v1/privacy/consents` & `/withdraw` | **Implemented and tested** |
| **Sec. 7** | Certain legitimate uses (medical emergency, legal obligation) | `legalBasis` enum differentiates `CONSENT` vs `MEDICAL_EMERGENCY` / `LEGAL_OBLIGATION`; mandatory clinical care never gated behind marketing/feedback consent | **Implemented and tested** |
| **Sec. 9** | Verifiable parent/lawful guardian consent for children (<18); no behavioural tracking | Server-side age check (`calculateAgeFromDob`) rejects minor `CONSENT` unless `guardianVerified=true`, `guardianName`, and `guardianRelation` are supplied | **Implemented and tested** |
| **Sec. 11** | Right to access information about personal data & processing | `GET /api/v1/privacy/patients/:patientId/export` returns patient summary, consents, allergies, emergency contacts with masked Aadhaar (`XXXX-XXXX-1234`) | **Implemented and tested** |
| **Sec. 12** | Right to correction, completion, updating, and erasure | `DataPrincipalRequest` workflow (`CORRECTION`, `ERASURE`) with identity verification gate and statutory retention hold (`REJECTED_RETENTION`) for active clinical/billing records | **Implemented and tested** |
| **Sec. 13 & Rule 14** | Grievance redressal within maximum 90 days | `DataPrincipalRequest` auto-sets `dueAt = createdAt + 90 days`; tracked in `/settings/privacy` and counted in `/platform/privacy` | **Implemented and tested** |
| **Sec. 8(5) & Rule 6** | Reasonable security safeguards to prevent personal data breach | Strict tenant isolation (`req.prismaTenant`), JWT + RBAC (`requirePermission`), Helmet, rate limiting, PII-redacted `errorHandler`, audit logs | **Implemented and tested** |
| **Sec. 8(6) & Rule 7** | Intimate personal data breach to DPB (72h) & affected Data Principals | `SecurityIncident` model + `/api/v1/platform-admin/privacy/incidents` auto-sets `dpbNotificationDueAt = detectedAt + 72h` and tracks Hospital, DPB, and Principal notification timestamps | **Implemented and tested** |
| **Sec. 8(7)** | Erase personal data when purpose is no longer served unless retention required by law | `DataRetentionPolicy` per-tenant schedule (`CLINICAL_RECORDS` 10y, `PRESCRIPTIONS` 5y, `BILLING_ACCOUNTING` 8y, `VOICE_TRANSCRIPTS` 1d auto-anonymize) | **Partially implemented** *(automated scheduled purge worker job pending; retention hold enforcement & schedule configuration implemented)* |
| **Sec. 10** | Additional obligations if classified as Significant Data Fiduciary (SDF) | Audit logging, DPO contact fields, and impact-oriented inventory prepared | **Requires legal review** *(depends on Central Government SDF notification)* |
| **Sec. 16** | Cross-border data transfer compliance | Subprocessor register tracks `processingLocation` and `transferSafeguards`; prefers India regions | **Requires contractual or organisational action** |
