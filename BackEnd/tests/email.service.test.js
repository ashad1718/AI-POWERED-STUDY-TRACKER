'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const loadEmailService = (env, nodemailerStub) => {
  const filename = path.resolve(__dirname, '../services/email.service.js');
  const localRequire = createRequire(filename);
  const stubs = { nodemailer: nodemailerStub };
  const module = { exports: {} };
  const requireStub = (name) => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name);
  const load = vm.runInNewContext(
    `(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`,
    { console, process: { env } },
    { filename }
  );
  load(requireStub, module, module.exports);
  return module.exports;
};

const createNodemailerStub = ({ sendError = null } = {}) => {
  const transports = [];
  const sent = [];
  let verifyCount = 0;

  return {
    transports,
    sent,
    get verifyCount() { return verifyCount; },
    createTransport(options) {
      transports.push(options);
      return {
        async verify() { verifyCount += 1; },
        async sendMail(mailOptions) {
          if (sendError) throw sendError;
          sent.push(mailOptions);
          return { messageId: 'fixture-msg-id' };
        },
      };
    },
  };
};

test('email.service supports SMTP_* configuration and sends HTML + text password reset email', async () => {
  const nodemailer = createNodemailerStub();
  const service = loadEmailService({
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_USER: 'smtp-user@example.com',
    SMTP_PASS: 'fixture-pass',
    SMTP_FROM: 'noreply@example.com',
  }, nodemailer);

  const info = await service.sendOTP('recipient@example.com', '123456', '<script>alert(1)</script>');

  assert.equal(info.messageId, 'fixture-msg-id');
  assert.equal(nodemailer.transports.length, 1);
  assert.equal(nodemailer.transports[0].host, 'smtp.example.com');
  assert.equal(nodemailer.transports[0].port, 587);
  assert.equal(nodemailer.transports[0].secure, false);
  assert.equal(nodemailer.transports[0].service, undefined);
  assert.equal(nodemailer.sent[0].from, '"StudyAI Team" <noreply@example.com>');
  assert.equal(nodemailer.sent[0].subject, 'StudyAI Password Reset OTP');
  assert.match(nodemailer.sent[0].text, /123456/);
  assert.match(nodemailer.sent[0].html, /123456/);
  assert.doesNotMatch(nodemailer.sent[0].html, /<script>/);
  assert.match(nodemailer.sent[0].html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(nodemailer.verifyCount, 0);
});

test('email.service preserves EMAIL_* Gmail fallback compatibility and sendOtpEmail template', async () => {
  const nodemailer = createNodemailerStub();
  const service = loadEmailService({
    EMAIL_USER: 'gmail-user@example.com',
    EMAIL_APP_PASSWORD: 'fixture-app-password',
    EMAIL_FROM: 'security@example.com',
  }, nodemailer);

  await service.verifyEmailTransporter();
  const info = await service.sendOtpEmail('recipient@example.com', '654321', 'Alex');

  assert.equal(info.messageId, 'fixture-msg-id');
  assert.equal(nodemailer.verifyCount, 1);
  assert.equal(nodemailer.transports[0].service, 'gmail');
  assert.equal(nodemailer.transports[0].host, 'smtp.gmail.com');
  assert.equal(nodemailer.transports[0].port, 465);
  assert.equal(nodemailer.transports[0].secure, true);
  assert.equal(nodemailer.sent[0].from, '"StudyAI" <security@example.com>');
  assert.equal(nodemailer.sent[0].subject, 'Verify Your Email');
  assert.match(nodemailer.sent[0].text, /Hello Alex,/);
  assert.match(nodemailer.sent[0].html, /654321/);
});

test('email.service throws a clear error when credentials are missing and propagates send errors', async () => {
  const missingService = loadEmailService({}, createNodemailerStub());
  await assert.rejects(
    missingService.sendOTP('recipient@example.com', '123456'),
    /Email configuration is incomplete/
  );

  const failingService = loadEmailService({
    SMTP_USER: 'smtp-user@example.com',
    SMTP_PASS: 'fixture-pass',
  }, createNodemailerStub({ sendError: new Error('SMTP refused') }));

  await assert.rejects(
    failingService.sendOTP('recipient@example.com', '123456'),
    /SMTP refused/
  );
});
