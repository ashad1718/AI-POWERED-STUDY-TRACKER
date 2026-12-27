'use strict';

const express      = require('express');
const cors         = require('cors');
const helmet       = require('helmet');
const morgan       = require('morgan');
const cookieParser = require('cookie-parser');
const { apiLimiter, geminiLimiter } = require('./middleware/rateLimiter.middleware');

const errorHandler = require('./middleware/error.middleware');
const AppError     = require('./utils/AppError');

// ─── Route Imports ────────────────────────────────────────────────────────────
const authRoutes        = require('./routes/auth.routes');
const userRoutes        = require('./routes/user.routes');
const sessionRoutes     = require('./routes/session.routes');
const statsRoutes       = require('./routes/stats.routes');
const aiRoutes          = require('./routes/ai.routes');
const achievementRoutes = require('./routes/achievement.routes');
const geminiRoutes      = require('./routes/gemini.routes');   // ← NEW
const subjectRoutes     = require('./routes/subject.routes');
const chapterRoutes     = require('./routes/chapter.routes');
const semesterRoutes    = require('./routes/semester.routes');
const examRoutes        = require('./routes/exam.routes');
const plannerRoutes     = require('./routes/planner.routes');
const { isLocalDebugEnvironment } = require('./config/debug');
const { isDevelopmentRuntime, isProductionRuntime, getTrustProxySetting } = require('./config/runtime');

const app = express();

// Trust only the verified proxy hop count (1 on Vercel; false by default elsewhere).
app.set('trust proxy', getTrustProxySetting());

app.use(helmet());
const configuredClientOrigin = process.env.CLIENT_ORIGIN
  ?.trim()
  .replace(/\/$/, '');
const allowedOrigins = [];
if (isDevelopmentRuntime()) {
  allowedOrigins.push(
    'http://localhost:5173',
    'http://localhost:3000',
  );
}
if (configuredClientOrigin) {
  allowedOrigins.push(configuredClientOrigin);
}

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, postman, etc.)
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error('Not allowed by CORS'), false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
};

app.use(cors(corsOptions));

if (isDevelopmentRuntime()) {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined'));
}

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());



if (isProductionRuntime()) {
  app.use('/api/', apiLimiter);
} else {
  console.log('⚠️ [DEV] Rate limiter bypassed');
}

app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      status:      'ok',
      environment: isProductionRuntime() ? 'production' : process.env.NODE_ENV,
      timestamp:   new Date().toISOString(),
      gemini:      !!process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'your_gemini_api_key_here',
    },
  });
});

// ─── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/v1/auth',                        authRoutes);
app.use('/api/auth',                           authRoutes);
app.use('/api/v1/users',                       userRoutes);
app.use('/api/v1/sessions',                    sessionRoutes);
app.use('/api/v1/stats',                       statsRoutes);
app.use('/api/v1/ai',                          aiRoutes);
app.use('/api/v1/achievements',                achievementRoutes);
app.use('/api/v1/subjects',                    subjectRoutes);
app.use('/api/v1/chapters',                    chapterRoutes);
app.use('/api/v1/semester-progress',          semesterRoutes);
app.use('/api/ai',              geminiLimiter, geminiRoutes);  // ← NEW — note: /api/ai not /api/v1/ai
if (isLocalDebugEnvironment()) {
  app.use('/api/debug', require('./routes/debug.routes'));
}
app.use('/api/v1/exams',                       examRoutes);
app.use('/api/exams',                          examRoutes);
app.use('/api/v1/planner',       geminiLimiter, plannerRoutes);
app.use('/api/planner',          geminiLimiter, plannerRoutes);

app.all('*', (req, res, next) => {
  next(new AppError(`Route ${req.method} ${req.originalUrl} not found`, 404, 'NOT_FOUND'));
});

app.use(errorHandler);

module.exports = app;
