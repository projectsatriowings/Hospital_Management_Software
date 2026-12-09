# Subprocessor Register (`Subprocessor` Model)

This register documents third-party infrastructure and service providers used by Atriowings when acting as a **Data Processor** on behalf of customer hospitals. Live entries are managed in `/platform/privacy` via `/api/v1/platform-admin/privacy/subprocessors`.

---

## 1. Core Infrastructure & Platform Subprocessors

| Vendor / Service | Category | Purpose | Personal Data Shared | Processing Region | DPA Status | Transfer & Security Safeguards |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Neon (PostgreSQL)** | `DATABASE` | Managed multi-tenant PostgreSQL hosting | Hospital, clinical, billing & audit records | Configured AWS Region (recommend `ap-south-1` Mumbai) | Active / Requires Customer Verification | TLS 1.3 in transit, AES-256 at rest, tenant-scoped access |
| **Upstash / Redis** | `CLOUD_HOSTING` | BullMQ background job queue & rate-limit cache | Job IDs, queue payloads (avoid raw PHI in queue keys) | Configured Region | Active / Requires Verification | TLS in transit, short-lived TTLs |
| **Cloud Application Host (e.g. Vercel / Render / AWS)** | `CLOUD_HOSTING` | Hosting `apps/web` and `apps/api` runtime | In-transit HTTP request payloads | India / Configured Region | Requires executed vendor DPA | HTTPS/TLS, Helmet, no PII in console error logs |
| **Browser Web Speech API (Client-Side)** | `SPEECH` | Real-time clinician dictation for Rx drafting | Spoken clinical text (browser-local; raw audio not persisted by HMS) | Local User Agent / Browser Vendor | User-agent controlled | Ephemeral `VOICE_TRANSCRIPTS` policy (1 day, auto-anonymize) |
| **Optional SMS / Email / Payment / Video Providers** | `MESSAGING` / `PAYMENTS` / `VIDEO` | Only when enabled by hospital configuration | Mobile/email for OTP/reminders, payment order refs | India (where configured) | **Requires hospital/vendor DPA before activation** | Minimal metadata only; no clinical notes in SMS/payment payloads |
