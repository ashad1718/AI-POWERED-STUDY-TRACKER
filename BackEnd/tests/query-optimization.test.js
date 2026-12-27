'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const loadWithStubs = (relativePath, stubs) => {
  const filename = path.resolve(__dirname, relativePath);
  const localRequire = createRequire(filename);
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
  };
  handler(req, res, (error) => finish({ error }));
});

test('getChapters skips session.groupBy when empty and create/update skip redundant findUnique', async () => {
  let groupByCalls = 0;
  let findUniqueCalls = 0;
  const created = { id: 'chap-1', userId: 'user-a', subjectId: 'sub-1', name: 'Intro', estimatedTime: 2, completed: false };
  const completedCopy = { ...created, actualTime: 2, completed: true, completedMethod: 'auto' };

  const controller = loadWithStubs('../controllers/chapter.controller.js', {
    '../config/prisma': {
      prisma: {
        chapter: {
          findMany: async () => [],
          findFirst: async () => created,
          create: async () => created,
          update: async ({ data }) => ({ ...created, ...data }),
          findUnique: async () => { findUniqueCalls += 1; throw new Error('redundant findUnique'); },
        },
        semester: { findFirst: async () => ({ id: 'sem-1' }) },
        subject: { findFirst: async () => ({ id: 'sub-1', userId: 'user-a' }) },
        session: { groupBy: async () => { groupByCalls += 1; return []; } },
      },
    },
    '../services/chapterCompletion.service': {
      checkAndUpdateChapterAutoCompletion: async () => completedCopy,
    },
  });

  const listRes = await invoke(controller.getChapters, { user: { id: 'user-a' }, query: {} });
  assert.equal(listRes.status, 200);
  assert.deepEqual(listRes.body.data.chapters, []);
  assert.equal(groupByCalls, 0);

  const createRes = await invoke(controller.createChapter, {
    user: { id: 'user-a' },
    body: { subjectId: 'sub-1', name: 'Intro', estimatedTime: 2 },
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.data.chapter.completed, true);

  const updateRes = await invoke(controller.updateChapter, {
    user: { id: 'user-a' },
    params: { id: 'chap-1' },
    body: { name: 'Intro Updated' },
  });
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.body.data.chapter.actualTime, 2);
  assert.equal(findUniqueCalls, 0);
});

test('getSemesterProgress skips empty chapter query when no subjects exist', async () => {
  let chapterCalls = 0;
  const controller = loadWithStubs('../controllers/semester.controller.js', {
    '../config/prisma': {
      prisma: {
        semester: { findFirst: async () => ({ id: 'sem-1', expectedHoursPerWeek: 10, endDate: '2027-05-01' }) },
        subject: { findMany: async () => [] },
        chapter: { findMany: async () => { chapterCalls += 1; return []; } },
      },
    },
  });

  const res = await invoke(controller.getSemesterProgress, { user: { id: 'user-a' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.totalSubjects, 0);
  assert.equal(chapterCalls, 0);
});

test('exam getPredictions uses select projections, skips empty chapters, and computes progress', async () => {
  const selects = {};
  let chapterCalls = 0;
  const controller = loadWithStubs('../controllers/exam.controller.js', {
    '../config/prisma': {
      prisma: {
        subject: {
          findMany: async ({ select }) => { selects.subject = select; return []; },
        },
        session: {
          findMany: async ({ select }) => { selects.session = select; return []; },
        },
        exam: {
          findMany: async ({ select }) => { selects.exam = select; return []; },
        },
        chapter: {
          findMany: async () => { chapterCalls += 1; return []; },
        },
      },
    },
    '../services/gemini.service': { generateExamInsightsWithGemini: async () => [] },
  });

  const res = await invoke(controller.getPredictions, { user: { id: 'user-a', name: 'Alice' } });
  assert.equal(res.status, 200);
  assert.equal(chapterCalls, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(selects.subject)), { id: true, name: true, order: true });
  assert.deepEqual(JSON.parse(JSON.stringify(selects.session)), { subjectId: true, duration: true, date: true });
  assert.deepEqual(JSON.parse(JSON.stringify(selects.exam)), { id: true, subjectId: true, date: true });
});

test('planner short-circuits session, chapter, and exam queries when user has no active subjects', async () => {
  let extraQueries = 0;
  const controller = loadWithStubs('../controllers/planner.controller.js', {
    '../config/prisma': {
      prisma: {
        subject: { findMany: async () => [] },
        session: { findMany: async () => { extraQueries += 1; return []; } },
        chapter: { findMany: async () => { extraQueries += 1; return []; } },
        exam: { findMany: async () => { extraQueries += 1; return []; } },
      },
    },
    '../services/gemini.service': {
      generateDailyPlanWithGemini: async () => { throw new Error('must not call Gemini'); },
      generateWeeklyPlanWithGemini: async () => { throw new Error('must not call Gemini'); },
    },
  });

  const daily = await invoke(controller.getDailyPlan, { user: { id: 'u1', name: 'Alice' }, query: {} });
  const weekly = await invoke(controller.getWeeklyPlan, { user: { id: 'u1', name: 'Alice' }, query: {} });
  assert.equal(daily.status, 200);
  assert.equal(weekly.status, 200);
  assert.equal(daily.body.data.isEmpty, true);
  assert.equal(weekly.body.data.isEmpty, true);
  assert.equal(extraQueries, 0);
});

test('gemini controller uses targeted select projections and skips empty chapter query', async () => {
  const selects = {};
  let chapterCalls = 0;
  const controller = loadWithStubs('../controllers/gemini.controller.js', {
    '../config/prisma': {
      prisma: {
        session: { findMany: async ({ select }) => { selects.session = select; return []; } },
        subject: { findMany: async ({ select }) => { selects.subject = select; return []; } },
        achievement: { findMany: async ({ select }) => { selects.achievement = select; return []; } },
        chapter: { findMany: async () => { chapterCalls += 1; return []; } },
      },
    },
    '../services/gemini.service': {
      analyseWithGemini: async () => ({ isEmpty: true }),
      chatWithGemini: async () => ({ response: 'hi', timestamp: 'now' }),
    },
    '../services/streak.service': { calculateStreakStats: () => ({ currentStreak: 0, longestStreak: 0, totalActiveDays: 0 }) },
  });

  const res = await invoke(controller.chatStudy, { user: { id: 'u1', name: 'Alice' }, body: { message: 'Hi' } });
  assert.equal(res.status, 200);
  assert.equal(chapterCalls, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(selects.session)), { id: true, subject: true, duration: true, date: true });
  assert.deepEqual(JSON.parse(JSON.stringify(selects.subject)), { id: true, name: true, order: true });
  assert.deepEqual(JSON.parse(JSON.stringify(selects.achievement)), { id: true, slug: true, createdAt: true });
});

