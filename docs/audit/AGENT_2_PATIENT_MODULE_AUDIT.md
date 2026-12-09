# Agent 2 — Patient Management Module Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Integration Branch:** `padhma-priya`  
**Starting Baseline SHA:** `1f88701071ef2d9890a53270fbcf28858cdb0bb6`  
**Scope:** Patient registration, Master Patient Index (search/listing), 360 patient profile, patient editing, duplicate detection/merge UI, and dedicated tests.

---

## 1. Existing Features Reviewed

| Area | Files Inspected | Current Status |
| :--- | :--- | :--- |
| **Patient Registration & MPI Listing** | `apps/web/src/app/(dashboard)/patients/page.tsx` | Registration modal supports demographics, DOB/Age toggle, Indian mobile/PIN/Aadhaar/minor-guardian validation, emergency contact, allergy screening, and duplicate check via `patientsApi.checkDuplicates`. |
| **Patient 360 Profile, Edit & Merge** | `apps/web/src/app/(dashboard)/patients/[id]/page.tsx` | Banner, OPD encounters, clinical timeline, appointments, allergies, clinical alerts, NKDA confirmation, document multipart upload/view/download/soft-delete, and basic edit/merge modals exist. |
| **Quick Patient Picker** | `apps/web/src/components/PatientPicker.tsx` | Debounced search (`q`, `limit: 10`) and quick registration modal with full validation exist. |
| **Patient API & Validation** | `apps/api/src/routes/patients.ts`, `apps/web/src/lib/api.ts`, `packages/types/src/validation.ts` | `GET /patients` (paginated search + `gender`/`status` filters), `GET /patients/duplicates`, `POST /patients` (409 `DUPLICATE_PATIENT` guard + `confirmDuplicate`), `GET /patients/:id`, `PUT /patients/:id`, `POST /patients/merge` (transactional + `AuditLog`), `GET /patients/:id/timeline`, allergies, alerts, documents, consents, NKDA. |
| **Existing Tests** | `tests/patients.test.ts` | Covers backend MPI registration, duplicate detection, allergies, alerts, 360 detail, merge, document upload/soft-delete, search, and timeline (requires live PostgreSQL). |

---

## 2. Missing Features & Defects Found

### A. Patient Search & Listing (`apps/web/src/app/(dashboard)/patients/page.tsx`)
1. **Broken Server Search (`searchQuery` had no setter):** `const [searchQuery] = useState('');` never updated, so `patientsApi.list({ q: searchQuery })` only ever fetched the first 20 rows (`page=1, limit=20`).
2. **Missing Filters & Pagination UI:** No UI controls for `gender`, `status`, `page`, `limit`, or clearing active filters.
3. **Misleading Empty State:** Searching/filtering with 0 matches showed `"No Patients Registered"` instead of `"No Matching Patients Found"` with a clear-filters action.

### B. Patient Registration (`apps/web/src/app/(dashboard)/patients/page.tsx`)
1. **Existing Identifiers Not Exposed:** `CreatePatientSchema` supports optional `mrn`, `abhaNumber`, `abhaAddress`, `alternatePhone`, and `state`, but the form lacked inputs for existing MRN, ABHA number/address, and alternate phone.
2. **Duplicate Warning Navigation:** Duplicate warning listed MRN/mobile without a direct link to inspect the existing record.
3. **Success Feedback:** Redirected immediately without a confirmation toast.

### C. Patient 360 Profile (`apps/web/src/app/(dashboard)/patients/[id]/page.tsx`)
1. **No Demographics & Identifiers Tab:** Address, alternate phone, ABHA number/address, masked Aadhaar, insurance, national IDs, emergency contacts, and guardian details were not displayed in the 360 tabs.
2. **Missing IPD Admissions & Prescriptions Views:** `GET /api/v1/patients/:id` does not include `admissions`, and `encounters.prescriptions` was not surfaced in a dedicated view.
3. **Consents Not Rendered:** `patient.consents` was counted in the Documents tab badge but not rendered.
4. **Approximate Age Calculation:** `new Date().getFullYear() - new Date(patient.dateOfBirth).getFullYear()` ignored month/day boundaries.
5. **Native `confirm()` for NKDA:** Used browser `confirm()` instead of an accessible in-app dialog.

### D. Patient Editing (`apps/web/src/app/(dashboard)/patients/[id]/page.tsx`)
1. **Missing Client-Side Validation & Error Display:** Edit modal lacked `@/lib/validation` checks and inline field errors.
2. **Blood Group Enum Mismatch:** Edit modal used `'A_POSITIVE'` / `'O_POSITIVE'` while backend `BLOOD_GROUPS` expects `'A+'` / `'O+'`.
3. **Missing Editable Fields:** `lastName` validation, `alternatePhone`, `address`, `city`, `postalCode`, `abhaNumber`, `abhaAddress`, `insuranceProvider`, `insurancePolicyNumber`, and `status` were missing.

### E. Duplicate Management & Merge UI (`apps/web/src/app/(dashboard)/patients/[id]/page.tsx`)
1. **Native `alert()` Calls:** Used `alert()` for errors and success.
2. **No Target Search or Side-by-Side Comparison:** Users had to type an exact MRN blindly without previewing target patient demographics.
3. **No Explicit Confirmation or Loading Guard:** Missing confirmation checkbox and `isMerging` state to prevent duplicate submissions.
4. **Merge Button Shown on Already-Merged Records:** `Merge Record` remained enabled even when `patient.mergedIntoPatientId` was set.

### F. Backend Observations (Documented Only — Not Modified)
- `apps/api/src/routes/patients.ts`: `GET /api/v1/patients/:id` does not include `admissions` (worked around on the frontend via existing `GET /api/v1/ipd/admissions?patientId=...`).
- `apps/api/src/routes/patients.ts`: `PUT /api/v1/patients/:id` destructures `emergencyContact*` and `nationalId` from `UpdatePatientSchema` without persisting updates to `emergencyContacts` or `identifiers` child tables.
- `apps/api/src/routes/patients.ts`: Lines 663, 683, 920, 932 contain escaped template literals (`\${...}`) in error/timeline strings.

---

## 3. Proposed Implementation
1. Upgrade `apps/web/src/app/(dashboard)/patients/page.tsx` with debounced server-side search, `gender`/`status` filters, pagination, clear-filters/empty states, optional identifier fields (`mrn`, `abhaNumber`, `abhaAddress`, `alternatePhone`), duplicate record links, and success toast.
2. Upgrade `apps/web/src/app/(dashboard)/patients/[id]/page.tsx` with `Demographics & IDs`, `IPD Admissions`, and `Prescriptions` tabs, consent rendering, `calculateAgeFromDob`, validated Edit Patient modal with aligned `BLOOD_GROUPS`, two-step Search + Side-by-Side Comparison + Confirmation Merge modal, and NKDA confirmation dialog.
3. Add `tests/patient-module-agent2.test.ts` covering validation, search/filter/pagination, duplicate handling, profile/edit/merge flows, API failure handling, unauthorized/permission 401/403 guards, cross-tenant isolation, and cross-branch 403 guards.
