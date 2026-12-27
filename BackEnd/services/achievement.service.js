'use strict';

const { prisma } = require('../config/prisma');
const { ACHIEVEMENT_DEFINITIONS } = require('../config/achievements');
const { calculateStreakStats } = require('./streak.service');

/**
 * checkAndUnlockAchievements
 * Called after every new session is saved or a chapter is completed.
 * Checks all achievement conditions and awards any newly earned ones.
 * Uses upsert-style insert so duplicate awards are silently ignored.
 *
 * @param {string} userId - the user's ID
 */
const checkAndUnlockAchievements = async (userId) => {
  try {
    // 1. Get already earned achievements
    const earned = await prisma.achievement.findMany({
      where: { userId },
      select: { slug: true },
    });
    const earnedSlugs = new Set(earned.map((a) => a.slug));

    const toUnlock = [];

    // If everything is already unlocked, exit early
    if (earnedSlugs.size >= ACHIEVEMENT_DEFINITIONS.length) return;

    // 2. Fetch sessions if we need them for any check
    let sessions = null;
    const needsSessions = [
      'first-session',
      '7-day-streak',
      '30-day-streak',
      '100-hours-studied',
      '250-hours-studied',
      '500-hours-studied',
      'ai-planner-follower'
    ].some(slug => !earnedSlugs.has(slug));

    if (needsSessions) {
      sessions = await prisma.session.findMany({
        where: { userId },
        select: { date: true, duration: true },
      });
    }

    // Check 1: first-session
    if (!earnedSlugs.has('first-session') && sessions && sessions.length >= 1) {
      toUnlock.push('first-session');
    }

    // Check 2, 3 & 9: chapter/subject/semester completion
    const needsFirstChapter = !earnedSlugs.has('first-chapter-completed');
    const needsSubjectsOrChapters = [
      'first-subject-completed',
      'completed-semester'
    ].some(slug => !earnedSlugs.has(slug));

    if (needsSubjectsOrChapters) {
      const [subjects, chapters] = await Promise.all([
        prisma.subject.findMany({
          where: { userId, isDeleted: false },
          select: { id: true, active: true, isArchived: true },
        }),
        prisma.chapter.findMany({
          where: { userId, isDeleted: false },
          select: { subjectId: true, completed: true },
        }),
      ]);

      // Derive first-chapter completion without an extra chapter.count round-trip.
      if (needsFirstChapter && chapters.some((c) => c.completed)) {
        toUnlock.push('first-chapter-completed');
      }

      const chaptersBySubject = new Map();
      chapters.forEach((chapter) => {
        const list = chaptersBySubject.get(chapter.subjectId) || [];
        list.push(chapter);
        chaptersBySubject.set(chapter.subjectId, list);
      });

      // Check 3: first-subject-completed
      if (!earnedSlugs.has('first-subject-completed')) {
        let hasCompletedSubject = false;
        for (const sub of subjects) {
          const subChaps = chaptersBySubject.get(sub.id) || [];
          if (subChaps.length > 0 && subChaps.every(c => c.completed)) {
            hasCompletedSubject = true;
            break;
          }
        }
        if (hasCompletedSubject) {
          toUnlock.push('first-subject-completed');
        }
      }

      // Check 9: completed-semester (all chapters of active subjects are completed)
      if (!earnedSlugs.has('completed-semester')) {
        const activeSubjects = subjects.filter(s => s.active && !s.isArchived);
        if (activeSubjects.length > 0) {
          const activeSubIds = new Set(activeSubjects.map(s => s.id));
          const activeChapters = chapters.filter(c => activeSubIds.has(c.subjectId));
          
          const isSemesterCompleted = activeChapters.length > 0 && activeChapters.every(c => c.completed);
          if (isSemesterCompleted) {
            toUnlock.push('completed-semester');
          }
        }
      }
    } else if (needsFirstChapter) {
      const completedChaptersCount = await prisma.chapter.count({
        where: {
          userId,
          completed: true,
          isDeleted: false,
        },
      });
      if (completedChaptersCount >= 1) {
        toUnlock.push('first-chapter-completed');
      }
    }

    // Check 4 & 5: Streaks (7-day and 30-day)
    const needsStreaks = ['7-day-streak', '30-day-streak'].some(slug => !earnedSlugs.has(slug));
    if (needsStreaks && sessions && sessions.length > 0) {
      const streakStats = calculateStreakStats(sessions);
      if (!earnedSlugs.has('7-day-streak') && streakStats.longestStreak >= 7) {
        toUnlock.push('7-day-streak');
      }
      if (!earnedSlugs.has('30-day-streak') && streakStats.longestStreak >= 30) {
        toUnlock.push('30-day-streak');
      }
    }

    // Check 6, 7 & 8: Accumulated Hours (100h, 250h, 500h)
    const needsHours = [
      '100-hours-studied',
      '250-hours-studied',
      '500-hours-studied'
    ].some(slug => !earnedSlugs.has(slug));

    if (needsHours && sessions && sessions.length > 0) {
      const totalMins = sessions.reduce((sum, s) => sum + s.duration, 0);
      const totalHours = totalMins / 60;
      if (!earnedSlugs.has('100-hours-studied') && totalHours >= 100) {
        toUnlock.push('100-hours-studied');
      }
      if (!earnedSlugs.has('250-hours-studied') && totalHours >= 250) {
        toUnlock.push('250-hours-studied');
      }
      if (!earnedSlugs.has('500-hours-studied') && totalHours >= 500) {
        toUnlock.push('500-hours-studied');
      }
    }

    // Check 10: ai-planner-follower
    if (!earnedSlugs.has('ai-planner-follower') && sessions && sessions.length >= 1) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { hasUsedPlanner: true },
      });
      if (user && user.hasUsedPlanner) {
        toUnlock.push('ai-planner-follower');
      }
    }

    // 3. Persist newly earned achievements (set notified: false)
    if (toUnlock.length > 0) {
      const inserts = toUnlock.map((slug) =>
        prisma.achievement.upsert({
          where: {
            userId_slug: { userId, slug },
          },
          update: {},
          create: { userId, slug, notified: false },
        })
      );
      await Promise.all(inserts);
      console.log('[ACHIEVEMENTS] New achievements unlocked');
    }
  } catch (err) {
    const errorName = err?.name || err?.constructor?.name || 'Error';
    console.error(`[ACHIEVEMENTS] Achievement check failed: ${errorName}`);
  }
};

module.exports = { checkAndUnlockAchievements };
