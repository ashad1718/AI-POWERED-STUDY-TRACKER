'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const loadController = ({ prisma, otp = {}, email = {}, passwordHash = 'hashed-new-password' }) => {
  const filename = path.resolve(__dirname, '../controllers/auth.controller.js');
  const localRequire = createRequire(filename);
  const stubs = {
    '../config/prisma': {
      prisma,
      toPublicJSON: (user) => ({ id: user.id, name: user.name, email: user.email }),
      comparePassword: async () => true,
      hashPassword: async () => passwordHash,
    },
    '../config/jwt': {
      signAccessToken: () => 'access-token',
      signRefreshToken: () => 'refresh-token',
      verifyRefreshToken: () => ({ id: 'user-1' }),
      hashRefreshToken: (token) => `hash:${token}`,
      compareRefreshToken: () => ({ matches: true }),
      refreshCookieOptions: { httpOnly: true },
      clearCookieOptions: { httpOnly: true },
    },
    '../utils/otp': {
      generateOTP: () => '123456',
      hashOTP: async () => 'otp-hash',
      compareOTP: async () => false,
      ...otp,
    },
    '../services/email.service': {
      sendOTP: async () => undefined,
      ...email,
    },
  };
  const module = { exports: {} };
  const requireStub = (name) => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name);
  const load = vm.runInNewContext(
    `(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`,
    { console, process, setTimeout, clearTimeout },
    { filename }
  );
  load(requireStub, module, module.exports);
  return module.exports;
};

const invoke = (handler, req) => new Promise((resolve) => {
  let settled = false;
  const finish = (result) => {
    if (!settled) {
      settled = true;
      resolve(result);
    }
  };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { finish({ status: this.statusCode, body }); },
    cookie() {},
    clearCookie() {},
  };
  handler(req, res, (error) => finish({ error }));
});

test('forgotPassword returns identical response for existing and non-existing emails', async () => {
  const sentEmails = [];
  const updates = [];
  let dummyHashCalls = 0;
  const existingUser = { id: 'user-1', email: 'exists@example.com', name: 'Student' };

  const controller = loadController({
    prisma: {
      user: {
        findUnique: async ({ where }) => where.email === existingUser.email ? existingUser : null,
        update: async ({ data }) => { updates.push(data); return existingUser; },
      },
    },
    otp: {
      generateOTP: () => '654321',
      hashOTP: async () => { dummyHashCalls += 1; return 'otp-hash'; },
    },
    email: {
      sendOTP: async (to, code) => sentEmails.push({ to, code }),
    },
  });

  const existingRes = await invoke(controller.forgotPassword, { body: { email: 'exists@example.com' } });
  const missingRes = await invoke(controller.forgotPassword, { body: { email: 'missing@example.com' } });

  assert.equal(existingRes.status, 200);
  assert.equal(missingRes.status, 200);
  assert.deepEqual(missingRes.body, existingRes.body);
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0], { to: 'exists@example.com', code: '654321' });
  assert.equal(updates.length, 1);
  assert.equal(dummyHashCalls, 2);
});

test('resendOtp returns identical response for existing and non-existing emails', async () => {
  const sentEmails = [];
  const existingUser = { id: 'user-1', email: 'exists@example.com', name: 'Student' };

  const controller = loadController({
    prisma: {
      user: {
        findUnique: async ({ where }) => where.email === existingUser.email ? existingUser : null,
        update: async () => existingUser,
      },
    },
    email: {
      sendOTP: async (to, code) => sentEmails.push({ to, code }),
    },
  });

  const existingRes = await invoke(controller.resendOtp, { body: { email: 'exists@example.com' } });
  const missingRes = await invoke(controller.resendOtp, { body: { email: 'missing@example.com' } });

  assert.equal(existingRes.status, 200);
  assert.equal(missingRes.status, 200);
  assert.deepEqual(missingRes.body, existingRes.body);
  assert.equal(sentEmails.length, 1);
});

