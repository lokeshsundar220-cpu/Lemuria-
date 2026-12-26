const mongoose = require('mongoose');

let connectPromise = null;
let listenersRegistered = false;
let retryTimer = null;
let retryAttempt = 0;

const registerConnectionListeners = () => {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('connected', () => {
    retryAttempt = 0;
    console.log('MongoDB: CONNECTED');
    if (mongoose.connection.name) {
      console.log(`Database: ${mongoose.connection.name}`);
    }
  });

  mongoose.connection.on('reconnected', () => {
    retryAttempt = 0;
    console.log('MongoDB: RECONNECTED');
  });

  mongoose.connection.on('error', (err) => {
    console.error(`[MongoDB Error] ${err.name || 'ConnectionError'}`);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[MongoDB Warning] Disconnected from database.');
  });
};

const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.DB_NAME || 'lemuria_production';

  if (!uri || !uri.trim()) {
    const err = new Error('MONGODB_URI environment variable is not defined.');
    console.error('MongoDB: FAILED (Missing MONGODB_URI)');
    throw err;
  }

  registerConnectionListeners();

  connectPromise = mongoose
    .connect(uri, {
      dbName,
      maxPoolSize: 20,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 8000,
      socketTimeoutMS: 45000,
      connectTimeoutMS: 10000,
      autoIndex: process.env.NODE_ENV !== 'production'
    })
    .then((conn) => {
      retryAttempt = 0;
      return conn.connection;
    })
    .catch((error) => {
      console.error(`MongoDB: FAILED (${error.name || 'ConnectionError'})`);
      throw error;
    })
    .finally(() => {
      connectPromise = null;
    });

  return connectPromise;
};

const cancelDBRetry = () => {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
};

const connectDBWithRetry = async ({
  onConnected,
  initialDelayMs = 2000,
  maxDelayMs = 30000
} = {}) => {
  if (mongoose.connection.readyState === 1) {
    if (typeof onConnected === 'function') onConnected();
    return mongoose.connection;
  }

  if (retryTimer) {
    return null;
  }

  try {
    const conn = await connectDB();
    if (typeof onConnected === 'function') onConnected();
    return conn;
  } catch {
    const delay = Math.min(maxDelayMs, initialDelayMs * Math.pow(2, retryAttempt));
    retryAttempt += 1;
    console.warn(`[MongoDB Retry] Attempt ${retryAttempt} failed. Retrying in ${delay}ms.`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connectDBWithRetry({ onConnected, initialDelayMs, maxDelayMs });
    }, delay);
    if (retryTimer.unref) {
      retryTimer.unref();
    }
    return null;
  }
};

const disconnectDB = async () => {
  cancelDBRetry();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('[MongoDB] Connection gracefully closed.');
  }
};

const getDBStatus = () => {
  const states = ['Disconnected', 'Connected', 'Connecting', 'Disconnecting'];
  const stateCode = mongoose.connection.readyState;
  return {
    state: states[stateCode] || 'Unknown',
    connected: stateCode === 1,
    name: mongoose.connection.name || process.env.DB_NAME || 'lemuria_production'
  };
};

module.exports = { connectDB, connectDBWithRetry, cancelDBRetry, disconnectDB, getDBStatus };

