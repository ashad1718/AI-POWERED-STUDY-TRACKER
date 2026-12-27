'use strict';

const { prisma, toPublicJSON, comparePassword, hashPassword } = require('../config/prisma');
const AppError     = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  hashRefreshToken,
  compareRefreshToken,
  refreshCookieOptions,
  clearCookieOptions,
} = require('../config/jwt');
const { generateOTP, hashOTP, compareOTP } = require('../utils/otp');
const { sendOTP } = require('../services/email.service');
const { assertStrongPassword } = require('../utils/passwordValidation');

const GENERIC_OTP_SENT_MESSAGE = 'If an account with that email exists, a verification code has been sent.';
const INVALID_OTP_MESSAGE = 'Invalid or expired verification code.';
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';
const MAX_OTP_ATTEMPTS = 5;

let dummyOtpHashPromise = null;
const getDummyOtpHash = () => {
  if (!dummyOtpHashPromise) {
    dummyOtpHashPromise = hashOTP('000000');
  }
  return dummyOtpHashPromise;
};

let dummyPasswordHashPromise = null;
const getDummyPasswordHash = () => {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword('dummy-password-for-timing-mitigation');
  }
  return dummyPasswordHashPromise;
};

const clearOtpState = async (userId) => {
  await prisma.user.update({
    where: { id: userId },
    data: {
      otpHash: null,
      otpExpiresAt: null,
      otpAttempts: 0,
    },
  });
};

const verifyUserOtpOrThrow = async (normalizedEmail, otp) => {
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  // Always return the same status, code, and message whether the account does
  // not exist, has no active OTP, has an expired OTP, or fails verification.
  if (!user || !user.otpHash || !user.otpExpiresAt) {
    await compareOTP(otp, await getDummyOtpHash());
    throw new AppError(INVALID_OTP_MESSAGE, 400, 'INVALID_OTP');
  }

  if (Date.now() > new Date(user.otpExpiresAt).getTime()) {
    throw new AppError(INVALID_OTP_MESSAGE, 400, 'INVALID_OTP');
  }

  if (user.otpAttempts >= MAX_OTP_ATTEMPTS) {
    await clearOtpState(user.id);
    console.warn('[OTP] Verification failed: Maximum attempts exceeded');
    throw new AppError(INVALID_OTP_MESSAGE, 400, 'INVALID_OTP');
  }

  const isMatch = await compareOTP(otp, user.otpHash);
  if (!isMatch) {
    const updatedAttempts = user.otpAttempts + 1;
    console.warn('[OTP] Verification failed: Incorrect OTP');

    if (updatedAttempts >= MAX_OTP_ATTEMPTS) {
      await clearOtpState(user.id);
    } else {
      await prisma.user.update({
        where: { id: user.id },
        data: { otpAttempts: updatedAttempts },
      });
    }

    throw new AppError(INVALID_OTP_MESSAGE, 400, 'INVALID_OTP');
  }

  return user;
};

// ─── Helper: send tokens to client ────────────────────────────────────────────
const sendTokenResponse = async (user, statusCode, res) => {
  const accessToken  = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  const refreshTokenHash = hashRefreshToken(refreshToken);

  // Store only the refresh-token hash. The raw token remains in the httpOnly cookie.
  await prisma.user.update({
    where: { id: user.id },
    data: { refreshToken: refreshTokenHash },
  });

  // Set refresh token as httpOnly cookie
  res.cookie('refreshToken', refreshToken, refreshCookieOptions);

  console.log('[AUTH] Authentication tokens issued');

  res.status(statusCode).json({
    success: true,
    data: {
      user:        toPublicJSON(user),
      accessToken,
    },
  });
};

// ─── POST /api/v1/auth/register ───────────────────────────────────────────────
exports.register = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;

  if (!email || !password || !name) {
    throw new AppError('Please provide name, email, and password.', 400, 'MISSING_FIELDS');
  }

  const normalizedEmail = email.toLowerCase().trim();

  // Check if email already in use
  let existing;
  try {
    existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  } catch (dbErr) {
    console.error('[REGISTER] Database failure during email lookup');
    if (dbErr?.name?.startsWith('PrismaClient')) throw dbErr;
    throw new AppError('Database failure. Please try again.', 500, 'DATABASE_FAILURE');
  }

  if (existing) {
    console.warn('[REGISTER] Registration failed: email already in use');
    throw new AppError('An account with this email already exists.', 409, 'DUPLICATE_EMAIL');
  }

  let user;
  try {
    const hashedPassword = await hashPassword(password);
    user = await prisma.user.create({
      data: {
        name,
        email: normalizedEmail,
        password: hashedPassword,
      },
    });
  } catch (dbErr) {
    console.error('[REGISTER] Database failure during user creation');
    if (dbErr?.name?.startsWith('PrismaClient')) throw dbErr;
    throw new AppError('Database failure saving user. Please try again.', 500, 'DATABASE_FAILURE');
  }

  console.log(`[REGISTER] User created`);

  await sendTokenResponse(user, 201, res);
});

