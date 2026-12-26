const express = require('express');
const router = express.Router();

const authRoutes = require('./authRoutes');
const staffRoutes = require('./staffRoutes');
const hotelRoutes = require('./hotelRoutes');
const roomRoutes = require('./roomRoutes');
const reservationRoutes = require('./reservationRoutes');
const taskRoutes = require('./taskRoutes');
const serviceRequestRoutes = require('./serviceRequestRoutes');
const emergencyRoutes = require('./emergencyRoutes');
const feedbackRoutes = require('./feedbackRoutes');
const managerRoutes = require('./managerRoutes');
const notificationRoutes = require('./notificationRoutes');
const { getDBStatus } = require('../config/db');
const { getOfferTimeoutSeconds } = require('../config/env');

// Public non-secret runtime configuration (available even if DB is reconnecting)
router.get('/config/public', (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      offerTimeoutSeconds: getOfferTimeoutSeconds()
    }
  });
});

// Liveness check endpoint (GET /api/health/live)
router.get('/health/live', (req, res) => {
  return res.status(200).json({
    status: 'alive',
    service: 'Lemuria Hotel Platform Backend',
    timestamp: new Date().toISOString(),
    offerTimeoutSeconds: getOfferTimeoutSeconds(),
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Readiness check endpoint (GET /api/health)
router.get('/health', (req, res) => {
  const db = getDBStatus();
  const statusCode = db.connected ? 200 : 503;
  return res.status(statusCode).json({
    status: db.connected ? 'online' : 'degraded',
    service: 'Lemuria Hotel Platform Backend',
    timestamp: new Date().toISOString(),
    offerTimeoutSeconds: getOfferTimeoutSeconds(),
    database: {
      connected: db.connected,
      state: db.state,
      name: db.name
    },
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Block database-dependent routes while MongoDB is unavailable
router.use((req, res, next) => {
  if (!getDBStatus().connected) {
    return res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable. Database is reconnecting.'
    });
  }
  return next();
});

// Modular REST APIs
router.use('/auth', authRoutes);
router.use('/staff', staffRoutes);
router.use('/hotels', hotelRoutes);
router.use('/rooms', roomRoutes);
router.use('/reservations', reservationRoutes);
router.use('/tasks', taskRoutes);
router.use('/service-requests', serviceRequestRoutes);
router.use('/emergency', emergencyRoutes);
router.use('/emergencies', emergencyRoutes);
router.use('/feedback', feedbackRoutes);
router.use('/manager', managerRoutes);
router.use('/notifications', notificationRoutes);

module.exports = router;
