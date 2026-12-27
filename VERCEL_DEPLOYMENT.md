# StudyAI Vercel Deployment Guide

This guide describes how to deploy StudyAI (React/Vite frontend and Express/Prisma backend) to **Vercel** as a single unified project using Serverless Functions for the API and static hosting for the frontend.

> **Environment isolation requirement:** Staging and production **must** use **separate Vercel projects** and **separate Neon PostgreSQL databases/branches**. Never copy production secrets or connection strings into staging.

---

## ⚡ Environment Variable Checklist

Set these in each Vercel project's settings (**never** commit `.env` files or real credentials):

| Environment Variable | Required / Optional | Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | Recommended | Set to `production` (Vercel also auto-sets `VERCEL` / `VERCEL_ENV`). |
| `DATABASE_URL` | **Required** | Neon **pooled** connection string (`-pooler`) with `sslmode=verify-full&channel_binding=require`. Used at runtime by `BackEnd/config/prisma.js`. |
| `DIRECT_URL` | **Required for CLI** (optional at Vercel runtime) | Neon **direct / unpooled** connection string with `sslmode=verify-full&channel_binding=require`. Preferred by `BackEnd/prisma.config.ts` for Prisma CLI migrations. |
| `CLIENT_ORIGIN` | **Required** | Exact origin for that Vercel project, **without a trailing slash** (e.g., `https://<staging-project>.vercel.app` for staging, or your production origin for production). Used for credentialed CORS. |
| `VITE_API_URL` | **Required** (build-time) | Same origin plus `/api/v1`, **without a trailing slash** (e.g., `https://<staging-project>.vercel.app/api/v1`). When unset outside `localhost`, the frontend uses same-origin relative fallbacks (`/api/v1` for REST, `/api` for Gemini) and never falls back to the production domain. |
| `JWT_ACCESS_SECRET` | **Required** | Fresh random secret unique to the environment (e.g., `openssl rand -base64 32`). |
| `JWT_REFRESH_SECRET` | **Required** | Separate fresh random secret unique to the environment. |
| `JWT_ACCESS_EXPIRES_IN` | Optional | Defaults to `15m`. |
| `JWT_REFRESH_EXPIRES_IN` | Optional | Defaults to `7d`. |
| `GEMINI_API_KEY` | Required for AI features | Google Gemini API key (separate staging key recommended). Backend-only; never expose in frontend env vars. |
| `GEMINI_MODEL` | Optional | Defaults to `gemini-3.5-flash-lite` (or another supported text-generation model). |
| `SMTP_HOST` | Required for non-Gmail SMTP | Sandbox SMTP host for staging (if omitted, defaults to `smtp.gmail.com:465`). |
| `SMTP_PORT` | Optional | Defaults to `587` when `SMTP_HOST` is set (`secure: true` automatically on `465`). |
| `SMTP_USER` | Required for OTP / reset email | SMTP username (legacy alias: `EMAIL_USER`). |
| `SMTP_PASS` | Required for OTP / reset email | SMTP password / token (legacy alias: `EMAIL_APP_PASSWORD`). |
| `SMTP_FROM` | Optional | Defaults to `SMTP_USER` (legacy alias: `EMAIL_FROM`). |

### Same-origin authentication note

Refresh-token cookies are issued with `httpOnly: true`, `secure: true` (in production/Vercel runtimes), `sameSite: 'strict'`, and no `domain` attribute. Keep frontend and backend on the **same origin** inside a unified Vercel project so login, refresh, and logout cookies work reliably.

---

## 🚀 Step-by-Step Vercel Setup

### 1. Import Repository
1. Log in to your [Vercel Dashboard](https://vercel.com).
2. Click **Add New** > **Project** and import the StudyAI GitHub repository.
3. For staging, create a **dedicated staging project** configured to deploy from the `staging` branch. Keep production in its own separate Vercel project on `main`.

### 2. Configure Project Settings
- **Framework Preset**: **Vite** (also pinned in `vercel.json`).
- **Root Directory**: Repository root (`./`). Do *not* select `FrontEnd` or `BackEnd`.
- **Install / Build / Output**: Managed by `vercel.json`:
  - Install: `npm install && npm install --prefix BackEnd --omit=dev && npm install --prefix FrontEnd`
  - Build: `npm run prisma:generate --prefix BackEnd && npm run build --prefix FrontEnd -- --outDir ../dist`
  - Output Directory: `dist`
- **Routing**: `vercel.json` rewrites `/api/(.*)` to `api/index.js` and all other paths to `/index.html`.
- **Serverless timeout (`maxDuration`)**: Not pinned in `vercel.json`. Verify your Vercel plan's effective function duration limit before adjusting database or Gemini timeouts.

### 3. Deploy & Smoke Test
After deploying staging, measure cold-start `/api/health`, first authenticated DB query (for Neon scale-to-zero latency vs. the pool timeout in `BackEnd/config/prisma.js`), warm query latency, auth cookie refresh flow, and AI endpoints. Note that `express-rate-limit` currently uses in-memory storage (per-instance only on Vercel).

---

## 🗄️ Prisma, Neon TLS & Migration History

The backend uses Prisma **7.8.0** with `@prisma/adapter-pg` on Neon PostgreSQL:

- **Runtime (`BackEnd/config/prisma.js`):** Uses pooled `DATABASE_URL` only, enforces `ssl: { rejectUnauthorized: true }` with `sslmode=verify-full&channel_binding=require`, and applies conservative pool limits (`max: 2` on Vercel, `max: 5` elsewhere).
- **CLI (`BackEnd/prisma.config.ts`):** Prefers `DIRECT_URL` (unpooled) and falls back to `DATABASE_URL` only when `DIRECT_URL` is unset.
- **Migration history (`BackEnd/prisma/migrations/`):** Contains `migration_lock.toml` (`provider = "postgresql"`) and the reviewed baseline migration `00000000000000_baseline/migration.sql`.

Vercel builds run `prisma generate` only and **never** run `prisma migrate deploy` or `prisma db push`.

### Initializing an empty database (e.g., staging)
From `BackEnd/`, with `DIRECT_URL` pointing to the verified empty target database:

```bash
npx prisma migrate deploy --config prisma.config.ts
npx prisma migrate status --config prisma.config.ts
```

### Baselining an existing database (e.g., production)
Before running any migration command against an existing database, take a Neon backup/snapshot and run read-only verification first:

```bash
npx prisma migrate status --config prisma.config.ts
npx prisma migrate diff \
  --config prisma.config.ts \
  --from-config-datasource \
  --to-schema=prisma/schema.prisma
```

Only after confirming the live schema matches `prisma/schema.prisma` and receiving explicit approval, record the baseline without replaying SQL:

```bash
npx prisma migrate resolve \
  --config prisma.config.ts \
  --applied 00000000000000_baseline
```

Never run `prisma migrate reset`, `prisma db push`, or unverified database commands against staging or production.

---

## 🛠️ Local Testing (Optional)

To test serverless routing locally:
```bash
npm install -g vercel
vercel dev
```
This runs the static frontend and `api/index.js` together on a local port, mirroring Vercel's same-origin routing.
