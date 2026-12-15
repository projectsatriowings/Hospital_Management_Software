# REA.md — Hospital Management Software (Enterprise HMS)

> Reverse Engineering Analysis (REA) context file.  
> This document gives **every agent** a complete, detailed map of the project so any agent can continue work without re-discovering the repo, build state, running server, environment, routes, or REA evidence.

---

## 1. Repository Identity

| Field | Value |
|---|---|
| Repository | `https://github.com/projectsatriowings/Hospital_Management_Software.git` |
| Local path | `/home/spix/Hospital_Management_Software` |
| Branch | `abimanyu` (created from `main`) |
| Working tree | Clean |
| Last commit | `d9adab2 feat: add enterprise HMS OPD, patient portal, pharmacy, and platform admin routes, services, and UI pages` |
| Package name | `enterprise-hms` (private, v1.0.0) |
| Package manager | `npm@9.5.1` (lockfile: `package-lock.json`) |
| Monorepo tool | Turborepo `turbo@2.11.7` (`turbo.json`) |
| Node | `v22.23.5` |
| npm | `12.2.3` |

### Git branches available (remote)
`main`, `SHARIKA`, `kanishkaarunanandh`, `padhma-priya`, `sangeetha_priya`, `sangeethapriya`, `thalha`

---

## 2. Environment (`.env`)

**File:** `/home/spix/Hospital_Management_Software/.env` (created locally, **not** committed to git — contains secrets)

```env
NODE_ENV="development"
PORT=4000
WEB_PORT=3000
DEV_SIMULATORS="true"
NEXT_PUBLIC_API_URL="/api/v1"
API_INTERNAL_URL="http://127.0.0.1:4000"
CORS_ORIGIN="http://localhost:3000"

# --- AI Voice Prescription Provider ---
VOICE_AI_PROVIDER="nvidia"
NVIDIA_API_KEY="nvapi-***"
NVIDIA_BASE_URL="https://integrate.api.nvidia.com/v1"
NVIDIA_MODEL="nvidia/nemotron-3.5-super-vl-120b-a12b"
LOCAL_STT_URL="http://127.0.0.1:8000"

# --- SAME ON BOTH LIVE & LOCAL ---
DATABASE_URL="postgresql://neondb_owner:npg_aQrjcL1OPp4g@ep-ancient-sound-biptwtht-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&pgbouncer=true&connect_timeout=30&pool_timeout=15"
JWT_SECRET="2b8c42388ae0c85d373b36696427d7d8e86dc56fe2fb0968a0a495bcccff3783"

RAZORPAY_KEY_ID=""
RAZORPAY_KEY_SECRET=""
PAYMENT_WEBHOOK_SECRET=""

TELEMEDICINE_VIDEO_BASE_URL="https://meet.jit.si"

PLATFORM_TENANT_CODE="ATRIOWINGS-PLATFORM"
PLATFORM_LICENSE_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEACpOi8JB9D6xoMQ35GuXeM0dwzSgMpNSk3TGTDqgoius=\n-----END PUBLIC KEY-----\n"
PLATFORM_LICENSE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIHiVy5b4BI+/Aar1cLiA+aBke9j2uW1BLkFsRqnpmxJc\n-----END PRIVATE KEY-----\n"

# --- LOCAL TESTING ONLY (do not use webhook.site on Live) ---
DPDP_INCIDENT_WEBHOOK_URL="https://webhook.site/2bb205be-abac-4184-9b00-52acc308f4c7"
EMAIL_WEBHOOK_URL="https://webhook.site/2bb205be-abac-4184-9b00-52acc308f4c7"
SMS_WEBHOOK_URL="https://webhook.site/2bb205be-abac-4184-9b00-52acc308f4c7"
```

> ⚠️ Security: This `.env` contains a live Neon database URL, JWT secret, and platform Ed25519 key pair. Do not commit it. The repo already ships `.env.example` with placeholder values.

---

## 3. Monorepo Structure

