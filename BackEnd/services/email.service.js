'use strict';

const nodemailer = require('nodemailer');

let transporter = null;
let cachedConfigKey = null;

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/**
 * Resolve SMTP configuration with backward compatibility for both SMTP_* and EMAIL_* env vars.
 * Never logs or leaks secret values in error messages.
 */
const getEmailConfig = () => {
  const user = process.env.SMTP_USER || process.env.EMAIL_USER;
  const pass = process.env.SMTP_PASS || process.env.EMAIL_APP_PASSWORD;
  const from = process.env.SMTP_FROM || process.env.EMAIL_FROM || user;

  if (!user || !pass) {
    throw new Error(
      'Email configuration is incomplete. Set SMTP_USER and SMTP_PASS (or EMAIL_USER and EMAIL_APP_PASSWORD).'
    );
  }

  const configuredHost = process.env.SMTP_HOST?.trim();
  if (configuredHost) {
    const port = parseInt(process.env.SMTP_PORT, 10) || 587;
    const secure = port === 465;
    return {
      user,
      pass,
      from,
      host: configuredHost,
      port,
      secure,
      service: undefined,
    };
  }

  // Fallback to Gmail SMTP defaults for legacy EMAIL_USER / EMAIL_APP_PASSWORD setups.
  return {
    user,
    pass,
    from,
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    service: 'gmail',
  };
};

/**
 * Lazily create and reuse the Nodemailer transporter.
 * Rebuilds the transporter only if effective SMTP settings change.
 * @returns {import('nodemailer').Transporter}
 */
const getEmailTransporter = () => {
  const config = getEmailConfig();
  const configKey = JSON.stringify({
    service: config.service || '',
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.user,
    pass: config.pass,
  });

  if (transporter && cachedConfigKey === configKey) {
    return transporter;
  }

  const transportOptions = {
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  };

  if (config.service) {
    transportOptions.service = config.service;
  }

  transporter = nodemailer.createTransport(transportOptions);
  cachedConfigKey = configKey;
  return transporter;
};

const verifyEmailTransporter = async () => {
  const mailer = getEmailTransporter();
  await mailer.verify();
  console.log('[EMAIL] SMTP connection verified');
};

const buildOtpEmail = (otp, userName = 'User') => {
  const safeNameText = String(userName ?? 'User');
  const safeOtpText = String(otp ?? '');
  const safeNameHtml = escapeHtml(safeNameText);
  const safeOtpHtml = escapeHtml(safeOtpText);

  const text = [
    `Hello ${safeNameText},`,
    '',
    'Your verification code is:',
    '',
    safeOtpText,
    '',
    'This code expires in 10 minutes.',
  ].join('\n');

  const html = `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Verify Your Email</title>
      </head>
      <body style="margin:0;padding:0;background:#0B1020;font-family:Inter,Arial,sans-serif;color:#F8FAFC;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0B1020;padding:32px 16px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#1A2336;border:1px solid #243047;border-radius:16px;overflow:hidden;">
                <tr>
                  <td style="padding:32px 28px 12px;">
                    <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#00D4AA;font-weight:700;">StudyAI Security</p>
                    <h1 style="margin:0;font-size:24px;line-height:1.3;color:#F8FAFC;">Verify Your Email</h1>
                  </td>
                </tr>
                <tr>
                  <td style="padding:8px 28px 0;">
                    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#94A3B8;">Hello ${safeNameHtml},</p>
                    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#94A3B8;">Your verification code is:</p>
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 28px 8px;">
                    <div style="background:#131A2A;border:1px solid #243047;border-radius:12px;padding:20px;text-align:center;">
                      <span style="display:inline-block;font-size:32px;font-weight:800;letter-spacing:0.35em;color:#4F7CFF;">${safeOtpHtml}</span>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:8px 28px 28px;">
                    <p style="margin:0;font-size:14px;line-height:1.6;color:#94A3B8;">This code expires in <strong style="color:#F8FAFC;">10 minutes</strong>.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;

  return { text, html };
};

const buildPasswordResetEmail = (otp, userName = 'User') => {
  const safeNameText = String(userName ?? 'User');
  const safeOtpText = String(otp ?? '');
  const safeNameHtml = escapeHtml(safeNameText);
  const safeOtpHtml = escapeHtml(safeOtpText);

  const text = [
    `Hello ${safeNameText},`,
    '',
    'Your password reset OTP is:',
    '',
    safeOtpText,
    '',
    'This OTP will expire in 10 minutes.',
    '',
    'If you did not request a password reset, ignore this email.',
    '',
    'StudyAI Team',
  ].join('\n');

  const html = `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Password Reset Verification Code</title>
      </head>
      <body style="margin:0;padding:0;background:#0B1020;font-family:Inter,Arial,sans-serif;color:#F8FAFC;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0B1020;padding:32px 16px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#1A2336;border:1px solid #243047;border-radius:16px;overflow:hidden;">
                <tr>
                  <td style="padding:32px 28px 12px;">
                    <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#00D4AA;font-weight:700;">StudyAI Security</p>
                    <h1 style="margin:0;font-size:24px;line-height:1.3;color:#F8FAFC;">Password Reset Verification Code</h1>
                  </td>
                </tr>
                <tr>
                  <td style="padding:8px 28px 0;">
                    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#94A3B8;">Hello ${safeNameHtml},</p>
                    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#94A3B8;">Your verification code is:</p>
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 28px 8px;">
                    <div style="background:#131A2A;border:1px solid #243047;border-radius:12px;padding:20px;text-align:center;">
                      <span style="display:inline-block;font-size:32px;font-weight:800;letter-spacing:0.35em;color:#4F7CFF;">${safeOtpHtml}</span>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:8px 28px 28px;">
                    <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#94A3B8;">This code expires in <strong style="color:#F8FAFC;">10 minutes</strong>.</p>
                    <p style="margin:0;font-size:13px;line-height:1.6;color:#64748B;">If you did not request this reset, please ignore this email.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;

  return { text, html };
};

