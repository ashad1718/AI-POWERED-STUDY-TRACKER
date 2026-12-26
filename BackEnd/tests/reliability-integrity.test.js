'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');
const { createShutdownHandler } = require('../utils/shutdown');

const loadWithStubs = (relativePath, stubs, globals = {}) => {
  const filename = path.resolve(__dirname, relativePath);
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const requireStub = (name) => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name);
  const load = vm.runInNewContext(
    `(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`,
    { console, process, globalThis: {}, setTimeout, clearTimeout, ...globals },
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
    send(body) { finish({ status: this.statusCode, body }); },
  };
  handler(req, res, (error) => finish({ error }));
});

test('prisma config fails fast when DATABASE_URL is missing', () => {
  assert.throws(
    () => loadWithStubs('../config/prisma.js', {
      '@prisma/client': { PrismaClient: class {} },
      '@prisma/adapter-pg': { PrismaPg: class {} },
      pg: { Pool: class extends EventEmitter {} },
      './runtime': { isVercelRuntime: () => false },
    }, { process: { env: {} } }),
    /DATABASE_URL is required/
  );
});

test('prisma config creates a conservative singleton pool, handles idle errors safely, and closes cleanly', async () => {
  const createdPools = [];
  const loggedErrors = [];
  const sharedGlobal = {};

  class FakePool extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.ended = false;
      this.endCalls = 0;
      createdPools.push(this);
    }
    async end() {
      this.endCalls += 1;
      this.ended = true;
    }
  }

  const stubs = {
    '@prisma/client': { PrismaClient: class { constructor(opts) { this.opts = opts; } } },
    '@prisma/adapter-pg': { PrismaPg: class { constructor(pool) { this.pool = pool; } } },
    pg: { Pool: FakePool },
    './runtime': { isVercelRuntime: () => true },
  };
  const globals = {
    globalThis: sharedGlobal,
    process: { env: { DATABASE_URL: 'postgresql://placeholder:placeholder@localhost:5432/placeholder' } },
    console: { log() {}, warn() {}, error(msg) { loggedErrors.push(msg); } },
  };

  const first = loadWithStubs('../config/prisma.js', stubs, globals);
  const second = loadWithStubs('../config/prisma.js', stubs, globals);

  assert.equal(createdPools.length, 1);
  assert.equal(first.pool, second.pool);
  assert.equal(first.prisma, second.prisma);
  assert.equal(createdPools[0].options.max, 2);
  assert.equal(createdPools[0].options.idleTimeoutMillis, 30_000);
  assert.equal(createdPools[0].options.connectionTimeoutMillis, 5_000);

  const poolErr = new Error('secret-host.example connection terminated');
  poolErr.code = 'ECONNRESET';
  createdPools[0].emit('error', poolErr);
  assert.equal(loggedErrors.length, 1);
  assert.match(loggedErrors[0], /Error \(ECONNRESET\)/);
  assert.equal(loggedErrors[0].includes('secret-host'), false);

  await first.closePool();
  await first.closePool();
  assert.equal(createdPools[0].endCalls, 1);
  assert.equal(sharedGlobal.__studyaiDb, undefined);
});

test('shutdown closes HTTP, disconnects Prisma, and closes the PostgreSQL pool', async () => {
  const events = [];
  const shutdown = createShutdownHandler({
    getServer: () => ({
      listening: true,
      close(cb) { events.push('server'); cb(); },
    }),
    prisma: { async $disconnect() { events.push('prisma'); } },
    closePool: async () => { events.push('pool'); },
    logger: { log() {}, error() {} },
    exit() {},
  });

  await shutdown('SIGTERM', 0);
  assert.deepEqual(events, ['server', 'prisma', 'pool']);
});

test('serverless entry uses isProductionRuntime() and avoids loading .env on Vercel', async () => {
  let dotenvCalled = false;
  const loggedErrors = [];
  const handler = loadWithStubs('../../api/index.js', {
    dotenv: { config() { dotenvCalled = true; } },
    '../BackEnd/config/runtime': { isProductionRuntime: () => true },
    '../BackEnd/app': () => {},
    '../BackEnd/config/prisma': {
      prisma: {
        async $connect() {
          const err = new Error('db-host.secret password auth failed');
          err.code = 'P1000';
          throw err;
        },
      },
    },
    '../BackEnd/services/gemini.service': { initGemini() {} },
  }, {
    process: { env: { NODE_ENV: 'development', VERCEL: '1' } },
    console: { log() {}, error(msg) { loggedErrors.push(msg); } },
  });

  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({}, res);

  assert.equal(dotenvCalled, false);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(JSON.stringify(res.body).includes('db-host.secret'), false);
  assert.match(loggedErrors[0], /Error \(P1000\)/);
  assert.equal(loggedErrors[0].includes('db-host.secret'), false);
});

