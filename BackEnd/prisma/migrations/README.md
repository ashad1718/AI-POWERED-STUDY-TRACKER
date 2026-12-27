# Prisma migration history

This directory contains the Prisma 7.8.0 PostgreSQL migration history for StudyAI:

- `migration_lock.toml` — declares `provider = "postgresql"`.
- `00000000000000_baseline/migration.sql` — initial baseline schema covering `User`, `Achievement`, `Semester`, `Subject`, `Chapter`, `Session`, and `Exam`.

## Database connection roles

- `DATABASE_URL` — Neon **pooled** connection endpoint (`-pooler`), used at runtime by `BackEnd/config/prisma.js` via `@prisma/adapter-pg` with strict TLS (`sslmode=verify-full&channel_binding=require` and `ssl: { rejectUnauthorized: true }`).
- `DIRECT_URL` — Neon **direct (unpooled)** connection endpoint, preferred by `BackEnd/prisma.config.ts` (`process.env["DIRECT_URL"] || process.env["DATABASE_URL"]`) for Prisma CLI migration commands.

Staging and production must always use separate Neon databases/branches. Never run staging commands against production credentials.

## Environment status & safe usage

- **Empty staging database:** The reviewed baseline migration `00000000000000_baseline` is intended to be applied with `prisma migrate deploy --config prisma.config.ts` from `BackEnd/` using the staging `DIRECT_URL`.
- **Existing production database:** Before recording this baseline against production, an operator must take a Neon backup/snapshot, verify the live schema matches `prisma/schema.prisma` using read-only `prisma migrate status` and `prisma migrate diff`, and only then mark the baseline applied with `prisma migrate resolve --applied 00000000000000_baseline` so existing data is not replayed.
- **High-latency connections:** If Prisma CLI hits `P1001` due to default connect timeout, pass `connect_timeout=30` temporarily on `DIRECT_URL` for that invocation while preserving `sslmode=verify-full` and `channel_binding=require`.

Do not use `prisma migrate reset`, `prisma db push`, or an unverified database URL. Vercel builds run `prisma generate` only and intentionally do **not** run migrations automatically.