test('stats getOverview and ai getRecommendation use targeted select projections and preserve math', async () => {
  let statsSelect;
  let aiSelect;
  const sessions = [
    { date: '2026-12-26', duration: 60, subject: 'Math' },
    { date: '2026-12-26', duration: 30, subject: 'Physics' },
  ];

  const statsController = loadWithStubs('../controllers/stats.controller.js', {
    '../config/prisma': {
      prisma: {
        session: {
          findMany: async ({ select }) => { statsSelect = select; return sessions; },
        },
      },
    },
    '../services/streak.service': {
      calculateStreakStats: () => ({ currentStreak: 1, longestStreak: 1, totalActiveDays: 1 }),
      calculateConsistencyScore: () => 3,
    },
  });

  const statsRes = await invoke(statsController.getOverview, { user: { id: 'u1' } });
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.body.data.totalMinutes, 90);
  assert.equal(statsRes.body.data.totalSessions, 2);
  assert.equal(statsRes.body.data.averageSessionLength, 45);
  assert.equal(statsRes.body.data.subjectCount, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(statsSelect)), { date: true, duration: true, subject: true });

  const aiController = loadWithStubs('../controllers/ai.controller.js', {
    '../config/prisma': {
      prisma: {
        session: {
          findMany: async ({ select }) => { aiSelect = select; return sessions; },
        },
      },
    },
    '../services/streak.service': { calculateStreak: () => 1 },
    '../services/ai.service': { generateRecommendation: () => ({ message: 'ok', subject: 'Math', type: 'timing' }) },
  });

  const aiRes = await invoke(aiController.getRecommendation, { user: { id: 'u1' } });
  assert.equal(aiRes.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(aiSelect)), { date: true, duration: true, subject: true });
});

test('achievement service derives first-chapter-completed without an extra chapter.count query', async () => {
  let countCalls = 0;
  const unlocked = [];
  const service = loadWithStubs('../services/achievement.service.js', {
    '../config/achievements': {
      ACHIEVEMENT_DEFINITIONS: [
        { slug: 'first-chapter-completed' },
        { slug: 'first-subject-completed' },
        { slug: 'completed-semester' },
      ],
    },
    '../config/prisma': {
      prisma: {
        achievement: {
          findMany: async () => [],
          upsert: async ({ create }) => { unlocked.push(create.slug); return create; },
        },
        chapter: {
          count: async () => { countCalls += 1; return 1; },
          findMany: async () => [{ subjectId: 'sub-1', completed: true }],
        },
        subject: {
          findMany: async () => [{ id: 'sub-1', active: true, isArchived: false }],
        },
        session: {
          findMany: async () => [],
        },
        user: {
          findUnique: async () => ({ hasUsedPlanner: false }),
        },
      },
    },
  });

  await service.checkAndUnlockAchievements('user-a');
  assert.equal(countCalls, 0);
  assert.deepEqual(unlocked.sort(), [
    'completed-semester',
    'first-chapter-completed',
    'first-subject-completed',
  ]);
});