test('achievement controller enforces ownership and prevents duplicate concurrent claims', async () => {
  const claimWhereCalls = [];
  let claimCount = 1;
  const prisma = {
    achievement: {
      findMany: async () => [{ id: 'ach-1', slug: 'first-session', notified: false, createdAt: '2026-01-01' }],
      updateMany: async ({ where }) => {
        claimWhereCalls.push(JSON.parse(JSON.stringify(where)));
        return { count: claimCount };
      },
    },
  };
  prisma.$transaction = async (cb) => cb(prisma);

  const controller = loadWithStubs('../controllers/achievement.controller.js', {
    '../config/prisma': { prisma },
  });

  const first = await invoke(controller.getAchievements, { user: { id: 'user-a' } });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.newlyUnlocked.length, 1);
  assert.deepEqual(claimWhereCalls[0], {
    id: { in: ['ach-1'] },
    userId: 'user-a',
    notified: false,
  });

  claimCount = 0;
  const concurrent = await invoke(controller.getAchievements, { user: { id: 'user-a' } });
  assert.equal(concurrent.status, 200);
  assert.equal(concurrent.body.data.newlyUnlocked.length, 0);
});

test('achievement service derives threshold from ACHIEVEMENT_DEFINITIONS length', async () => {
  let queriedSessions = false;
  const definitions = Array.from({ length: 12 }, (_, i) => ({ slug: `ach-${i}` }));
  const service = loadWithStubs('../services/achievement.service.js', {
    '../config/achievements': { ACHIEVEMENT_DEFINITIONS: definitions },
    '../config/prisma': {
      prisma: {
        achievement: {
          findMany: async () => definitions.slice(0, 10).map((d) => ({ slug: d.slug })),
        },
        session: {
          findMany: async () => { queriedSessions = true; return []; },
        },
        chapter: { count: async () => 0, findMany: async () => [] },
        subject: { findMany: async () => [] },
        user: { findUnique: async () => ({ hasUsedPlanner: false }) },
      },
    },
  });

  await service.checkAndUnlockAchievements('user-a');
  assert.equal(queriedSessions, true, '10 earned must NOT short-circuit when 12 definitions exist');
});

test('soft-deleted subjects and chapters cannot be modified or deleted through normal operations', async () => {
  const chapterController = loadWithStubs('../controllers/chapter.controller.js', {
    '../config/prisma': {
      prisma: {
        chapter: {
          findFirst: async () => null,
          update: async () => { throw new Error('must not update deleted chapter'); },
        },
      },
    },
    '../services/chapterCompletion.service': { checkAndUpdateChapterAutoCompletion: async () => {} },
  });

  const updChapter = await invoke(chapterController.updateChapter, {
    user: { id: 'user-a' }, params: { id: 'chap-del' }, body: { name: 'Resurrect' },
  });
  const delChapter = await invoke(chapterController.deleteChapter, {
    user: { id: 'user-a' }, params: { id: 'chap-del' },
  });
  assert.equal(updChapter.error?.statusCode, 404);
  assert.equal(delChapter.error?.statusCode, 404);

  const subjectController = loadWithStubs('../controllers/subject.controller.js', {
    '../config/prisma': {
      prisma: {
        subject: {
          findFirst: async () => null,
          update: async () => { throw new Error('must not update deleted subject'); },
        },
        $transaction: async () => { throw new Error('must not start tx for deleted subject'); },
      },
    },
  });

  const updSubject = await invoke(subjectController.updateSubject, {
    user: { id: 'user-a' }, params: { id: 'sub-del' }, body: { active: true },
  });
  const delSubject = await invoke(subjectController.deleteSubject, {
    user: { id: 'user-a' }, params: { id: 'sub-del' },
  });
  assert.equal(updSubject.error?.statusCode, 404);
  assert.equal(delSubject.error?.statusCode, 404);

  const completionWhere = [];
  const completion = loadWithStubs('../services/chapterCompletion.service.js', {
    '../config/prisma': {
      prisma: {
        chapter: {
          findFirst: async ({ where }) => { completionWhere.push(JSON.parse(JSON.stringify(where))); return null; },
          update: async () => { throw new Error('must not update deleted chapter'); },
        },
      },
    },
    './achievement.service': { checkAndUnlockAchievements: async () => {} },
  });
  const res = await completion.checkAndUpdateChapterAutoCompletion('user-a', 'sub-a', 'chap-del');
  assert.equal(res, null);
  assert.equal(completionWhere[0].isDeleted, false);
});

