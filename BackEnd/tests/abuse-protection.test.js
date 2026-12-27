'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const rateLimit = require('express-rate-limit');
const aiConfig = require('../config/ai');
const { getTrustProxySetting } = require('../config/runtime');

const loadWithStubs = (relativePath, stubs, globals = {}) => {
  const filename = path.resolve(__dirname, relativePath);
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const requireStub = (name) => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name);
  const load = vm.runInNewContext(
    `(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`,
    { console, process, setTimeout, clearTimeout, ...globals },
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
  };
  handler(req, res, (error) => finish({ error }));
});

const makePlannerController = () => {
  let aiCalls = 0;
  const prisma = {
    session: { findMany: async () => [] },
    subject: { findMany: async () => [{ id: 'sub-1', name: 'Math' }] },
    chapter: { findMany: async () => [] },
    exam: { findMany: async () => [] },
    user: { update: async () => ({}) },
  };
  const controller = loadWithStubs('../controllers/planner.controller.js', {
    '../config/prisma': { prisma },
    '../services/gemini.service': {
      generateDailyPlanWithGemini: async () => { aiCalls += 1; return { plan: [] }; },
      generateWeeklyPlanWithGemini: async () => { aiCalls += 1; return { plan: [] }; },
    },
  });
  return { controller, getAiCalls: () => aiCalls };
};

test('planner allows initial daily and weekly fetch per user but rejects spoofed ?initial=true repeats', async () => {
  const { controller, getAiCalls } = makePlannerController();
  const userA = { id: 'user-a', name: 'Alice' };
  const userB = { id: 'user-b', name: 'Bob' };

  const initialDaily = await invoke(controller.getDailyPlan, { user: userA, query: { initial: true } });
  const initialWeekly = await invoke(controller.getWeeklyPlan, { user: userA, query: { initial: true } });
  assert.equal(initialDaily.status, 200);
  assert.equal(initialWeekly.status, 200);
  assert.equal(getAiCalls(), 2);

  // Repeated request with spoofed ?initial=true must still be rate-limited.
  const spoofedDaily = await invoke(controller.getDailyPlan, { user: userA, query: { initial: true } });
  assert.equal(spoofedDaily.error?.statusCode, 429);
  assert.equal(spoofedDaily.error?.code, 'RATE_LIMITED');

  const spoofedWeekly = await invoke(controller.getWeeklyPlan, { user: userA, query: { initial: true } });
  assert.equal(spoofedWeekly.error?.statusCode, 429);
  assert.equal(spoofedWeekly.error?.code, 'RATE_LIMITED');

  // Different user has an independent cooldown bucket.
  const otherUserDaily = await invoke(controller.getDailyPlan, { user: userB, query: { initial: true } });
  assert.equal(otherUserDaily.status, 200);
  assert.equal(getAiCalls(), 3);
});

test('planner enforces sliding-window cap across repeated requests even after cooldown advances', async () => {
  let fakeNow = 1_000_000;
  const FakeDate = class extends Date {};
  FakeDate.now = () => fakeNow;

  const prisma = {
    session: { findMany: async () => [] },
    subject: { findMany: async () => [{ id: 'sub-1', name: 'Math' }] },
    chapter: { findMany: async () => [] },
    exam: { findMany: async () => [] },
    user: { update: async () => ({}) },
  };
  const controller = loadWithStubs('../controllers/planner.controller.js', {
    '../config/prisma': { prisma },
    '../services/gemini.service': {
      generateDailyPlanWithGemini: async () => ({ plan: [] }),
      generateWeeklyPlanWithGemini: async () => ({ plan: [] }),
    },
  }, { Date: FakeDate });

  const user = { id: 'user-window', name: 'Window User' };
  assert.equal((await invoke(controller.getDailyPlan, { user, query: {} })).status, 200);
  assert.equal((await invoke(controller.getWeeklyPlan, { user, query: {} })).status, 200);
  fakeNow += 16_000;
  assert.equal((await invoke(controller.getDailyPlan, { user, query: {} })).status, 200);
  assert.equal((await invoke(controller.getWeeklyPlan, { user, query: {} })).status, 200);
  fakeNow += 16_000;

  // 5th combined planner request within 60s must be rejected.
  const fifth = await invoke(controller.getDailyPlan, { user, query: { initial: true } });
  assert.equal(fifth.error?.statusCode, 429);
  assert.equal(fifth.error?.code, 'RATE_LIMITED');
});

