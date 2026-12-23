# Enterprise HMS — Tech Lead Handover & Usage Guide

> Quick reference to run the project locally and understand the current state of the code.
> Last updated: 2026-12-15 · Branch: `abimanyu` · Local path: `/home/spix/Hospital_Management_Software`

---

## 1. What this project is

A multi-tenant Hospital Management Software monorepo (Turborepo + Next.js + Express API + Prisma/PostgreSQL). Modules: OPD, IPD/ICU/OT, pharmacy, laboratory, radiology, billing/insurance, HR, telemedicine, patient portal, and platform admin/licensing.

### Stack
| Layer | Tech |
|---|---|
| Frontend | Next.js 16, React 19, Tailwind CSS 4 |
| API | Express 4, TypeScript, Zod |
| Database | PostgreSQL (Prisma 5, 136 models) via Neon |
| Jobs | BullMQ (Redis optional — in-memory simulator fallback) |
| AI (voice Rx) | Anthropic Claude `claude-opus-5-5` |
| OCR (photo Rx) | Tesseract.js (in-browser) |
| Build | Turborepo 2.11.7, npm 9 workspaces |

---

## 2. Run it locally (from scratch)

```bash
# 1. Clone (or use the existing copy)
git clone https://github.com/ROMAABI/Hospital_Management_Software.git
cd Hospital_Management_Software

# 2. Install dependencies (~3 min)
npm install

# 3. Generate the Prisma client — REQUIRED before build
#    (postinstall scripts are blocked in this environment)
npx prisma generate --schema ./packages/database/prisma/schema.prisma

# 4. Configure environment
cp .env.example .env
# Edit .env — see section 3 below

# 5. Build all workspaces (~20-35s)
npm run build

# 6. Start the unified server
node server.js
```

Open **http://127.0.0.1:3000**

Health check: `curl http://127.0.0.1:3000/health` → `{"status":"ok",...}`

> The unified `server.js` serves both the Next.js frontend and the API on **one port** (3000). Routes `/health`, `/ready`, `/api/*` go to the API; everything else goes to Next.js. The API's own port (4000) is disabled internally (`API_NO_LISTEN=true`).

### Alternative: run all workspaces separately
```bash
npm run dev                                  # turbo, all workspaces
npm run dev --workspace=@enterprise-hms/api   # API on 4000
npm run dev --workspace=web                   # Web on 3000
npm run dev --workspace=@enterprise-hms/worker # Background jobs
```

---

## 3. Environment variables

`.env` is gitignored — never commit it. The current local `.env` already contains working values:

| Var | Purpose | Current value |
|---|---|---|
| `NODE_ENV` | `development` | development |
| `PORT` | API port (internal) | 4000 |
| `WEB_PORT` | Public server port | 3000 |
| `DATABASE_URL` | Neon PostgreSQL (pooled, SSL) | set |
| `JWT_SECRET` | Auth signing secret | set |
| `CORS_ORIGIN` | `http://localhost:3000` | set |
| `DEV_SIMULATORS` | Simulate devices/payments | `true` |
| `NEXT_PUBLIC_API_URL` | Frontend API base | `/api/v1` |
| `API_INTERNAL_URL` | Next.js rewrite target | `http://127.0.0.1:4000` |
| `TELEMEDICINE_VIDEO_BASE_URL` | Jitsi Meet | `https://meet.jit.si` |
| `PLATFORM_TENANT_CODE` | Platform tenant | `ATRIOWINGS-PLATFORM` |
| `PLATFORM_LICENSE_*_KEY` | Ed25519 license signing | set |
| `*_WEBHOOK_URL` | DPDP/email/SMS webhooks (test only) | webhook.site |
| `VOICE_AI_PROVIDER` | `nvidia` (default) or `anthropic` | `nvidia` |
| `NVIDIA_API_KEY` | AI voice prescription (NIM) | set (`nvapi-…`) |
| `NVIDIA_BASE_URL` | NVIDIA NIM endpoint | `https://integrate.api.nvidia.com/v1` |
| `NVIDIA_MODEL` | NIM model | `nvidia/nemotron-3.5-super-vl-120b-a12b` |
| `LOCAL_STT_URL` | Local STT service | `http://127.0.0.1:8000` |
| `ANTHROPIC_API_KEY` | Only needed if `VOICE_AI_PROVIDER=anthropic` | not set |