// ─── POST /api/v1/auth/login ──────────────────────────────────────────────────
exports.login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    throw new AppError('Please provide email and password.', 400, 'MISSING_CREDENTIALS');
  }

  const normalizedEmail = email.toLowerCase().trim();

  console.log(`[LOGIN] User lookup started`);

  let user;
  try {
    user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  } catch (dbErr) {
    console.error('[LOGIN] Database failure during user search');
    if (dbErr?.name?.startsWith('PrismaClient')) throw dbErr;
    throw new AppError('Database failure. Please try again.', 500, 'DATABASE_FAILURE');
  }

  console.log('[LOGIN] User lookup completed');

  if (!user) {
    // Perform dummy bcrypt comparison to reduce timing difference for missing accounts.
    try {
      await comparePassword(password, await getDummyPasswordHash());
    } catch {
      // Never disclose lookup outcome via crypto errors on the dummy path.
    }
    console.warn('[LOGIN] Authentication failed');
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401, 'INVALID_CREDENTIALS');
  }

  let isMatch = false;
  try {
    isMatch = await comparePassword(password, user.password);
  } catch (err) {
    console.error('[LOGIN] Error comparing credentials');
    throw new AppError('Unable to verify credentials. Please try again.', 500, 'CRYPTO_ERROR');
  }

  if (!isMatch) {
    console.warn('[LOGIN] Authentication failed');
    throw new AppError(INVALID_CREDENTIALS_MESSAGE, 401, 'INVALID_CREDENTIALS');
  }

  const accessToken  = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  const refreshTokenHash = hashRefreshToken(refreshToken);

  // Save refresh token hash in DB for rotation validation
  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: refreshTokenHash },
    });
  } catch (saveErr) {
    console.error('[LOGIN] Failed to save refresh token');
    if (saveErr?.name?.startsWith('PrismaClient')) throw saveErr;
    throw new AppError('Unable to complete login. Please try again.', 500, 'JWT_FAILURE');
  }

  // Set refresh token as httpOnly cookie
  res.cookie('refreshToken', refreshToken, refreshCookieOptions);

  console.log(`[LOGIN] Login successful`);

  res.status(200).json({
    success: true,
    data: {
      user:        toPublicJSON(user),
      accessToken,
    },
  });
});

// ─── POST /api/v1/auth/logout ─────────────────────────────────────────────────
exports.logout = asyncHandler(async (req, res) => {
  // Clear refresh token from DB
  await prisma.user.update({
    where: { id: req.user.id },
    data: { refreshToken: null },
  });

  // Clear the cookie
  res.clearCookie('refreshToken', clearCookieOptions);

  res.status(200).json({ success: true, data: { message: 'Logged out successfully.' } });
});

// ─── POST /api/v1/auth/refresh ────────────────────────────────────────────────
exports.refresh = asyncHandler(async (req, res) => {
  const token = req.cookies.refreshToken;

  if (!token) {
    console.warn('[AUTH] Refresh failed: No refresh token cookie found.');
    throw new AppError('No refresh token provided. Please log in again.', 401, 'NO_REFRESH_TOKEN');
  }

  // Verify the refresh token before trusting its claims.
  let decoded;
  try {
    decoded = verifyRefreshToken(token);
  } catch (err) {
    console.error('[AUTH] Refresh failed: Invalid or expired refresh token');
    res.clearCookie('refreshToken', clearCookieOptions);
    throw new AppError('Invalid or expired refresh token. Please log in again.', 401, 'INVALID_REFRESH_TOKEN');
  }

  if (!decoded || typeof decoded.id !== 'string') {
    res.clearCookie('refreshToken', clearCookieOptions);
    throw new AppError('Invalid or expired refresh token. Please log in again.', 401, 'INVALID_REFRESH_TOKEN');
  }

  // Validate the verified token against the stored hash (or migrate a legacy
  // plaintext value after a successful, fully verified refresh).
  const user = await prisma.user.findUnique({ where: { id: decoded.id } });
  const tokenMatch = user ? compareRefreshToken(token, user.refreshToken) : { matches: false };
  if (!user || !tokenMatch.matches) {
    console.error('[AUTH] Refresh failed: Token mismatch or user not found');
    res.clearCookie('refreshToken', clearCookieOptions);
    throw new AppError('Refresh token mismatch. Please log in again.', 401, 'REFRESH_TOKEN_REUSE');
  }

  // Rotate atomically so only one concurrent request can consume the stored token.
  const newRefreshToken = signRefreshToken(user);
  const newRefreshTokenHash = hashRefreshToken(newRefreshToken);
  const rotation = await prisma.user.updateMany({
    where: { id: user.id, refreshToken: user.refreshToken },
    data: { refreshToken: newRefreshTokenHash },
  });

  if (rotation.count !== 1) {
    res.clearCookie('refreshToken', clearCookieOptions);
    throw new AppError('Refresh token mismatch. Please log in again.', 401, 'REFRESH_TOKEN_REUSE');
  }

  const newAccessToken = signAccessToken(user);
  res.cookie('refreshToken', newRefreshToken, refreshCookieOptions);
  console.log('[AUTH] Refresh successful');

  res.status(200).json({
    success: true,
    data: { accessToken: newAccessToken },
  });
});

