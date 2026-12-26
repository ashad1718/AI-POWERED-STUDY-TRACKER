'use strict';

const { prisma } = require('../config/prisma');
const { ACHIEVEMENT_DEFINITIONS } = require('../config/achievements');
const asyncHandler       = require('../utils/asyncHandler');

// GET /api/v1/achievements
exports.getAchievements = asyncHandler(async (req, res) => {
  const { earned, claimedUnnotified } = await prisma.$transaction(async (tx) => {
    const userAchievements = await tx.achievement.findMany({
      where: { userId: req.user.id },
    });

    const unnotified = userAchievements.filter((a) => a.notified === false);
    if (unnotified.length === 0) {
      return { earned: userAchievements, claimedUnnotified: [] };
    }

    // Explicitly enforce ownership and notified=false so concurrent requests
    // cannot double-claim the same notification records.
    const claimResult = await tx.achievement.updateMany({
      where: {
        id: { in: unnotified.map((a) => a.id) },
        userId: req.user.id,
        notified: false,
      },
      data: { notified: true },
    });

    const claimed = claimResult?.count > 0 ? unnotified : [];
    return { earned: userAchievements, claimedUnnotified: claimed };
  });

  const earnedSlugs = new Map(earned.map((a) => [a.slug, a.createdAt]));

  const achievements = ACHIEVEMENT_DEFINITIONS.map((def) => ({
    ...def,
    earned:   earnedSlugs.has(def.slug),
    earnedAt: earnedSlugs.get(def.slug) || null,
  }));

  const newlyUnlocked = claimedUnnotified.map((a) => {
    const def = ACHIEVEMENT_DEFINITIONS.find((d) => d.slug === a.slug);
    return {
      slug: a.slug,
      name: def?.name || a.slug,
      desc: def?.desc || '',
      level: def?.level || 'bronze',
    };
  });

  res.status(200).json({
    success: true,
    data: {
      achievements,
      newlyUnlocked,
    },
  });
});