test('AI chat enforces per-user cooldown, sliding window, and message size validation', async () => {
  let fakeNow = 2_000_000;
  const FakeDate = class extends Date {};
  FakeDate.now = () => fakeNow;
  let chatCalls = 0;

  const prisma = {
    session: { findMany: async () => [] },
    subject: { findMany: async () => [] },
    chapter: { findMany: async () => [] },
    achievement: { findMany: async () => [] },
  };
  const controller = loadWithStubs('../controllers/gemini.controller.js', {
    '../config/prisma': { prisma },
    '../services/gemini.service': {
      analyseWithGemini: async () => ({ isEmpty: true }),
      chatWithGemini: async () => { chatCalls += 1; return { response: 'ok', timestamp: 'now' }; },
    },
    '../services/streak.service': { calculateStreakStats: () => ({}) },
  }, { Date: FakeDate });

  const userA = { id: 'chat-user-a', name: 'Alice' };
  const userB = { id: 'chat-user-b', name: 'Bob' };

  const oversized = await invoke(controller.chatStudy, { user: userA, body: { message: 'x'.repeat(4001) } });
  assert.equal(oversized.error?.statusCode, 400);
  assert.equal(oversized.error?.code, 'VALIDATION_ERROR');
  assert.equal(chatCalls, 0);

  const first = await invoke(controller.chatStudy, { user: userA, body: { message: 'Hello' } });
  assert.equal(first.status, 200);

  const immediateRepeat = await invoke(controller.chatStudy, { user: userA, body: { message: 'Again' } });
  assert.equal(immediateRepeat.error?.statusCode, 429);
  assert.equal(immediateRepeat.error?.code, 'RATE_LIMITED');

  // Independent bucket for another user.
  const otherUser = await invoke(controller.chatStudy, { user: userB, body: { message: 'Hi' } });
  assert.equal(otherUser.status, 200);

  // Exhaust 5/min window for userA spaced past the 5s cooldown.
  for (let i = 0; i < 4; i++) {
    fakeNow += 6_000;
    const res = await invoke(controller.chatStudy, { user: userA, body: { message: `Msg ${i}` } });
    assert.equal(res.status, 200);
  }
  fakeNow += 6_000;
  const sixthInMinute = await invoke(controller.chatStudy, { user: userA, body: { message: 'Too many' } });
  assert.equal(sixthInMinute.error?.statusCode, 429);
  assert.equal(sixthInMinute.error?.code, 'RATE_LIMITED');
});

test('trust proxy setting is narrow on Vercel and refuses permissive true', () => {
  const saved = {
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    TRUST_PROXY: process.env.TRUST_PROXY,
  };
  try {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.TRUST_PROXY;
    assert.equal(getTrustProxySetting(), false);

    process.env.TRUST_PROXY = 'true';
    assert.equal(getTrustProxySetting(), false);

    process.env.TRUST_PROXY = '2';
    assert.equal(getTrustProxySetting(), 2);

    process.env.VERCEL = '1';
    assert.equal(getTrustProxySetting(), 1);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('express-rate-limit ignores spoofed leftmost X-Forwarded-For with trust proxy = 1 and false', async () => {
  const runProbe = async (trustProxy, forwardedHeaders) => {
    const app = express();
    app.set('trust proxy', trustProxy);
    const limiter = rateLimit({
      windowMs: 60_000,
      max: 2,
      standardHeaders: true,
      legacyHeaders: false,
    });
    app.get('/probe', limiter, (req, res) => {
      res.status(200).json({ ip: req.ip });
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const results = [];
      for (const xff of forwardedHeaders) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/probe`, {
          headers: { 'X-Forwarded-For': xff },
        });
        results.push({ status: response.status, body: await response.text() });
      }
      return results;
    } finally {
      await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  };

  // Vercel mode (trust proxy = 1): attacker rotates leftmost IP, proxy appends real IP 198.51.100.42.
  const vercelResults = await runProbe(1, [
    '203.0.113.1, 198.51.100.42',
    '203.0.113.2, 198.51.100.42',
    '203.0.113.3, 198.51.100.42',
  ]);
  assert.equal(vercelResults[0].status, 200);
  assert.equal(JSON.parse(vercelResults[0].body).ip, '198.51.100.42');
  assert.equal(vercelResults[1].status, 200);
  assert.equal(vercelResults[2].status, 429);

  // Direct mode (trust proxy = false): spoofed X-Forwarded-For is completely ignored.
  const directResults = await runProbe(false, [
    '203.0.113.10',
    '203.0.113.20',
    '203.0.113.30',
  ]);
  assert.equal(directResults[0].status, 200);
  assert.equal(directResults[1].status, 200);
  assert.equal(directResults[2].status, 429);
});

test('Gemini enforces total execution budget and caps model/retry attempts', async () => {
  const attempts = [];
  const client = {
    models: {
      async *list() {
        yield { name: 'models/gemini-3.5-flash-lite', supportedActions: ['generateContent'] };
        yield { name: 'models/gemini-3.6-flash', supportedActions: ['generateContent'] };
        yield { name: 'models/gemini-3.8-flash', supportedActions: ['generateContent'] };
      },
      async generateContent({ model }) {
        attempts.push(model);
        await new Promise((resolve) => setTimeout(resolve, 60));
        const err = new Error('503 UNAVAILABLE');
        err.status = 503;
        throw err;
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      getModelsToTry: () => ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'],
    },
  });

  const startedAt = Date.now();
  await assert.rejects(
    service.generateGeminiText({
      contents: 'budget test',
      _budget: {
        maxModelAttempts: 2,
        maxRetriesPerModel: 1,
        perRequestTimeoutMs: 120,
        totalExecutionBudgetMs: 150,
        backoffScheduleMs: [80],
      },
    }),
    /AI Planner is temporarily unavailable/
  );
  const elapsed = Date.now() - startedAt;

  // Must terminate promptly within the total budget without cycling all 3 models & retries.
  assert.ok(elapsed < 400, `Expected bounded execution (<400ms), got ${elapsed}ms`);
  assert.ok(attempts.length <= 2, `Expected at most 2 attempts within budget, got ${attempts.length}`);
});
