'use strict';

const isVercelRuntime = () => Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

const isProductionRuntime = () => (
  process.env.NODE_ENV === 'production' || isVercelRuntime()
);

const isDevelopmentRuntime = () => (
  process.env.NODE_ENV === 'development' && !isVercelRuntime()
);

/**
 * Determine the narrowest safe Express `trust proxy` setting.
 * - On Vercel: trust exactly 1 reverse-proxy hop (Vercel edge network) so
 *   Express ignores attacker-spoofed leftmost X-Forwarded-For entries while
 *   resolving the client IP for rate limiting.
 * - Elsewhere: default to false (ignore forwarded headers) unless an explicit
 *   non-negative integer hop count is configured via TRUST_PROXY.
 * - Never enables permissive `trust proxy = true`.
 */
const getTrustProxySetting = () => {
  if (isVercelRuntime()) {
    return 1;
  }

  const raw = process.env.TRUST_PROXY?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    return hops > 0 ? hops : false;
  }

  return false;
};

module.exports = {
  isVercelRuntime,
  isProductionRuntime,
  isDevelopmentRuntime,
  getTrustProxySetting,
};
