'use strict';

const rateLimit = require('express-rate-limit');

// NOTE (Serverless Limitation):
// express-rate-limit defaults to an in-memory MemoryStore. On Vercel serverless
// deployments, each isolated function instance maintains its own counter, so
// these limits are best-effort per instance rather than globally enforced.
// For reliable cross-instance rate limiting, configure a shared external store
// (for example, Upstash Redis via @upstash/ratelimit or Redis via rate-limit-redis)
// once approved and provisioned.
//
// Client IP resolution uses Express's `req.ip`, which honors the narrow
// `trust proxy` setting configured in app.js (1 hop on Vercel; false by default
// elsewhere) rather than blindly trusting arbitrary X-Forwarded-For headers.

const createRateLimitMessage = (message, code) => ({
  success: false,
  error: { message, code },
});

const authRateLimitHandler = (req, res, next, options) => {
  console.warn(`[RATE-LIMIT EXCEEDED] Limit: ${options.max}`);
  res.status(options.statusCode).json(options.message);
};

// General API Rate Limiter (IP-based)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many requests. Please try again later.', 'RATE_LIMITED'),
});

// General Authentication Rate Limiter (IP-based, backward-compatible export)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many auth attempts. Please try again in 15 minutes.', 'AUTH_RATE_LIMITED'),
  handler: authRateLimitHandler,
});

// Login Rate Limiter (IP-based; skips successful logins to avoid locking shared NAT users)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many auth attempts. Please try again in 15 minutes.', 'AUTH_RATE_LIMITED'),
  handler: authRateLimitHandler,
});

// Registration Rate Limiter (IP-based)
const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many auth attempts. Please try again in 15 minutes.', 'AUTH_RATE_LIMITED'),
  handler: authRateLimitHandler,
});

// OTP Request Rate Limiter (IP-based; forgot-password and resend-otp)
const otpRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many verification code requests. Please try again in 15 minutes.', 'AUTH_RATE_LIMITED'),
  handler: authRateLimitHandler,
});

// OTP Verification & Password Reset Rate Limiter (IP-based; paired with 5-attempt per-account lockout)
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many verification attempts. Please try again in 15 minutes.', 'AUTH_RATE_LIMITED'),
  handler: authRateLimitHandler,
});

// Gemini AI & Planner Rate Limiter (IP-based: 5 requests per minute)
const geminiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: createRateLimitMessage('Too many AI requests. Please wait a moment.', 'AI_RATE_LIMITED'),
});

// Middleware to log rate limit status for auth requests
const logAuthRateLimit = (req, res, next) => {
  if (req.rateLimit) {
    console.log(`[RATE-LIMIT] Auth Attempts: ${req.rateLimit.current}/${req.rateLimit.limit} | Remaining: ${req.rateLimit.remaining}`);
  }
  next();
};

module.exports = {
  apiLimiter,
  authLimiter,
  loginLimiter,
  registerLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
  geminiLimiter,
  logAuthRateLimit,
};
