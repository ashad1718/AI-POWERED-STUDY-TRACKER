'use strict';

const { prisma } = require('../config/prisma');
const asyncHandler               = require('../utils/asyncHandler');
const AppError                   = require('../utils/AppError');
const { analyseWithGemini, chatWithGemini } = require('../services/gemini.service');
const { calculateStreakStats } = require('../services/streak.service');

// ── Rate limiting stores (in-memory, per user, per instance) ──────────────────
// NOTE: On Vercel serverless deployments, these Maps are local to each function
// instance and do NOT provide global cross-instance rate limiting. Use a
// shared store (e.g., Upstash Redis) once approved for strict global enforcement.
const lastRequestTime = new Map();
const RATE_LIMIT_MS   = 60 * 1000; // 60 seconds cooldown for analyze

const lastChatRequestTime = new Map();
const chatRequestHistory  = new Map();
const CHAT_COOLDOWN_MS    = 5 * 1000; // 5 seconds cooldown between chat messages
const CHAT_WINDOW_MS      = 60 * 1000; // 1 minute sliding window per user
const CHAT_MAX_PER_WINDOW = 5; // aligns with IP-level geminiLimiter (5/min)
const MAX_CHAT_MESSAGE_LENGTH = 4000;

const pruneExpiredEntries = (now) => {
  for (const [key, timestamp] of lastRequestTime.entries()) {
    if (now - timestamp >= RATE_LIMIT_MS) {
      lastRequestTime.delete(key);
    }
  }
  for (const [key, timestamp] of lastChatRequestTime.entries()) {
    if (now - timestamp >= CHAT_COOLDOWN_MS) {
      lastChatRequestTime.delete(key);
    }
  }
  for (const [userId, timestamps] of chatRequestHistory.entries()) {
    const recent = timestamps.filter((timestamp) => now - timestamp < CHAT_WINDOW_MS);
    if (recent.length === 0) {
      chatRequestHistory.delete(userId);
    } else {
      chatRequestHistory.set(userId, recent);
    }
  }
};

const checkChatRateLimit = (userId) => {
  const now = Date.now();
  pruneExpiredEntries(now);

  const lastTime = lastChatRequestTime.get(userId);
  if (lastTime && now - lastTime < CHAT_COOLDOWN_MS) {
    const waitSecs = Math.ceil((CHAT_COOLDOWN_MS - (now - lastTime)) / 1000);
    throw new AppError(
      `Please wait ${waitSecs} seconds before sending another message.`,
      429,
      'RATE_LIMITED'
    );
  }

  const recentRequests = chatRequestHistory.get(userId) || [];
  if (recentRequests.length >= CHAT_MAX_PER_WINDOW) {
    throw new AppError(
      'Too many chat requests. Please wait a moment before trying again.',
      429,
      'RATE_LIMITED'
    );
  }

  lastChatRequestTime.set(userId, now);
  recentRequests.push(now);
  chatRequestHistory.set(userId, recentRequests);
};