const sendOtpEmail = async (to, otp, userName = 'User') => {
  const { from } = getEmailConfig();
  const mailer = getEmailTransporter();
  const { text, html } = buildOtpEmail(otp, userName);

  console.log('[EMAIL SERVICE] Sending verification OTP');

  try {
    const info = await mailer.sendMail({
      from: `"StudyAI" <${from}>`,
      to,
      subject: 'Verify Your Email',
      text,
      html,
    });

    console.log('[EMAIL SERVICE] Verification OTP sent successfully');
    if (info?.messageId) {
      console.log(`[EMAIL SERVICE] SMTP success messageId=${info.messageId}`);
    }
    return info;
  } catch (err) {
    console.error('[EMAIL SERVICE ERROR] Failed to send OTP email');
    throw err;
  }
};

/**
 * Send password reset OTP email with both HTML and plain-text templates.
 * @param {string} to
 * @param {string} otp
 * @param {string} [userName='User']
 * @returns {Promise<any>}
 */
const sendPasswordResetEmail = async (to, otp, userName = 'User') => {
  const { from } = getEmailConfig();
  const mailer = getEmailTransporter();
  const { text, html } = buildPasswordResetEmail(otp, userName);

  console.log('[EMAIL SERVICE] Sending password reset OTP');

  try {
    const info = await mailer.sendMail({
      from: `"StudyAI Team" <${from}>`,
      to,
      subject: 'StudyAI Password Reset OTP',
      text,
      html,
    });

    console.log('[EMAIL SERVICE] Password reset OTP sent successfully');
    if (info?.messageId) {
      console.log(`[EMAIL SERVICE] SMTP success messageId=${info.messageId}`);
    }
    return info;
  } catch (err) {
    console.error('[EMAIL SERVICE ERROR] Failed to send password reset email');
    throw err;
  }
};

/**
 * Canonical backward-compatible helper used by auth.controller.js.
 * @param {string} email - Destination email address
 * @param {string} otp - 6-digit numeric OTP code
 * @param {string} [userName='User'] - Recipient display name
 * @returns {Promise<any>}
 */
const sendOTP = async (email, otp, userName = 'User') => {
  return sendPasswordResetEmail(email, otp, userName);
};

module.exports = {
  getEmailConfig,
  getEmailTransporter,
  verifyEmailTransporter,
  buildOtpEmail,
  buildPasswordResetEmail,
  sendOtpEmail,
  sendPasswordResetEmail,
  sendOTP,
};