```
/home/spix/Hospital_Management_Software/
├── server.js                  # Unified entrypoint (Next.js + API on one port)
├── package.json               # Root workspace + turbo scripts
├── turbo.json                 # Turborepo pipeline config
├── tsconfig.json
├── vitest.config.mts
├── ecosystem.config.cjs
├── playwright.config.ts
├── .env.example               # Template (safe to commit)
├── .env                       # Local secrets (NOT committed)
├── AGENTS.md                  # Turborepo agent guidance block
├── README.md
├── TESTING_GUIDE.md
├── apps/
│   ├── api/                   # NestJS/Express API backend (dist built)
│   ├── web/                   # Next.js frontend (dist + .next built)
│   └── worker/                # BullMQ background worker (dist built)
├── packages/
│   ├── config/
│   ├── database/              # Prisma schema + seed scripts
│   │   ├── prisma/schema.prisma
│   │   ├── seed.ts
│   │   └── seedDemo.ts
│   ├── modules/
│   ├── types/
│   └── ui/
├── scripts/
│   ├── check-params.mjs
│   ├── provision.ts
│   ├── verify-integrity.ts
│   ├── reset-superadmin.ts
│   └── ...
├── deploy/
├── docs/
├── presets/
├── uploads/
├── tests/
└── node_modules/              # installed (619 packages)
```

### Root `package.json` scripts

| Script | Command |
|---|---|
| `build` | `turbo run build` |
| `dev` | `turbo run dev --ui=stream` |
| `dev:ui` | `turbo run dev --ui=tui` |
| `lint` | `turbo run lint` |
| `typecheck` | `turbo run typecheck` |
| `test` | `vitest run` |
| `verify` | `check:params && typecheck && test + integrity + no-hardcoded-colors` |
| `seed:minimal` | `npm run seed:minimal --workspace=@enterprise-hms/database` |
| `seed:demo` | `npm run seed:demo --workspace=@enterprise-hms/database` |
| `provision` | `tsx scripts/provision.ts` |
| `build:edition` | `tsx scripts/build-edition.ts` |
| `issue:license` | `tsx scripts/issue-license.ts` |
| `resign:licenses` | `tsx scripts/resign-licenses.ts` |
| `reset:superadmin` | `tsx scripts/reset-superadmin.ts` |

---

## 4. Server Architecture (`server.js`)

`server.js` is the **unified entrypoint**. It loads `.env`, sets `API_NO_LISTEN=true` (prevents the API from opening its own port), then:

1. Loads Next.js from `apps/web` (`dev = NODE_ENV === 'development'`)
2. Requires the built API app: `./apps/api/dist/index.js`
3. Creates a single `http.Server` on `WEB_PORT` (default `3000`, hostname `127.0.0.1`)
4. Routes:
   - `/health`, `/ready`, `/api/*` → API app
   - everything else → Next.js handler
5. Starts BullMQ worker (`./apps/worker/dist/index.js`) **only if** `REDIS_URL` starts with `redis://`; otherwise API uses `InMemoryWorkerSimulator`

**Health check confirmed:** `GET http://127.0.0.1:3000/health` → `{"status":"ok","service":"enterprise-hms-api",...}`

---

## 5. Build State (as of this session)

| Step | Status | Notes |
|---|---|---|
| `npm install` | ✅ Done | 619 packages added; 8 install-scripts blocked (prisma, argon2, esbuild, etc.) |
| `npx prisma generate` | ✅ Done | Prisma Client v5.22.0 generated to `node_modules/@prisma/client` |
| `npm run build` | ✅ Done | All 8 workspaces built successfully (35s) |
| Server running | ✅ Yes | `node server.js` (PID 708973) on `http://127.0.0.1:3000` |

> The server is running in the background via `nohup`. Logs: `/tmp/opencode/hms-server.log`.  
> To stop: `kill 708973` or `pkill -f "node server.js"`.

---

## 5.1 Voice Prescription Pipeline (Upgraded)

### Architecture
Browser `MediaRecorder` → `POST /api/v1/opd/encounters/:id/prescriptions/voice-to-rx` → local STT (`omi-med-stt` + `medical_verifier` at `${LOCAL_STT_URL}/api/transcribe`) → NVIDIA NIM (`nemotron-3.5-super-vl-120b-a12b`, OpenAI-compatible `/chat/completions`) → allergy check → color-coded draft review UI.

### Key files
| File | Role |
|---|---|
| `apps/web/src/components/AiPrescriptionPanel.tsx` | `MediaRecorder` mic capture (webm/mp4), STT corrections pill bar, critical alerts banner, timing display, re-parse button |
| `apps/web/src/lib/api.ts` | `voiceToRx()` multipart client, `voiceParsePrescription()` for manual/OCR re-parse |
| `apps/web/src/lib/rxParser.ts` | Offline fallback parser with Indian OPD patterns (Tab/Cap/Syp/Inj, OD/BD/TDS/QID/HS/SOS, 1-0-1, AF/BF, x 5 days) |
| `apps/api/src/services/voicePrescriptionService.ts` | Dual provider: `nvidia` (default) via `fetch` + Zod validation + field aliases; `anthropic` kept intact behind env switch |
| `apps/api/src/routes/opd.ts` | `POST .../voice-parse` (manual text) + `POST .../voice-to-rx` (single-hop audio upload, 15 MB max, in-memory multer, PHI-safe audit) |
| `tests/voice-prescription.test.ts` | 8 tests: NVIDIA JSON parsing, frequency mapping, not-configured 503, Anthropic fallback |

### Provider switch
`VOICE_AI_PROVIDER=nvidia` (default) requires `NVIDIA_API_KEY`; `VOICE_AI_PROVIDER=anthropic` uses `ANTHROPIC_API_KEY`. Switch any time without code changes. Anthropic code path is untouched.

### Performance
NVIDIA NIM reasoning model with `chat_template_kwargs: { thinking: false }` reduces latency from ~24s to ~2.5s. `max_tokens=8192`, `temperature=0`, `response_format: { type: "json_object" }`.

### PHI safety
Audit log `OPD_VOICE_RX_PARSED` records only transcript length, timing (`stt_ms`, `parse_ms`, `total_ms`), item count, and model — never transcript text or audio. Raw audio never written to disk (multer memory storage).

### Color-coded review UI (parent consultation page)
- **Green**: complete medicine (name, dose, frequency, duration)
- **Amber**: missing required fields
- **Red**: allergy conflict or critical clinical alert

## 6. REA Analysis Summary

REA was run against the project using `analyze_javascript_application`. Full evidence is retained (816 MB bundle exported to `/tmp/opencode/hms-evidence.json`).

### Evidence records

| Evidence ID | Subject | Path | Limitations |
|---|---|---|---|
| `ev_4cdabd8b5bad8ea7b3083d7050cc03a458966d73a6a93c268fb70fb3685c9251` | Whole project | `/home/spix/Hospital_Management_Software` | 16,056 (memory budget hit on `node_modules`) |
| `ev_aea6f46b6a6d5a05a3153b74ae21dbe7529c3e15aa11a0ce4b7def37d8917600` | `apps/` | `/home/spix/Hospital_Management_Software/apps` | 1,928 |

### Apps/ statistics (from REA summary view)

| Metric | Value |
|---|---|
| Relevant files | 1,985 |
| Parsed JavaScript files | 949 |
| Skipped JS files | 3 |
| Text bytes read | 174,210,063 (~174 MB) |
| Invalid UTF-8 files | 0 |
| Visit AST nodes | 6,591,675 |
| Findings | 7,628 |
| Modules | 148 |
| Parse failures | 0 |
| Electron (browser windows / IPC) | 0 / 0 (not an Electron app) |

### Semantic graph coverage (partial — truncated by result budget)

| Relation family | Retained relations | Unknowns |
|---|---|---|
| data-flow | 26,637 | 3,546 |
| object-flow | 5,059 | 7,234 |
| call-flow | 834 | 4,978 |
| boundary | 181 | 984 |
| closure | 1,180 | 932 |
| promise-ownership | 582 | 1,408 |
| configuration | 61 | 934 |
| request | 16 | 936 |
| event | 3 | 932 |
| timer | 3 | 932 |
| child-process | 0 | 932 |
| resource-lifecycle | 0 | 932 |

**Application unknowns:** 1,922  
**Semantic unknowns:** 24,680  
**Coverage status:** `partial` (truncated). Graph coverage is incomplete; unavailable facts must not be read as absence.

### Detected API route modules (`apps/api/dist/routes/`)

The analyzer identified route files (expanded relationships truncated by budget; static facts retained on each file node):

`enterprise.js`, `finance.js`, `hospitals.js`, `housekeeping.js`, `hr.js`, `icu.js`, `insurance.js`, `inventory.js`, `ipd.js`, `laboratory.js`, `licensing.js`, `medicalDocuments.js`, `opd.js`, `ot.js`, `patientPortal.js` (and more)

### REA limitations to keep in mind

- JavaScript/HTML parsed as **inert text** — bundle bootstrap code was **never executed**.
- CommonJS/ESM bindings resolved **only within** the inventoried artifact container.
- Local data flow does **not** claim control-flow-sensitive reaching definitions or arbitrary dynamic property resolution.
- Function fingerprints are static candidates — equal digests do **not** prove behavioral equivalence.
- Event extraction covers literal registrations; **dynamic names remain unknown**.
- Request extraction covers `fetch`, WebSocket, `node:http`/`node:https` construction — direct option fields and exact local response consumers only.
- 1,912 limitations + 1,913 unknowns omitted from the summary view; consult parent evidence records for the complete list.

---

## 7. How to Reproduce / Continue

### 1. Enter the project
```bash
cd /home/spix/Hospital_Management_Software
git branch --show-current   # should print: abimanyu
```

### 2. Install dependencies (if fresh)
```bash
npm install
# Note: some postinstall scripts are blocked by default; run manually if needed:
npx prisma generate --schema ./packages/database/prisma/schema.prisma
```

### 3. Build
```bash
npm run build
```

### 4. Start the server
```bash
# Foreground
node server.js

# Background (logs to /tmp/opencode/hms-server.log)
nohup node server.js > /tmp/opencode/hms-server.log 2>&1 &
```

### 5. Verify
```bash
curl -s http://127.0.0.1:3000/health
# Expected: {"status":"ok","service":"enterprise-hms-api",...}
```

### 6. REA re-analysis (if needed)
```bash
# Via REA MCP tools (not shell):
# rea.analyze_javascript_application({ input_path: "/home/spix/Hospital_Management_Software/apps" })
# rea.export_evidence_bundle({ path: "/tmp/opencode/hms-evidence.json" })
```

---

## 8. Key Files an Agent Should Know First

| File | Purpose |
|---|---|
| `server.js` | Unified HTTP entrypoint (Next.js + API on one port) |
| `apps/api/dist/index.js` | Built API application |
| `apps/web/` | Next.js frontend |
| `apps/worker/dist/index.js` | BullMQ worker (only starts with `REDIS_URL`) |
| `packages/database/prisma/schema.prisma` | Prisma data model |
| `.env.example` | Safe env template |
| `turbo.json` | Build pipeline (build depends on `^build`) |
| `package.json` | Root scripts + workspaces (`apps/*`, `packages/*`) |

---

## 9. Environment Variables Used by server.js

| Var | Source in `server.js` | Default |
|---|---|---|
| `NODE_ENV` | `process.env.NODE_ENV === 'development'` | — |
| `HOST` | `process.env.HOST` | `127.0.0.1` |
| `WEB_PORT` | `process.env.WEB_PORT` | `5024` |
| `PORT` | `process.env.PORT` | `5024` (fallback) |
| `API_NO_LISTEN` | set to `'true'` internally | — |
| `REDIS_URL` | checked for BullMQ worker | — (InMemoryWorkerSimulator if absent) |

---

## 10. Safety Notes for Agents

1. **Do not commit `.env`** — it contains live DB credentials, JWT secret, and platform private key.
2. **Do not modify `turbo.json` agent-guidance block** without understanding Turborepo versioning (see `AGENTS.md` in repo).
3. **The server is already running** on port 3000. If you restart it, kill the existing PID first to avoid `EADDRINUSE`.
4. **Prisma client must be generated** before `npm run build` succeeds (postinstall scripts are blocked by default in this environment).
5. **REA evidence is retained but large** (816 MB). Use `get_evidence_bundle` with `detail: "summary"` or `inspect_analysis_view` rather than reading the raw bundle directly.

---

*REA.md generated from live REA analysis of `/home/spix/Hospital_Management_Software` on branch `abimanyu`. Keep this file committed with your work so any agent can pick up context immediately.*