### ⚠️ Important notes about `.env`
- The upgraded voice flow is **active** on both `main` and `abimanyu`. It uses `VOICE_AI_PROVIDER=nvidia` and the NVIDIA key in `.env`. The Anthropic path is kept intact but only used when you switch the provider to `anthropic`.
- The **local STT service must be running** at `LOCAL_STT_URL` for dictation to transcribe. It is a separate FastAPI app (Omi Medical Local STT) at `/home/spix/medi-audio`, started with `./.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000`.
- If the local STT service is down or the NVIDIA key is missing, the backend returns `ai_fallback: true` and the frontend falls back to the browser-side rule-based parser (`rxParser.ts`).

---

## 4. Login & demo accounts

After seeding (see below), these accounts all use password **`password123`**:

| Email | Role |
|---|---|
| `admin@demo.com` | Hospital Admin |
| `doctor@demo.com` | Doctor |
| `nurse@demo.com` | Nurse |
| `reception@demo.com` | Receptionist |
| `pharmacy@demo.com` | Pharmacist |
| `billing@demo.com` | Billing Clerk |
| `platform-admin@atriowings.demo` | Platform Admin |

Login page: **http://127.0.0.1:3000/login**

### Database setup (if starting from an empty DB)
```bash
npm run db:push --workspace=@enterprise-hms/database
npm run db:seed --workspace=@enterprise-hms/database
```

---

## 5. Current voice prescription flow (IMPORTANT)

**Default since 23 Dec 2026: VoiceRx, our own speech service (Tamil + English, no outside API, no usage limit).**

```
Browser MediaRecorder → converted to WAV in the browser
        ↓ POST /api/v1/opd/encounters/:id/prescriptions/voice-to-rx
        ↓ VoiceRx at VOICERX_URL (default http://127.0.0.1:8756): speech → medicine lines
        ↓ allergy check on the brand name and its generic name
Doctor confirms every "Please check" line → signs (normal prescription route)
```

- Start `VoiceRx.exe` before dictating, or set `VOICERX_EXE` in `.env` so the API starts it.
- Hosted VoiceRx server: set `VOICERX_URL` and `VOICERX_API_KEY`.
- Doubtful lines block signing until the doctor presses **Checked, it is correct**. Closing a consultation never sends dictated medicines by itself.

### Older flow (`VOICE_AI_PROVIDER=nvidia` or `anthropic`, English only)

```
Browser MediaRecorder (WAV, or the original webm/mp4 if conversion fails)
        ↓ audio blob (no raw audio stored on disk)
POST /api/v1/opd/encounters/:id/prescriptions/voice-to-rx
        ↓ forwards to local STT: ${LOCAL_STT_URL}/api/transcribe
        ↓ { raw_text, verified_text, corrections, alerts }
        ↓ NVIDIA NIM (nemotron-3.5-super-vl-120b-a12b, thinking disabled)
        ↓ { items, notes } + allergy check
Doctor review → edit → sign (normal prescription route)
```

The older `POST .../voice-parse` (text-only) still exists for manual edits and Photo OCR mode.

**Before you start (older flow only):** make sure the local STT service is running:
```bash
cd /home/spix/medi-audio
./.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000
# verify: curl http://127.0.0.1:8000/api/health
```

