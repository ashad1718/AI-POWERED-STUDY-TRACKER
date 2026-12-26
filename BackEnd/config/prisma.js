'use strict';

const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { isVercelRuntime } = require('./runtime');

const GLOBAL_DB_KEY = '__studyaiDb';

const getSafeErrorSummary = (error) => {
  const errorName = error?.name || error?.constructor?.name || 'Error';
  const errorCode = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? ` (${error.code})`
    : '';
  return `${errorName}${errorCode}`;
};

// Conservative pool limits tailored for Neon PostgreSQL + Vercel serverless.
// - On Vercel: max=2 avoids multiplying default max=10 across concurrent warm
//   instances while still allowing a pair of parallel queries per invocation.
// - Outside Vercel: max=5 suits a single long-lived Node process safely.
// - idleTimeoutMillis releases idle clients quickly so Neon can scale to zero.
// - connectionTimeoutMillis fails fast rather than hanging until platform timeout.
// - maxUses periodically recycles connections on long-lived processes.
const POOL_CONFIG = {
  max: isVercelRuntime() ? 2 : 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  maxUses: 7_500,
};

const getOrCreateDatabase = () => {
  if (globalThis[GLOBAL_DB_KEY]) {
    return globalThis[GLOBAL_DB_KEY];
  }

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('Database configuration is incomplete. DATABASE_URL is required.');
  }

  // NOTE (TLS Verification — Pending Staging Verification):
  // `ssl: { rejectUnauthorized: false }` currently disables server certificate
  // verification and must be replaced with verified TLS (e.g. removing
  // `rejectUnauthorized: false` and using `sslmode=verify-full` / `ssl: true`)
  // ONLY after verifying compatibility against a non-production Neon branch.
  // It is intentionally left unchanged here to avoid breaking production blindly.
  const pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: false },
    ...POOL_CONFIG,
  });

  // Prevent unhandled 'error' events from idle clients (e.g. Neon scale-to-zero)
  // from crashing the Node process. Log only safe error metadata.
  pool.on('error', (err) => {
    console.error(`[DB POOL] Idle client error: ${getSafeErrorSummary(err)}`);
  });

  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  const instance = { pool, prisma };
  globalThis[GLOBAL_DB_KEY] = instance;
  return instance;
};

const { pool, prisma } = getOrCreateDatabase();

let poolClosePromise = null;
const closePool = async () => {
  if (!poolClosePromise) {
    poolClosePromise = (async () => {
      if (typeof pool?.end === 'function' && !pool.ended) {
        await pool.end();
      }
      if (globalThis[GLOBAL_DB_KEY]?.pool === pool) {
        delete globalThis[GLOBAL_DB_KEY];
      }
    })();
  }
  return poolClosePromise;
};

/**
 * toPublicJSON
 * Returns a safe public representation of the User record.
 */
const toPublicJSON = (user) => {
  if (!user) return null;
  return {
    id:               user.id,
    name:             user.name,
    email:            user.email,
    location:         user.location || '',
    avatarUrl:        user.avatarUrl || '',
    twoFactorEnabled: user.twoFactorEnabled || false,
    createdAt:        user.createdAt,
  };
};

/**
 * comparePassword
 * Compares a candidate password against the hashed password.
 */
const comparePassword = async (candidatePassword, hashedPassword) => {
  if (!candidatePassword || !hashedPassword) return false;
  return bcrypt.compare(candidatePassword, hashedPassword);
};

/**
 * hashPassword
 * Hashes a plain text password.
 */
const hashPassword = async (password) => {
  return bcrypt.hash(password, 12);
};

module.exports = {
  prisma,
  pool,
  closePool,
  POOL_CONFIG,
  toPublicJSON,
  comparePassword,
  hashPassword,
};