// ─── GET /api/v1/auth/me ──────────────────────────────────────────────────────
exports.getMe = asyncHandler(async (req, res) => {
  const publicUser = toPublicJSON(req.user);
  res.status(200).json({
    success: true,
    data: {
      ...publicUser,
      profile: {
        location: publicUser.location || '',
        avatarUrl: publicUser.avatarUrl || '',
        twoFactorEnabled: publicUser.twoFactorEnabled || false,
        createdAt: publicUser.createdAt,
      },
    },
  });
});

// ─── POST /api/v1/auth/forgot-password ────────────────────────────────────────
exports.forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email) {
    throw new AppError('Please provide an email address.', 400, 'MISSING_EMAIL');
  }

  const normalizedEmail = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  if (!user) {
    // Perform dummy OTP hashing to reduce timing difference for missing accounts.
    await hashOTP(generateOTP());
    console.log('[OTP] Password reset request processed');
    return res.status(200).json({
      success: true,
      data: {
        message: GENERIC_OTP_SENT_MESSAGE,
      },
    });
  }

  const otp = generateOTP();
  const hashedOtp = await hashOTP(otp);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      otpHash: hashedOtp,
      otpExpiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
      otpAttempts: 0,
    },
  });

  console.log('[OTP] Generated');

  // Send email
  await sendOTP(normalizedEmail, otp);
  console.log('[OTP] Sent');

  res.status(200).json({
    success: true,
    data: {
      message: GENERIC_OTP_SENT_MESSAGE,
    },
  });
});

// ─── POST /api/v1/auth/verify-otp ─────────────────────────────────────────────
exports.verifyOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  if (!email || !otp) {
    throw new AppError('Please provide email and verification code.', 400, 'MISSING_FIELDS');
  }

  const normalizedEmail = email.toLowerCase().trim();
  await verifyUserOtpOrThrow(normalizedEmail, otp);

  console.log('[OTP] Verification Success');
  res.status(200).json({
    success: true,
    data: {
      message: 'OTP verified successfully.',
    },
  });
});

// ─── POST /api/v1/auth/resend-otp ─────────────────────────────────────────────
exports.resendOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email) {
    throw new AppError('Please provide an email address.', 400, 'MISSING_EMAIL');
  }

  const normalizedEmail = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

  if (!user) {
    await hashOTP(generateOTP());
    console.log('[OTP] OTP resend request processed');
    return res.status(200).json({
      success: true,
      data: {
        message: GENERIC_OTP_SENT_MESSAGE,
      },
    });
  }

  const otp = generateOTP();
  const hashedOtp = await hashOTP(otp);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      otpHash: hashedOtp,
      otpExpiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
      otpAttempts: 0,
    },
  });

  console.log('[OTP] Generated');

  // Send email
  await sendOTP(normalizedEmail, otp);
  console.log('[OTP] Sent');

  res.status(200).json({
    success: true,
    data: {
      message: GENERIC_OTP_SENT_MESSAGE,
    },
  });
});

// ─── POST /api/v1/auth/reset-password ─────────────────────────────────────────
exports.resetPassword = asyncHandler(async (req, res) => {
  const { email, otp, newPassword } = req.body;
  if (!email || !otp || !newPassword) {
    throw new AppError('Please provide all required fields.', 400, 'MISSING_FIELDS');
  }

  const normalizedEmail = email.toLowerCase().trim();
  const user = await verifyUserOtpOrThrow(normalizedEmail, otp);

  // Password Validation
  assertStrongPassword(newPassword);

  // Update password and clear OTP states & refresh token
  const hashedPassword = await hashPassword(newPassword);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      password: hashedPassword,
      otpHash: null,
      otpExpiresAt: null,
      otpAttempts: 0,
      refreshToken: null,
    },
  });

  console.log('[PASSWORD] Updated Successfully');

  res.status(200).json({
    success: true,
    data: {
      message: 'Password updated successfully. Please login with your new password.',
    },
  });
});