test('verifyOtp returns identical 400 INVALID_OTP for missing user, no OTP, invalid, expired, and max attempts', async () => {
  const updates = [];
  const users = {
    'no-otp@example.com': {
      id: 'u-no-otp', email: 'no-otp@example.com', otpHash: null, otpExpiresAt: null, otpAttempts: 0,
    },
    'invalid@example.com': {
      id: 'u-invalid', email: 'invalid@example.com', otpHash: 'otp-hash',
      otpExpiresAt: new Date(Date.now() + 60_000), otpAttempts: 1,
    },
    'expired@example.com': {
      id: 'u-expired', email: 'expired@example.com', otpHash: 'otp-hash',
      otpExpiresAt: new Date(Date.now() - 1_000), otpAttempts: 0,
    },
    'fifth-attempt@example.com': {
      id: 'u-fifth', email: 'fifth-attempt@example.com', otpHash: 'otp-hash',
      otpExpiresAt: new Date(Date.now() + 60_000), otpAttempts: 4,
    },
    'locked@example.com': {
      id: 'u-locked', email: 'locked@example.com', otpHash: 'otp-hash',
      otpExpiresAt: new Date(Date.now() + 60_000), otpAttempts: 5,
    },
  };

  const controller = loadController({
    prisma: {
      user: {
        findUnique: async ({ where }) => users[where.email] || null,
        update: async ({ where, data }) => { updates.push(JSON.parse(JSON.stringify({ id: where.id, data }))); return {}; },
      },
    },
    otp: {
      // Simulate stubbed true for compareOTP to ensure missing/no-otp/expired never succeed.
      compareOTP: async (candidate, hash) => candidate === '123456' && hash === 'otp-hash',
    },
  });

  const missingUser = await invoke(controller.verifyOtp, { body: { email: 'missing@example.com', otp: '123456' } });
  const noOtp = await invoke(controller.verifyOtp, { body: { email: 'no-otp@example.com', otp: '123456' } });
  const invalidOtp = await invoke(controller.verifyOtp, { body: { email: 'invalid@example.com', otp: '999999' } });
  const expiredOtp = await invoke(controller.verifyOtp, { body: { email: 'expired@example.com', otp: '123456' } });
  const fifthAttempt = await invoke(controller.verifyOtp, { body: { email: 'fifth-attempt@example.com', otp: '999999' } });
  const lockedOtp = await invoke(controller.verifyOtp, { body: { email: 'locked@example.com', otp: '123456' } });

  for (const res of [missingUser, noOtp, invalidOtp, expiredOtp, fifthAttempt, lockedOtp]) {
    assert.equal(res.error?.statusCode, 400);
    assert.equal(res.error?.code, 'INVALID_OTP');
    assert.equal(res.error?.message, 'Invalid or expired verification code.');
  }

  assert.deepEqual(updates, [
    { id: 'u-invalid', data: { otpAttempts: 2 } },
    { id: 'u-fifth', data: { otpHash: null, otpExpiresAt: null, otpAttempts: 0 } },
    { id: 'u-locked', data: { otpHash: null, otpExpiresAt: null, otpAttempts: 0 } },
  ]);
});

test('resetPassword preserves generic error responses, password strength, hashing, and token invalidation', async () => {
  const updates = [];
  const validUser = {
    id: 'u-valid', email: 'valid@example.com', password: 'old-password-hash',
    otpHash: 'otp-hash', otpExpiresAt: new Date(Date.now() + 60_000), otpAttempts: 0,
    refreshToken: 'existing-refresh-hash',
  };
  const expiredUser = {
    id: 'u-expired', email: 'expired@example.com', password: 'old-password-hash',
    otpHash: 'otp-hash', otpExpiresAt: new Date(Date.now() - 1_000), otpAttempts: 0,
  };
  const lockedUser = {
    id: 'u-locked', email: 'locked@example.com', password: 'old-password-hash',
    otpHash: 'otp-hash', otpExpiresAt: new Date(Date.now() + 60_000), otpAttempts: 5,
  };
  const users = {
    [validUser.email]: validUser,
    [expiredUser.email]: expiredUser,
    [lockedUser.email]: lockedUser,
  };

  const controller = loadController({
    prisma: {
      user: {
        findUnique: async ({ where }) => users[where.email] || null,
        update: async ({ where, data }) => { updates.push(JSON.parse(JSON.stringify({ id: where.id, data }))); return {}; },
      },
    },
    otp: {
      compareOTP: async (candidate, hash) => candidate === '123456' && hash === 'otp-hash',
    },
    passwordHash: 'bcrypt-new-password-hash',
  });

  const missingUser = await invoke(controller.resetPassword, {
    body: { email: 'missing@example.com', otp: '123456', newPassword: 'StrongPassword1!' },
  });
  const expired = await invoke(controller.resetPassword, {
    body: { email: 'expired@example.com', otp: '123456', newPassword: 'StrongPassword1!' },
  });
  const locked = await invoke(controller.resetPassword, {
    body: { email: 'locked@example.com', otp: '123456', newPassword: 'StrongPassword1!' },
  });
  const invalid = await invoke(controller.resetPassword, {
    body: { email: 'valid@example.com', otp: '000000', newPassword: 'StrongPassword1!' },
  });

  for (const res of [missingUser, expired, locked, invalid]) {
    assert.equal(res.error?.statusCode, 400);
    assert.equal(res.error?.code, 'INVALID_OTP');
    assert.equal(res.error?.message, 'Invalid or expired verification code.');
  }

  const weakPassword = await invoke(controller.resetPassword, {
    body: { email: 'valid@example.com', otp: '123456', newPassword: 'weak' },
  });
  assert.equal(weakPassword.error?.statusCode, 400);
  assert.equal(weakPassword.error?.code, 'WEAK_PASSWORD');

  const success = await invoke(controller.resetPassword, {
    body: { email: 'valid@example.com', otp: '123456', newPassword: 'StrongPassword1!' },
  });
  assert.equal(success.status, 200);
  assert.equal(success.body.success, true);

  assert.deepEqual(updates.at(-1), {
    id: 'u-valid',
    data: {
      password: 'bcrypt-new-password-hash',
      otpHash: null,
      otpExpiresAt: null,
      otpAttempts: 0,
      refreshToken: null,
    },
  });
});
