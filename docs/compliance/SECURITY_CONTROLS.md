# Security Safeguards & Technical Controls (DPDP Sec. 8(5) & Rule 6)

This document summarizes the technical security controls implemented in `enterprise-HMS` to protect personal data against unauthorized access, disclosure, alteration, or loss.

---

## 1. Access Control, Tenant Isolation & Authentication

- **Tenant Isolation:** Every hospital API request runs through `authenticateToken` and `req.prismaTenant` (`packages/database/src/tenancy.ts`), automatically scoping queries to `req.tenantId`. Cross-tenant access to patient records, consents, exports, or Data Principal requests is blocked at the ORM layer.
- **Platform Admin Separation:** `ATRIOWINGS-PLATFORM` Super Admins are blocked from viewing raw hospital patient PHI; `/api/v1/platform-admin/privacy/overview` returns aggregate counts only.
- **Role-Based Access Control (RBAC):** Sensitive privacy endpoints enforce `requirePermission('settings.update')`, `requirePermission('patients.read')`, or `requirePermission('patients.update')`.
- **Password & Token Security:** Passwords hashed with bcrypt; JWTs signed using validated `JWT_SECRET` (>= 16 characters); refresh token rotation and revocation supported.

---

## 2. Data Minimisation, Masking & PII-Safe Logging

- **Aadhaar Masking:** Optional 12-digit Aadhaar values are masked (`XXXX-XXXX-1234` via `maskAadhaar`) in patient export responses (`GET /api/v1/privacy/patients/:patientId/export`) and UI displays.
- **PII-Redacted Error Handling:** `apps/api/src/middleware/errorHandler.ts` logs only HTTP method, URL, `requestId`, and error `name`/`code` — raw `err` objects and error messages containing patient PII are not dumped to server console logs.
- **In-Browser Voice Parsing:** Doctor voice prescription (`rxParser.ts`) processes Web Speech API text locally in the browser without uploading raw audio recordings to third-party servers.
- **Transport & HTTP Hardening:** Express `helmet`, CORS origin allowlisting, `express-rate-limit` on auth and API routes, and Zod input validation/sanitization (`sanitizeText`) on all write endpoints.

---

## 3. Auditability

- Consent grants/withdrawals, privacy notice publications, Data Principal request submissions/resolutions, patient exports, retention updates, security incidents, and DPA activations write immutable entries to `AuditLog` / `PlatformAuditLog`.
