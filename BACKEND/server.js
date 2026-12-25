require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { connectDB, connectDBWithRetry, cancelDBRetry, disconnectDB, getDBStatus } = require('./src/config/db');
const apiRoutes = require('./src/routes');
const errorHandler = require('./src/middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 5000;

// Security & Utility Middleware
app.use(helmet());

// CORS configuration
const envOrigins = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean)
  : [];

const defaultOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:3000',
  'https://lemuria-guest-portal-fajmniecm-lemuria4.vercel.app',
  'https://lemuria-staff-portal.vercel.app'
];

const configuredOrigins = new Set([...envOrigins, ...defaultOrigins]);

const isAllowedOrigin = (origin) => {
  if (!origin) return true;
  const cleanOrigin = origin.replace(/\/+$/, '');

  // Exact match with configured origins
  if (configuredOrigins.has(cleanOrigin)) return true;

  // Localhost or 127.0.0.1 on any port
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cleanOrigin)) return true;

  // Any Vercel preview or production deployment domain
  if (/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.vercel\.app$/i.test(cleanOrigin)) return true;

  // Any Render web service domain
  if (/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.onrender\.com$/i.test(cleanOrigin)) return true;

  return false;
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        return callback(null, origin || true);
      }
      const corsErr = new Error('Origin is not allowed by Lemuria CORS policy.');
      corsErr.statusCode = 403;
      return callback(corsErr);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

// Performance tracking: flag any request taking over 1000ms
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (duration > 1000) {
      console.warn(`[Slow Request Warning] ${req.method} ${req.originalUrl} took ${duration}ms (status: ${res.statusCode})`);
    }
  });
  next();
});

// API Routes
app.use('/api', apiRoutes);

// Root route
app.get('/', (req, res) => {
  const dbStatus = getDBStatus();
  res.json({
    message: 'Welcome to Lemuria Hotel Operations & Guest Services Platform API',
    database: dbStatus,
    version: '1.0.0',
    documentation: '/api/health'
  });
});

// Centralized error handler
app.use(errorHandler);

let server = null;

const attendanceService = require('./src/services/attendanceService');
const taskService = require('./src/services/taskService');

let schedulersInitialized = false;
let isShuttingDown = false;

const initSchedulersOnce = () => {
  if (schedulersInitialized) return;
  schedulersInitialized = true;
  // Start 11:59 PM attendance auto-closure scheduler & catch-up
  attendanceService.initAttendanceScheduler();
  // Start background task offer expiry & auto-redispatch scheduler
  taskService.initOfferExpiryScheduler();
};

// Server startup & Database initialization
const startServer = async () => {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim())) {
    console.error('[Server Startup Failed] JWT_SECRET is required in production.');
    process.exit(1);
  }

  if (process.env.NODE_ENV === 'test') {
    await connectDB();
    initSchedulersOnce();
    return;
  }

  // Bind HTTP server independently of MongoDB so /api/health/live and /api/health always respond
  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n==================================================`);
    console.log(`  LEMURIA BACKEND SERVER STARTED`);
    console.log(`  Host: 0.0.0.0  Port: ${PORT}`);
    console.log(`  Liveness:  http://localhost:${PORT}/api/health/live`);
    console.log(`  Readiness: http://localhost:${PORT}/api/health`);
    console.log(`  MongoDB: ${getDBStatus().state} (${getDBStatus().name})`);
    console.log(`==================================================\n`);
  });

  // Connect MongoDB asynchronously with exponential backoff; start schedulers once ready
  connectDBWithRetry({
    onConnected: initSchedulersOnce,
    initialDelayMs: 2000,
    maxDelayMs: 30000
  });
};

const handleShutdown = async () => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log('\n[Graceful Shutdown] Closing HTTP server and MongoDB connection...');
  cancelDBRetry();
  attendanceService.stopAttendanceScheduler();
  taskService.stopOfferExpiryScheduler();
  if (server) {
    await new Promise((resolve) => {
      server.close(() => {
        console.log('[Server] HTTP server closed.');
        resolve();
      });
    });
  }
  await disconnectDB();
  process.exit(0);
};

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };

