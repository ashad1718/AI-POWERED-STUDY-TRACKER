# STAGE 1.9 — CONTROLLED STAGING DEPLOYMENT & LIVE INTEGRATION VERIFICATION REPORT

**Project:** AI-Powered Study Tracker  
**Date:** 2026-12-26  
**Branch / HEAD:** `main` @ `d920f7172c0ddcb16fed553da0d1392bbe9e7f3c` (matches `origin/main`)  
**Mode:** Controlled staging verification (strictly zero production access, zero migrations, zero commits/pushes/deploys, zero secrets exposed)

---

## 1. Executive Summary

Stage 1.9 executed all locally verifiable repository, configuration, security, and regression checks without altering source files, touching production infrastructure, running migrations, installing dependencies, or printing secrets.

**Live staging deployment and integration phases (Phases 2–6) are `BLOCKED` by missing external tooling and staging credentials in this environment:**
- No `.vercel/` project linkage directory exists.
- `vercel` CLI is not installed.
- `psql` CLI is not installed.
- No `.env`, `BackEnd/.env`, `FrontEnd/.env`, or `.env.staging` files exist.
- All staging environment variables (`DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CLIENT_ORIGIN`, `VITE_API_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `SMTP_*`, `EMAIL_*`, `UPSTASH_REDIS_REST_*`, `REDIS_URL`) are `UNSET`.

**Overall Stage 1.9 Result:** **BLOCKED (Local Regression: PASS; Live Staging Integration: NOT VERIFIED)**  
No live verification results were fabricated. Exact manual actions to unblock staging deployment and verification are provided in Sections 3–7 and 17.

---

## 2. Repository Baseline

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| Branch is `main` | `PASS` | Locally verified | `git rev-parse --abbrev-ref HEAD` → `main` |
| HEAD matches production baseline | `PASS` | Locally verified | `d920f7172c0ddcb16fed553da0d1392bbe9e7f3c` (`=== origin/main`) |
| Uncommitted work preserved | `PASS` | Locally verified | `82` pre-existing status entries intact, `0` staged |
| Source files altered in Stage 1.9 | `NOT APPLICABLE` | Locally verified | Zero source modifications made (only this report added) |
| Secret hygiene | `PASS` | Locally verified | No `.env` files present or tracked; zero secret values printed |

---

## 3. Staging Environment Isolation

| Check | Status | Verification Scope | Notes |
|---|---|---|---|
| `VITE_API_URL` configured for staging | `BLOCKED` | Externally unverified | `VITE_API_URL=UNSET`; no staging Vercel deployment linked |
| `CLIENT_ORIGIN` configured for staging | `BLOCKED` | Externally unverified | `CLIENT_ORIGIN=UNSET` |
| Production API fallback risk | `WARNING` | Locally verified | `FrontEnd/src/services/api.js:8-10` and `FrontEnd/src/services/geminiApi.js:8-10` fall back to `https://ai-powered-study-tracker.vercel.app/api...` whenever `hostname !== 'localhost'` and `VITE_API_URL` is unset |
| Separate Neon staging branch URL | `BLOCKED` | Externally unverified | `DATABASE_URL=UNSET` |
| `api-config.test.js` fallback behavior | `PASS` | Locally verified | Explicitly tested (`FrontEnd/src/test/api-config.test.js`) |

**Required manual setup before staging deploy:**
1. Create a dedicated **Neon staging branch** (never use production).
2. In a **Vercel Preview/Staging** environment, set:
   - `NODE_ENV=production`
   - `DATABASE_URL` = staging Neon **pooled** (`-pooler`) URL with `?sslmode=verify-full`
   - `DIRECT_URL` = staging Neon **direct (unpooled)** URL for CLI migration inspection only
   - `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` = freshly generated staging-only secrets
   - `CLIENT_ORIGIN` = exact staging frontend origin (no trailing slash)
   - `VITE_API_URL` = exact staging backend base URL ending in `/api/v1` (mandatory to avoid falling back to production!)
   - `GEMINI_API_KEY` = staging-only Gemini API key
   - `GEMINI_MODEL=gemini-3.5-flash-lite`
   - Optional SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (or `EMAIL_USER`, `EMAIL_APP_PASSWORD`, `EMAIL_FROM`)

---

## 4. Vercel Configuration

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| `vercel.json` build & rewrite rules | `PASS` | Locally verified | `framework: "vite"`, runs `prisma:generate` + `vite build --outDir ../dist`, rewrites `/api/(.*)` → `/api/index.js` and SPA fallback → `/index.html` |
| No destructive migrations in build | `PASS` | Locally verified | `vercel.json` does not invoke `prisma migrate deploy` or `db push` |
| `.vercel` project link / CLI | `BLOCKED` | Blocked by missing tooling | No `.vercel/` directory; `vercel` CLI not installed |
| Actual Vercel function `maxDuration` | `NOT VERIFIED` | Externally unverified | No `functions.*.maxDuration` in `vercel.json`; cannot inspect Vercel plan limit remotely |
| Gemini budget vs Hobby 10s limit | `WARNING` | Locally verified | `TOTAL_EXECUTION_BUDGET_MS = 25000` fits Pro/Fluid Compute (60s) and frontend Axios `30000ms` timeout, but exceeds Hobby's default `10s` limit during multi-model retry fallback |

**Recommendation:** Verify the actual Vercel plan `maxDuration` in the project dashboard. Either confirm `maxDuration >= 30` (via Vercel plan or `vercel.json` `functions` config where supported) or lower `TOTAL_EXECUTION_BUDGET_MS` accordingly for Hobby-tier deployments.

---

## 5. Neon Database Verification

| Check | Status | Verification Scope | Notes |
|---|---|---|---|
| Staging branch identity verified | `BLOCKED` | Blocked by missing credentials | `DATABASE_URL=UNSET`, `psql` not installed |
| Pooled (`-pooler`) runtime URL | `NOT VERIFIED` | Externally unverified | Must be verified in Vercel Preview env vars |
| Direct (unpooled) `DIRECT_URL` | `WARNING` | Locally verified | `BackEnd/prisma.config.ts:12` still reads `process.env["DATABASE_URL"]`; zero `DIRECT_URL` references exist |
| Conservative serverless pool limits | `PASS` | Locally verified | `BackEnd/config/prisma.js`: `max: 2` on Vercel, `max: 5` elsewhere, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`, `maxUses: 7500`, safe `pool.on('error')`, `closePool()` on shutdown |
| Live staging DB connectivity | `NOT VERIFIED` | Externally unverified | Not executed |

---

## 6. TLS Security Verification

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| Current TLS setting | `WARNING` | Locally verified | `BackEnd/config/prisma.js:49-53` still sets `ssl: { rejectUnauthorized: false }` |
| `pg@8.22.0` SSL override behavior | `WARNING` | Locally verified | Stage 1.8 confirmed `pg-connection-string` parses `sslmode=verify-full` / `require` as verified TLS, and passing `ssl: { rejectUnauthorized: false }` overrides and disables certificate checks |
| Live Neon strict TLS test | `NOT VERIFIED` | Blocked by missing credentials | No Neon staging branch URL available; intentionally did NOT modify `prisma.js` blindly without testing |

**Action required on staging branch:** Remove `ssl: { rejectUnauthorized: false }` (or switch to `ssl: { rejectUnauthorized: true }` / rely on `?sslmode=verify-full` in `DATABASE_URL`), deploy to staging, and verify cold-start queries, transactions, and zero TLS warnings before promoting.

---

## 7. Prisma Migration Readiness

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| Offline Prisma schema syntax | `PASS` | Locally verified | `prisma validate` with synthetic placeholder URL passed |
| Existing migration history | `WARNING` | Locally verified | `BackEnd/prisma/migrations/` contains only `README.md` (no migration files) |
| `DIRECT_URL` separation in `prisma.config.ts` | `WARNING` | Locally verified | Reads `DATABASE_URL` only; update to `DIRECT_URL` before running migrations |
| Staging backup / branch snapshot | `NOT VERIFIED` | Blocked by missing access | Confirm before any baseline operation |
| Live `prisma migrate status` / `diff` | `BLOCKED` | Blocked by missing credentials | Skipped safely; no migrations created or applied |
| Unauthorized migrations executed | `PASS` | Locally verified | None executed (`migrate reset`, `db push`, `migrate deploy` never run) |

**Exact read-only commands once staging `DIRECT_URL` is configured (do NOT run against production):**
```bash
cd BackEnd
npx prisma migrate status --config prisma.config.ts
npx prisma migrate diff --config prisma.config.ts --from-config-datasource --to-schema=prisma/schema.prisma
```

---

## 8. Rate-Limiting Verification

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| Endpoint-specific auth/OTP limits | `PASS` | Locally verified | `loginLimiter` (15 failed/15m), `registerLimiter` (10/15m), `otpRequestLimiter` (5/15m), `otpVerifyLimiter` (10/15m) |
| AI & planner IP + per-user limits | `PASS` | Locally verified | `geminiLimiter` (5/1m on `/api/ai`, `/api/planner`, `/api/v1/planner`); `analyzeStudy` (60s), `chatStudy` (5s + 5/1m + 4000-char check), `planner` (15s per plan type + 4/1m combined; `?initial=true` bypass removed) |
| `trust proxy` spoofing protection | `PASS` | Locally verified | `getTrustProxySetting()` returns `1` on Vercel, `false` default elsewhere, rejects `TRUST_PROXY=true`; tested against spoofed `X-Forwarded-For` |
| Upstash Redis provisioned | `NOT VERIFIED` | Blocked by missing credentials | `UPSTASH_REDIS_REST_URL=UNSET`, `UPSTASH_REDIS_REST_TOKEN=UNSET`, `REDIS_URL=UNSET`; no Redis packages installed |
| Cross-instance enforcement on Vercel | `WARNING` | Locally verified | Current `MemoryStore` and in-memory `Map`s are per-instance only |

**Implementation plan (pending approval & provisioning):**
1. Provision an Upstash Redis database (serverless HTTP/REST).
2. Approve installing `@upstash/ratelimit` and `@upstash/redis` (or `rate-limit-redis`).
3. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Vercel Preview then Production.
4. Swap `express-rate-limit` `MemoryStore` and controller `Map` cooldowns to the shared store while preserving existing thresholds and error codes.

---

## 9. Gemini Integration Verification

| Check | Status | Verification Scope | Evidence |
|---|---|---|---|
| Model config & fallback ordering | `PASS` | Locally verified | `BackEnd/config/ai.js`: `gemini-3.5-flash-lite` primary; `gemini-3.6-flash`, `gemini-3.8-flash` fallbacks; `v1`; `@google/genai@2.8.0` |
| Timeout / retry budget & error masking | `PASS` | Locally verified | `25s` total budget, `12s` per-request timeout, `1` retry/model, `3` max models, `429` immediate failover, safe normalized errors |
| Staging `GEMINI_API_KEY` present | `BLOCKED` | Externally unverified | `GEMINI_API_KEY=UNSET` |
| Live `POST /api/ai/analyze` | `NOT VERIFIED` | Blocked by missing credentials | Not executed |
| Live `POST /api/ai/chat` | `NOT VERIFIED` | Blocked by missing credentials | Not executed |
| Live `GET /api/planner/daily` | `NOT VERIFIED` | Blocked by missing credentials | Not executed |

---

## 10. Authentication and Authorization Smoke Tests

| Flow | Local Automated Status | Live Staging Status | Notes |
|---|---|---|---|
| Registration | `PASS` (unit/validation) | `NOT VERIFIED` | Blocked by missing staging URL/credentials |
| Login (generic `INVALID_CREDENTIALS`) | `PASS` (unit/timing stub) | `NOT VERIFIED` | Dummy bcrypt compare verified locally |
| Refresh token rotation & hash | `PASS` (unit) | `NOT VERIFIED` | Concurrent reuse rejection verified locally |
| Logout revocation | `PASS` (unit) | `NOT VERIFIED` | Clears DB hash and httpOnly cookie |
| Email OTP & Password Reset | `PASS` (unit/enumeration) | `NOT VERIFIED` | Requires staging SMTP credentials |
| CORS origin isolation | `PASS` (unit) | `NOT VERIFIED` | Strict `CLIENT_ORIGIN`; rejects non-matching origins |
| Ownership / IDOR protection | `PASS` (unit) | `NOT VERIFIED` | Verified across session, chapter, subject, exam, achievement |

---

## 11. Application Feature Smoke Tests (18-Item Checklist)

Because no isolated staging deployment is accessible from this environment, **all 18 live staging smoke tests are `NOT VERIFIED` (blocked by missing staging URL, Vercel link, Neon branch, Gemini key, and SMTP credentials):**

1. Application loads — `NOT VERIFIED`
2. Registration — `NOT VERIFIED`
3. Email OTP verification — `NOT VERIFIED`
4. Login — `NOT VERIFIED`
5. Refresh token — `NOT VERIFIED`
6. Logout — `NOT VERIFIED`
7. Password reset — `NOT VERIFIED`
8. Dashboard loading — `NOT VERIFIED`
9. Semester management — `NOT VERIFIED`
10. Subject and chapter management — `NOT VERIFIED`
11. Study session creation — `NOT VERIFIED`
12. Study session deletion — `NOT VERIFIED`
13. Study analytics — `NOT VERIFIED`
14. AI Study Coach — `NOT VERIFIED`
15. AI Planner — `NOT VERIFIED`
16. Achievements — `NOT VERIFIED`
17. Heatmap — `NOT VERIFIED`
18. Theme switching — `NOT VERIFIED`

---

## 12. Automated Test Results (Phase 7 vs Stage 1.8)

| Check | Stage 1.8 | Stage 1.9 | Status | Regressions |
|---|---|---|---|---|
| `npm test --prefix BackEnd` | 115/115 pass | **115/115 pass** (0 fail, 0 skip) | `PASS` | None |
| `npm test --prefix FrontEnd` | 16/16 pass (6 files) | **16/16 pass (6 files)** | `PASS` | None |
| `npm run lint --prefix FrontEnd` | 0 errors, 0 warnings | **0 errors, 0 warnings** | `PASS` | None |
| `npm run build --prefix FrontEnd` | Passed (2804 modules, 845ms) | **Passed (2804 modules, 580ms)** | `PASS` | None |
| Backend syntax + import check | 53 files, 150 imports, 0 broken | **53 files, 150 imports, 0 broken** | `PASS` | None |
| `prisma validate` (placeholder URL) | Valid | **Valid** | `PASS` | None |

---

## 13. Security Findings

- **No new security regressions introduced** in Stage 1.9.
- **Confirmed open security items:**
  1. `ssl: { rejectUnauthorized: false }` disables TLS verification (`BackEnd/config/prisma.js:51`).
  2. Per-instance in-memory rate limiting on Vercel (no Upstash Redis shared store).
  3. Staging frontend fallback to production API URL if `VITE_API_URL` is omitted (`FrontEnd/src/services/api.js:8-10`, `geminiApi.js:8-10`).
  4. `DIRECT_URL` not yet separated in `BackEnd/prisma.config.ts:12`.

---

## 14. Unresolved Issues

1. Missing staging environment, `.vercel` link, `vercel` CLI, `psql`, and all staging env vars (`DATABASE_URL`, `DIRECT_URL`, `VITE_API_URL`, `CLIENT_ORIGIN`, `GEMINI_API_KEY`, SMTP, Upstash).
2. Unverified PostgreSQL strict TLS against a live Neon staging branch.
3. No Prisma migration history / unverified schema drift against Neon.
4. Unverified live Gemini API key & model availability + unverified Vercel `maxDuration`.
5. Deferred schema migration items: missing indexes (`Session [userId, chapterId]`, FK indexes, heatmap index), `Chapter.completedAt DateTime?`, partial unique active `Semester` index.
6. Large uncommitted working tree (`82` entries) awaiting human review and structured commit plan.

---

## 15. Evidence and Commands

- Git baseline: `git rev-parse --abbrev-ref HEAD`, `git rev-parse HEAD`, `git rev-parse --verify origin/main`, `git status --short | wc -l`, `git diff --cached --name-only | wc -l`
- Environment presence (boolean only, zero values printed): checked all 23 relevant env var names + `.vercel/` + `.env` key names + `which vercel psql`
- Backend tests: `npm test --prefix BackEnd` → `tests 115 | pass 115 | fail 0 | skipped 0`
- Frontend tests: `npm test --prefix FrontEnd` → `Test Files 6 passed (6) | Tests 16 passed (16)`
- Frontend lint: `npm run lint --prefix FrontEnd` → exit `0`
- Frontend build: `npm run build --prefix FrontEnd` → `✓ built in 580ms`
- Prisma schema validation: `DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npx --prefix BackEnd prisma validate --config BackEnd/prisma.config.ts` → valid
- Backend syntax & imports: `FILES_SYNTAX_OK=53 IMPORTS_CHECKED=150 BROKEN=0`

---

## 16. Production Readiness Assessment

**NOT READY FOR PRODUCTION.**

Local code quality, tests, lint, build, and application security controls all pass. Production promotion remains blocked by:
1. Unverified live staging deployment & all 18 smoke tests.
2. Unverified strict TLS (`rejectUnauthorized: false` still present in `BackEnd/config/prisma.js`).
3. Missing Prisma migration baseline and `DIRECT_URL` separation.
4. Unverified live Gemini API key and Vercel `maxDuration`.
5. Unprovisioned shared serverless rate-limit store (Upstash Redis).
6. Uncommitted 82-entry working tree awaiting human diff review and commit.

---

## 17. Recommended Stage 2.0 Plan

1. **Git review & commit checkpoint**: Review and commit the audited working-tree changes in clean logical commits on a staging/release branch (preserving `main` baseline `d920f7172c0ddcb16fed553da0d1392bbe9e7f3c`).
2. **Provision isolated staging infrastructure**: Create a Neon staging branch + Vercel Preview deployment with all env vars listed in Section 3 (explicit `VITE_API_URL` and `CLIENT_ORIGIN` mandatory).
3. **Execute live staging checks (unblock Phases 2–6)**:
   - Update `BackEnd/prisma.config.ts` to prefer `DIRECT_URL` with safe documentation.
   - Run read-only `prisma migrate status` and `prisma migrate diff` against the staging branch.
   - Test removing `ssl: { rejectUnauthorized: false }` with `?sslmode=verify-full`.
   - Smoke-test Gemini (`analyze`, `chat`, `planner/daily`), verify `maxDuration`, and execute the full 18-item smoke-test checklist with disposable test accounts.
4. **Provision Upstash Redis (upon approval)**: Replace per-instance `MemoryStore`/`Map` limits with shared serverless rate limiting.
5. **Post-baseline migration**: After verifying the Neon baseline migration, ship a reviewed migration adding Stage 1.7 indexes and `Chapter.completedAt DateTime?`.
6. **Production go/no-go gate**: Promote only after every staging check passes with zero critical/high blockers.
