'use strict';

const express    = require('express');
const router     = express.Router();
const controller = require('../controllers/auth.controller');
const { protect }= require('../middleware/auth.middleware');
const {
  loginLimiter,
  registerLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
  logAuthRateLimit,
} = require('../middleware/rateLimiter.middleware');
const { validateRequest } = require('../middleware/validation.middleware');
const {
  registerValidators,
  loginValidators,
  forgotPasswordValidators,
  verifyOtpValidators,
  resendOtpValidators,
  resetPasswordValidators,
} = require('../middleware/auth.validation');

router.post('/register', registerLimiter, logAuthRateLimit, registerValidators, validateRequest, controller.register);
router.post('/login',    loginLimiter,    logAuthRateLimit, loginValidators,    validateRequest, controller.login);
router.post('/logout',   protect, controller.logout);
router.post('/refresh',  controller.refresh);
router.get('/me',        protect, controller.getMe);

router.post('/forgot-password', otpRequestLimiter, logAuthRateLimit, forgotPasswordValidators, validateRequest, controller.forgotPassword);
router.post('/verify-otp',      otpVerifyLimiter,  logAuthRateLimit, verifyOtpValidators,      validateRequest, controller.verifyOtp);
router.post('/resend-otp',      otpRequestLimiter, logAuthRateLimit, resendOtpValidators,      validateRequest, controller.resendOtp);
router.post('/reset-password',  otpVerifyLimiter,  logAuthRateLimit, resetPasswordValidators,  validateRequest, controller.resetPassword);

module.exports = router;
