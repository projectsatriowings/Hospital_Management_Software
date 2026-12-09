# Personal Data Breach Response Procedure (DPDP Sec. 8(6) & Rule 7)

Under **DPDP Act Section 8(6)** and **DPDP Rules, 2025 Rule 7**, every personal data breach must be intimated to the Data Protection Board of India (DPB) and affected Data Principals in the prescribed manner and timeline (including the initial 72-hour DPB notification window).

---

## 1. Platform Incident Workflow (`/platform/privacy` & `/api/v1/platform-admin/privacy/incidents`)

1. **Detection & Logging (`POST /api/v1/platform-admin/privacy/incidents`)**
   - Generates a unique `INC-YYYYMMDD-XXXX` reference.
   - Automatically calculates **`dpbNotificationDueAt = detectedAt + 72 hours`**.
   - Records affected `tenantId` (or `PLATFORM`), `severity`, `affectedIndividualsCount`, `affectedDataCategories`, and initial `containmentActions`.
2. **Containment & Investigation (`PUT /api/v1/platform-admin/privacy/incidents/:id`)**
   - Immediately revoke compromised tokens/sessions, rotate secrets/keys, and isolate affected services.
   - Notify the affected Hospital Data Fiduciary (`notifyHospital: true` -> stamps `hospitalNotifiedAt`). Hospitals can view their tenant-scoped incidents in `/settings/privacy`.
3. **Regulatory & Principal Notification (Within 72 Hours)**
   - Assist the Hospital Data Fiduciary (or act per DPA) to submit the DPB intimation (`notifyDpb: true` -> stamps `dpbNotifiedAt`) covering:
     - Nature, extent, and timing/location of the breach;
     - Likely impact on affected Data Principals;
     - Remedial measures taken and ongoing safeguards;
     - Contact details of the designated Grievance / Privacy Officer.
   - Notify affected Data Principals (`notifyPrincipals: true` -> stamps `principalsNotifiedAt`) with clear mitigation guidance.
4. **Post-Incident Remediation**
   - Update `status` to `REMEDIATED` / `CLOSED` with root-cause `remediationNotes` and preserve audit logs.