test('createSession resolves parent subject when chapterId is supplied alone, runs in transaction, and awaits achievements', async () => {
  const events = [];
  let txUsed = false;
  let achievementResolved = false;

  const prisma = {
    semester: { findFirst: async () => ({ id: 'sem-1' }) },
    subject: {
      findFirst: async ({ where }) => where.id === 'sub-1' && where.userId === 'user-a' && where.isDeleted === false
        ? { id: 'sub-1', userId: 'user-a', name: 'Physics' }
        : null,
    },
    chapter: {
      findFirst: async ({ where }) => where.id === 'chap-1' && where.userId === 'user-a' && where.isDeleted === false
        ? { id: 'chap-1', userId: 'user-a', subjectId: 'sub-1', name: 'Kinematics' }
        : null,
    },
    session: {
      create: async ({ data }) => {
        events.push({ type: 'session.create', data: JSON.parse(JSON.stringify(data)) });
        return { id: 'sess-1', ...data };
      },
    },
  };
  prisma.$transaction = async (cb) => {
    txUsed = true;
    events.push({ type: 'tx.start' });
    const out = await cb(prisma);
    events.push({ type: 'tx.commit' });
    return out;
  };

  const controller = loadWithStubs('../controllers/session.controller.js', {
    '../config/prisma': { prisma },
    '../services/chapterCompletion.service': {
      checkAndUpdateChapterAutoCompletion: async (userId, subjectId, chapterId, tx) => {
        events.push({ type: 'completion', userId, subjectId, chapterId, hasTx: Boolean(tx) });
      },
    },
    '../services/achievement.service': {
      checkAndUnlockAchievements: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        achievementResolved = true;
        events.push({ type: 'achievement.done' });
      },
    },
  });

  const result = await invoke(controller.createSession, {
    user: { id: 'user-a' },
    body: { chapterId: 'chap-1', duration: 45, date: '2026-12-26' },
  });

  assert.equal(result.status, 201);
  assert.equal(txUsed, true);
  assert.equal(achievementResolved, true, 'achievement write must finish before HTTP response resolves');
  assert.equal(events[1].data.subjectId, 'sub-1');
  assert.equal(events[1].data.subject, 'Physics');
  assert.equal(events[2].hasTx, true);
  assert.equal(events[3].type, 'tx.commit');
  assert.equal(events[4].type, 'achievement.done');

  // If chapter's parent subject is deleted/foreign, reject before transaction starts.
  txUsed = false;
  const orphanPrisma = {
    ...prisma,
    subject: { findFirst: async () => null },
  };
  const orphanController = loadWithStubs('../controllers/session.controller.js', {
    '../config/prisma': { prisma: orphanPrisma },
    '../services/chapterCompletion.service': { checkAndUpdateChapterAutoCompletion: async () => {} },
    '../services/achievement.service': { checkAndUnlockAchievements: async () => {} },
  });
  const orphanRes = await invoke(orphanController.createSession, {
    user: { id: 'user-a' },
    body: { chapterId: 'chap-1', duration: 30, date: '2026-12-26' },
  });
  assert.equal(orphanRes.error?.statusCode, 404);
  assert.equal(txUsed, false);
});

test('setupNewSemester and deleteSubject execute inside prisma.$transaction', async () => {
  let semesterTxCount = 0;
  const semesterPrisma = {
    semester: {
      updateMany: async () => ({ count: 1 }),
      create: async ({ data }) => ({ id: 'sem-new', ...data }),
    },
    subject: {
      updateMany: async () => ({ count: 1 }),
      create: async ({ data }) => ({ id: 'sub-new', completionThresholdSessions: 3, completionThresholdHours: 5, ...data }),
    },
    $transaction: async (cb) => { semesterTxCount += 1; return cb(semesterPrisma); },
  };
  const semesterController = loadWithStubs('../controllers/semester.controller.js', {
    '../config/prisma': { prisma: semesterPrisma },
  });
  const semRes = await invoke(semesterController.setupNewSemester, {
    user: { id: 'user-a' },
    body: {
      name: 'Spring', startDate: '2027-01-01', endDate: '2027-05-01',
      expectedHoursPerWeek: 10, newSubjects: ['Algorithms'],
    },
  });
  assert.equal(semRes.status, 201);
  assert.equal(semesterTxCount, 1);

  let subjectTxCount = 0;
  const chapterDeleteWhere = [];
  const subjectPrisma = {
    subject: {
      findFirst: async () => ({ id: 'sub-1', userId: 'user-a', isDeleted: false }),
      update: async () => ({ id: 'sub-1', isDeleted: true }),
    },
    chapter: {
      updateMany: async ({ where }) => { chapterDeleteWhere.push(JSON.parse(JSON.stringify(where))); return { count: 2 }; },
    },
    $transaction: async (cb) => { subjectTxCount += 1; return cb(subjectPrisma); },
  };
  const subjectController = loadWithStubs('../controllers/subject.controller.js', {
    '../config/prisma': { prisma: subjectPrisma },
  });
  const delRes = await invoke(subjectController.deleteSubject, {
    user: { id: 'user-a' }, params: { id: 'sub-1' },
  });
  assert.equal(delRes.status, 200);
  assert.equal(subjectTxCount, 1);
  assert.deepEqual(chapterDeleteWhere[0], { subjectId: 'sub-1', userId: 'user-a', isDeleted: false });
});
