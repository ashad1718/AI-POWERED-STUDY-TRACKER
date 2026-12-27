'use strict';

const { prisma } = require('../config/prisma');
const AppError     = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { generateDailyPlanWithGemini, generateWeeklyPlanWithGemini } = require('../services/gemini.service');

// Rate limiting stores (in-memory, per user, per instance) to prevent spamming Gemini.
// NOTE: On Vercel serverless deployments, these Maps are local to each function
// instance and do NOT provide global cross-instance rate limiting. Use a
// shared store (e.g., Upstash Redis) once approved for strict global enforcement.
//
// Security note: client-supplied query parameters (such as `?initial=true`) are
// NEVER trusted to bypass these server-side limits. Instead, cooldowns are keyed
// per (userId, planType) so initial dashboard load can fetch both `daily` and
// `weekly` once while repeated requests to either endpoint are rate-limited.
const lastPlannerRequestTime = new Map();
const plannerRequestHistory = new Map();
const RATE_LIMIT_MS = 15 * 1000; // 15 seconds cooldown per user per plan type
const PLANNER_WINDOW_MS = 60 * 1000; // 1 minute sliding window per user
const PLANNER_MAX_PER_WINDOW = 4; // max combined daily+weekly generations per minute

const pruneExpiredEntries = (now) => {
  for (const [key, timestamp] of lastPlannerRequestTime.entries()) {
    if (now - timestamp >= RATE_LIMIT_MS) {
      lastPlannerRequestTime.delete(key);
    }
  }
  for (const [userId, timestamps] of plannerRequestHistory.entries()) {
    const recent = timestamps.filter((timestamp) => now - timestamp < PLANNER_WINDOW_MS);
    if (recent.length === 0) {
      plannerRequestHistory.delete(userId);
    } else {
      plannerRequestHistory.set(userId, recent);
    }
  }
};

const checkRateLimit = (userId, planType) => {
  const now = Date.now();
  pruneExpiredEntries(now);

  const key = `${userId}:${planType}`;
  const lastTime = lastPlannerRequestTime.get(key);
  if (lastTime && now - lastTime < RATE_LIMIT_MS) {
    const waitSecs = Math.ceil((RATE_LIMIT_MS - (now - lastTime)) / 1000);
    throw new AppError(
      `Please wait ${waitSecs} seconds before updating your study plan.`,
      429,
      'RATE_LIMITED'
    );
  }

  const recentRequests = plannerRequestHistory.get(userId) || [];
  if (recentRequests.length >= PLANNER_MAX_PER_WINDOW) {
    throw new AppError(
      'Too many study plan requests. Please wait a moment before trying again.',
      429,
      'RATE_LIMITED'
    );
  }

  lastPlannerRequestTime.set(key, now);
  recentRequests.push(now);
  plannerRequestHistory.set(userId, recentRequests);
};

const fetchPlannerContext = async (userId) => {
  // Check active subjects first so users without configured subjects avoid
  // unnecessary sessions, chapters, and exams queries altogether.
  const activeSubjects = await prisma.subject.findMany({
    where: {
      userId,
      active: true,
      isArchived: false,
      isDeleted: false,
    },
    select: { id: true, name: true, order: true },
    orderBy: { order: 'asc' },
  });

  if (activeSubjects.length === 0) {
    return { isEmpty: true };
  }

  const activeSubjectIds = activeSubjects.map((s) => s.id);
  const [sessions, chapters, exams] = await Promise.all([
    prisma.session.findMany({
      where: { userId },
      select: { subject: true, duration: true, date: true },
      orderBy: { date: 'desc' },
    }),
    prisma.chapter.findMany({
      where: {
        userId,
        subjectId: { in: activeSubjectIds },
        isDeleted: false,
      },
      select: {
        id: true,
        subjectId: true,
        name: true,
        completed: true,
        estimatedTime: true,
        actualTime: true,
        order: true,
      },
      orderBy: { order: 'asc' },
    }),
    prisma.exam.findMany({
      where: { userId },
      select: { id: true, subjectId: true, date: true },
    }),
  ]);

  return {
    isEmpty: false,
    sessions,
    compatibleSubjects: activeSubjects.map((s) => ({ ...s, _id: s.id })),
    compatibleChapters: chapters.map((c) => ({ ...c, _id: c.id })),
    compatibleExams: exams.map((e) => ({ ...e, _id: e.id })),
  };
};

// ─── GET /api/planner/daily ───────────────────────────────────────────────────
exports.getDailyPlan = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const userName = req.user.name;

  // Always enforce server-side cooldown regardless of query params (e.g. ?initial=true).
  checkRateLimit(userId, 'daily');

  const context = await fetchPlannerContext(userId);

  // If no subjects, return empty plan structure without querying extra tables.
  if (context.isEmpty) {
    return res.status(200).json({
      success: true,
      data: {
        plan: [],
        prioritySubjects: [],
        priorityChapters: [],
        dailyFocusTip: "Please configure subjects and chapters to receive daily plans.",
        isEmpty: true,
      },
    });
  }

  let plan;
  try {
    plan = await generateDailyPlanWithGemini(
      context.sessions,
      userName,
      context.compatibleSubjects,
      context.compatibleChapters,
      context.compatibleExams
    );
    await prisma.user.update({
      where: { id: userId },
      data: { hasUsedPlanner: true },
    });
  } catch (err) {
    throw new AppError('AI Planner is temporarily unavailable. Please try again.', 503, 'AI_ERROR');
  }

  res.status(200).json({
    success: true,
    data: plan,
  });
});

// ─── GET /api/planner/weekly ──────────────────────────────────────────────────
exports.getWeeklyPlan = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const userName = req.user.name;

  // Always enforce server-side cooldown regardless of query params (e.g. ?initial=true).
  checkRateLimit(userId, 'weekly');

  const context = await fetchPlannerContext(userId);

  if (context.isEmpty) {
    return res.status(200).json({
      success: true,
      data: {
        plan: [],
        weeklyMilestones: [],
        weeklyStrategy: "Configure subjects and chapters to receive weekly plans.",
        isEmpty: true,
      },
    });
  }

  let plan;
  try {
    plan = await generateWeeklyPlanWithGemini(
      context.sessions,
      userName,
      context.compatibleSubjects,
      context.compatibleChapters,
      context.compatibleExams
    );
    await prisma.user.update({
      where: { id: userId },
      data: { hasUsedPlanner: true },
    });
  } catch (err) {
    throw new AppError('AI Planner is temporarily unavailable. Please try again.', 503, 'AI_ERROR');
  }

  res.status(200).json({
    success: true,
    data: plan,
  });
});
