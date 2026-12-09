# Data Processing Inventory & Data Flow Map

This inventory documents personal data categories processed across **enterprise-HMS**, covering registration, OPD/IPD care, doctor voice prescription, pharmacy, laboratory, radiology, billing, HR, and platform administration.

---

## 1. Personal Data Categories & Sensitivity

| Domain | Tables / Models | Personal Data Fields | Statutory Classification |
| :--- | :--- | :--- | :--- |
| **Patient Identity** | `Patient`, `EmergencyContact`, `PatientConsent` | Name, DOB, gender, mobile, email, address, postal code, masked/stored Aadhaar (optional), guardian details, consent logs | Personal Data / Sensitive Health Context |
| **Clinical & Consultation** | `Encounter`, `ConsultationNote`, `Prescription`, `PrescriptionItem`, `Allergy`, `LabOrder`, `RadiologyOrder` | Vitals, SOAP notes, ICD/diagnoses, medication orders, allergies, lab & imaging results | Health / Clinical Personal Data |
| **Voice Prescription** | Browser Web Speech API -> `AiPrescriptionPanel` -> `rxParser.ts` -> `Prescription` | Clinician dictation transcript processed **in-browser** via structured parser; raw audio is not persisted by default (`VOICE_TRANSCRIPTS` policy: 1 day / auto-anonymize) | Ephemeral Clinical Dictation |
| **Billing & Insurance** | `Invoice`, `Payment`, `InsuranceClaim` | Patient billing summary, GSTIN (hospital/org), payment references, insurance policy/claim numbers | Financial & Statutory Data |
| **Hospital Workforce** | `User`, `Doctor`, `Employee`, `AuditLog` | Staff name, email, role permissions, medical license number, attendance/HR records, IP/user-agent in audit trail | Employee & Accountability Data |
| **Platform Super Admin** | `Tenant`, `License`, `DataProcessingAgreement`, `SecurityIncident`, `Subprocessor` | Organization legal details (PAN, GSTIN, Clinical Establishment Reg.), B2B signatory contacts, aggregated compliance counts (zero patient PHI exposed to Platform Admin) | B2B Fiduciary / Processor Governance Data |

---

## 2. Processing Purposes & Legal Bases

| Purpose Code | Description | Legal Basis (DPDP Act) | Mandatory for Care? |
| :--- | :--- | :--- | :--- |
| `HEALTHCARE_DELIVERY` | OPD/IPD consultations, vitals, prescriptions, diagnostics, pharmacy dispensing | Sec. 7(f)/(g) Medical Care / Emergency & Explicit Notice | Yes |
| `BILLING_INSURANCE` | Generating patient invoices, tax/GST compliance, authorized TPA/insurance claims | Sec. 7(b)/(c) Legal Obligation & Contractual Care | Yes |
| `TELEMEDICINE` | Remote video consultations | Sec. 6 Explicit Consent | No |
| `PATIENT_FEEDBACK` | Optional post-visit satisfaction surveys & CRM follow-up | Sec. 6 Explicit Consent (revocable anytime) | No |
