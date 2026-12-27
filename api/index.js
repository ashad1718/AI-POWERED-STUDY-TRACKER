'use strict';

const path = require('path');
const { isProductionRuntime } = require('../BackEnd/config/runtime');

// Load local environment variables for development only.
// Vercel supplies environment variables through its project settings.
if (!isProductionRuntime()) {
  require('dotenv').config({
    path: path.join(__dirname, '../BackEnd/.env'),
  });
}

const app = require('../BackEnd/app');
const { prisma } = require('../BackEnd/config/prisma');
const { initGemini } = require('../BackEnd/services/gemini.service');

let initializationPromise;

const getSafeErrorSummary = (error) => {
  const errorName = error?.name || error?.constructor?.name || 'Error';
  const errorCode = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? ` (${error.code})`
    : '';
  return `${errorName}${errorCode}`;
};

async function initializeServices() {
  console.log('[SERVERLESS] Initialising database and Gemini service...');

  // Verify that Prisma can connect to PostgreSQL.
  await prisma.$connect();

  // Initialize Gemini after environment variables are available.
  initGemini();

  console.log('[SERVERLESS] Initialisation complete');
}

module.exports = async (req, res) => {
  try {
    if (!initializationPromise) {
      initializationPromise = initializeServices().catch((error) => {
        // Permit a later invocation to retry initialization.
        initializationPromise = undefined;
        throw error;
      });
    }

    await initializationPromise;
    return app(req, res);
  } catch (error) {
    console.error(`[SERVERLESS] Initialisation failed: ${getSafeErrorSummary(error)}`);
    const message = 'Service temporarily unavailable. Please try again later.';

    return res.status(503).json({
      success: false,
      message,
      error: {
        message,
        code: 'SERVICE_UNAVAILABLE',
      },
    });
  }
};
