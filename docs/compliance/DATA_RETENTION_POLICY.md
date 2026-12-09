# Data Retention & Erasure Policy

Under **DPDP Act Section 8(7)**, personal data must be erased once consent is withdrawn or the specified purpose is no longer served, *unless* retention is necessary for compliance with any law for the time being in force.

---

## 1. Default Hospital Retention Schedule (`DataRetentionPolicy`)

| Category Code | Purpose | Default Retention | Statutory / Regulatory Basis | Auto-Anonymize |
| :--- | :--- | :--- | :--- | :--- |
| `CLINICAL_RECORDS` | Continuity of medical care and medico-legal accountability | **3,650 days (10 years)** | Clinical Establishments / National Medical Commission (IMC) guidelines | `false` (Statutory hold prevents premature deletion) |
| `PRESCRIPTIONS` | Pharmacy dispensing audit and medication safety history | **1,825 days (5 years)** | Drugs and Cosmetics Rules & Hospital Pharmacy Policy | `false` |
| `BILLING_ACCOUNTING` | Taxation, GST, and financial audit compliance | **2,920 days (8 years)** | Income Tax Act, 1961 & CGST/SGST Act | `false` |
| `VOICE_TRANSCRIPTS` | Temporary clinician voice-to-Rx draft only; raw audio not stored | **1 day** | DPDP Sec. 8(7) Data Minimisation | `true` |

---

## 2. Erasure Request Handling (`PUT /api/v1/privacy/requests/:id/resolve`)

1. Hospital Privacy Officer verifies requester identity (`identityVerified: true`).
2. When `action === 'ERASURE'` is evaluated for a `patientId`:
   - The system checks active `DataRetentionPolicy` records (`CLINICAL_RECORDS`, `BILLING_ACCOUNTING`) and whether the patient has clinical `Encounter` history.
   - If a statutory/clinical retention obligation applies, the request transitions to **`REJECTED_RETENTION`** with an explicit `retentionHoldReason` recorded in the audit log, preserving medico-legal integrity while informing the Data Principal.
   - Where no statutory hold applies (e.g., non-clinical pre-registration record), optional contact identifiers (`email`, `aadhaarNumber`) are cleared and `patient.status` is set to **`ANONYMIZED`**.
3. **Note on Automated Purging:** Hospitals can view and verify policies in `/settings/privacy`. Automated scheduled BullMQ purge execution after retention expiry is documented as **Partially implemented** and scheduled for operational enablement with hospital sign-off.