**How to use it as a doctor:**
1. Go to an OPD consultation (`/opd/consultation/[id]`)
2. Scroll to **"Voice & AI Prescription Assistant"**
3. Check the microphone consent checkbox
4. Click **Start Dictation** → speak (e.g. "Tab Paracetamol 650mg one tablet twice daily after food for 5 days")
5. Click **Stop & Populate** → the audio is uploaded once; you'll see:
   - the `verified_text` populated in the transcript box
   - an **STT Corrections** pill bar (e.g. `amideron → amiodarone`)
   - a **Critical Clinical Alerts** banner (STT alerts + allergy conflicts)
   - color-coded draft rows: **green** = complete, **amber** = missing fields, **red** = allergy/alert
   - subtle timing (`NNNms total`) for benchmarking
6. **Verify every field** before signing — output is a draft, nothing is saved until you sign
7. **Re-parse Transcript** button re-runs parsing after you edit the text or use Photo OCR (Tesseract.js) mode

**Benefits / notes:**
- Works cross-browser: Chrome, Firefox, Safari, Android/iOS WebViews, Electron/Tauri (MediaRecorder)
- Raw audio is never written to disk; audit log stores only transcript length + timing (DPDP Sec. 8(7))
- If AI is unavailable, `ai_fallback: true` is returned and the frontend runs `rxParser.ts` locally with the `verified_text`

---

## 6. Current Git state (read before making changes)

| Item | Value |
|---|---|
| Branch | `abimanyu` (your working branch) |
| Local HEAD | `bc7fade` — re-applied voice upgrade, pushed to fork |
| `main` (local) | `4b7bf5e` — also has the voice upgrade, local only |
| Fork (push target) | `ROMAABI/Hospital_Management_Software` — remotes `origin` and `fork` |
| Original upstream | `projectsatriowings/Hospital_Management_Software` — remote `upstream` |
| `.env` | gitignored, never committed |
| `REA.md` | tracked (added in `e95c2e5`) — REA analysis context |
| `TL_GUIDE.md` | this file (untracked unless committed) |

**History note:** the voice upgrade was reverted and then re-applied. The history contains `d3cdd74` (original voice feature), `128621c` (revert), and `bc7fade` / `4b7bf5e` (re-apply on `abimanyu` / `main` respectively). The re-applied code is what is active now.

### Useful commands
```bash
git status                        # working tree state
git log --oneline -10             # recent history
git remote -v                     # origin/fork/upstream URLs
git log --oneline upstream/main..abimanyu  # commits ahead of upstream main
```

---

## 7. Verification / testing

```bash
npm run typecheck     # TypeScript across all workspaces
npx vitest run tests/voice-prescription.test.ts   # 8 voice tests (passing)
npm run build         # full monorepo build
```

> Full `npx vitest run` has pre-existing integration-test failures against the remote Neon DB (30s timeouts in dietary/billing/security suites). These are unrelated to local changes.

---

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| `PrismaClient has no exported member` | Run `npx prisma generate --schema ./packages/database/prisma/schema.prisma` before `npm run build` |
| Port 3000 already in use | `pkill -f "next dev"; pkill -f "node server.js"` then restart `node server.js` |
| `VOICE_AI_NOT_CONFIGURED` (503) | Set `NVIDIA_API_KEY` in `.env` (default provider), or switch `VOICE_AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` |
| "VoiceRx is not running" | Start `VoiceRx.exe`; check `VOICERX_URL` |
| "No sound is coming from ..." | Choose another microphone in the list next to **Start Dictation** |
| No transcript / empty verified_text (older flow) | Start the local STT service at `127.0.0.1:8000` (see §5); check `LOCAL_STT_URL`; the UI shows an explicit error banner |
| Mic not working | Allow microphone permission; ensure localhost (secure context); MediaRecorder works in Chrome/Firefox/Safari/WebViews |
| DB connection errors | Check `DATABASE_URL` in `.env` (Neon pooler, `sslmode=require`) |
| Push to upstream fails 403 | Current PAT (ROMAABI) lacks write access to `projectsatriowings`; use a PAT with Contents: write |

---

*Keep this file with the repo so any new developer or TL can pick up context immediately.*