const fetchAiContext = async (userId) => {
  // Fetch independent datasets concurrently with targeted projections.
  // Note: on Vercel serverless pool max=2, Promise.all pipelines queries into
  // fewer sequential WAN round-trips without exceeding the pool size.
  const [sessions, activeSubjects, achievements] = await Promise.all([
    prisma.session.findMany({
      where: { userId },
      select: { id: true, subject: true, duration: true, date: true },
      orderBy: { date: 'desc' },
    }),
    prisma.subject.findMany({
      where: {
        userId,
        active: true,
        isArchived: false,
        isDeleted: false,
      },
      select: { id: true, name: true, order: true },
      orderBy: { order: 'asc' },
    }),
    prisma.achievement.findMany({
      where: { userId },
      select: { id: true, slug: true, createdAt: true },
    }),
  ]);

  const activeSubjectIds = activeSubjects.map((s) => s.id);
  const chapters = activeSubjectIds.length > 0
    ? await prisma.chapter.findMany({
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
      })
    : [];

  return {
    compatibleSessions: sessions.map((s) => ({ ...s, _id: s.id })),
    compatibleSubjects: activeSubjects.map((s) => ({ ...s, _id: s.id })),
    compatibleChapters: chapters.map((c) => ({ ...c, _id: c.id })),
    compatibleAchievements: achievements.map((a) => ({ ...a, _id: a.id })),
    streakStats: calculateStreakStats(sessions),
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/ai/analyze
// Protected — requires valid JWT.
// ─────────────────────────────────────────────────────────────────────────────
exports.analyzeStudy = asyncHandler(async (req, res) => {
  const userId   = req.user.id;
  const userName = req.user.name;

  // ── Per-user rate limit (best-effort in-memory cooldown) ──────────────────
  const now = Date.now();
  pruneExpiredEntries(now);
  const lastTime = lastRequestTime.get(userId);
  if (lastTime && now - lastTime < RATE_LIMIT_MS) {
    const waitSecs = Math.ceil((RATE_LIMIT_MS - (now - lastTime)) / 1000);
    throw new AppError(
      `Please wait ${waitSecs} seconds before requesting another analysis.`,
      429,
      'RATE_LIMITED'
    );
  }
  lastRequestTime.set(userId, now);

  // ── Fetch user context concurrently with targeted projections ─────────────
  const {
    compatibleSessions,
    compatibleSubjects,
    compatibleChapters,
    compatibleAchievements,
    streakStats,
  } = await fetchAiContext(userId);

  // ── Run Gemini analysis ───────────────────────────────────────────────────
  let result;
  try {
    result = await analyseWithGemini(
      compatibleSessions,
      userName,
      compatibleSubjects,
      compatibleChapters,
      streakStats,
      compatibleAchievements
    );
  } catch (err) {
    if (err.message.includes('not configured')) {
      throw new AppError('AI Coach is not configured. Please try again later.', 503, 'AI_NOT_CONFIGURED');
    }
    if (err.message.includes('busy') || err.message.includes('quota') || err.message.includes('temporarily busy')) {
      throw new AppError('AI Coach is temporarily busy. Please try again in a moment.', 503, 'AI_BUSY');
    }
    if (err.message.includes('Invalid Gemini')) {
      throw new AppError('AI Coach is temporarily unavailable. Please try again later.', 503, 'AI_INVALID_KEY');
    }
    throw new AppError('AI Coach is temporarily busy. Please try again in a moment.', 503, 'AI_BUSY');
  }

  // ── Empty state response ──────────────────────────────────────────────────
  if (result.isEmpty) {
    return res.status(200).json({
      success: true,
      data: {
        isEmpty:  true,
        message:  'Start logging study sessions to receive AI-powered recommendations.',
        stats:    null,
        insights: null,
      },
    });
  }

  // ── Success response ──────────────────────────────────────────────────────
  res.status(200).json({
    success: true,
    data: {
      isEmpty:    false,
      stats:      result.stats,
      insights:   result.insights,
      analysedAt: new Date().toISOString(),
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/ai/chat
// Protected — requires valid JWT.
// ─────────────────────────────────────────────────────────────────────────────
exports.chatStudy = asyncHandler(async (req, res) => {
  const userId   = req.user.id;
  const userName = req.user.name;
  const { message } = req.body;

  const trimmedMessage = typeof message === 'string' ? message.trim() : '';
  if (!trimmedMessage) {
    throw new AppError('Message is required.', 400, 'VALIDATION_ERROR');
  }
  if (trimmedMessage.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new AppError(
      `Message cannot exceed ${MAX_CHAT_MESSAGE_LENGTH} characters.`,
      400,
      'VALIDATION_ERROR'
    );
  }

  // ── Per-user chat rate limit (best-effort in-memory cooldown + window cap) ──
  checkChatRateLimit(userId);

  // ── Fetch user context concurrently with targeted projections ─────────────
  const {
    compatibleSessions,
    compatibleSubjects,
    compatibleChapters,
    compatibleAchievements,
    streakStats,
  } = await fetchAiContext(userId);

  // ── Run Gemini chat ───────────────────────────────────────────────────────
  let result;
  try {
    result = await chatWithGemini(
      compatibleSessions,
      userName,
      trimmedMessage,
      compatibleSubjects,
      compatibleChapters,
      streakStats,
      compatibleAchievements
    );
  } catch (err) {
    if (err.message.includes('not configured')) {
      throw new AppError('AI Coach is not configured. Please try again later.', 503, 'AI_NOT_CONFIGURED');
    }
    if (err.message.includes('busy') || err.message.includes('quota') || err.message.includes('temporarily busy')) {
      throw new AppError('AI Coach is temporarily busy. Please try again in a moment.', 503, 'AI_BUSY');
    }
    if (err.message.includes('Invalid Gemini')) {
      throw new AppError('AI Coach is temporarily unavailable. Please try again later.', 503, 'AI_INVALID_KEY');
    }
    throw new AppError('AI Coach is temporarily busy. Please try again in a moment.', 503, 'AI_BUSY');
  }

  // ── Success response ──────────────────────────────────────────────────────
  res.status(200).json({
    success: true,
    data: result,
  });
});
