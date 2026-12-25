const authService = require('../services/authService');
const { successResponse, errorResponse } = require('../utils/response');
const { getDBStatus } = require('../config/db');

const DB_ERROR_NAMES = new Set([
  'MongoNetworkError',
  'MongoServerSelectionError',
  'MongooseServerSelectionError',
  'MongoTimeoutError',
  'MongoNotConnectedError'
]);

const handleAuthError = (res, error) => {
  if (DB_ERROR_NAMES.has(error?.name) || !getDBStatus().connected) {
    console.error(`[Auth DB Error] ${error?.name || 'Disconnected'}`);
    return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
  }
  if (error?.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    return errorResponse(res, error.statusCode, error.message);
  }
  console.error(`[Auth Internal Error] ${error?.name || 'Error'}: ${error?.message || ''}`);
  return errorResponse(res, 500, 'Authentication service encountered an unexpected error.');
};

const loginStaff = async (req, res, next) => {
  try {
    const { email, staffCode, emailOrCode, staffId, password, department, workspace, dept, hotelId, hotelCode } = req.body;
    const loginIdentifier = emailOrCode || email || staffCode || staffId;
    if (!loginIdentifier || !password) {
      return errorResponse(res, 400, 'Staff email or code and password are required');
    }

    const requestedDept = department || workspace || dept;
    if (!requestedDept) {
      return errorResponse(res, 400, 'Department workspace is required for staff login');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const ip = req.ip || req.connection.remoteAddress;
    const result = await authService.loginStaff({
      emailOrCode: loginIdentifier,
      password,
      department: requestedDept,
      hotelId: hotelId || hotelCode,
      ipAddress: ip
    });
    return successResponse(res, 200, 'Staff authenticated successfully', result);
  } catch (error) {
    return handleAuthError(res, error);
  }
};

const requestGuestOTP = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      return errorResponse(res, 400, 'Email is required');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const result = await authService.requestGuestOTP(email);
    return successResponse(res, 200, result.message, { expiresAt: result.expiresAt });
  } catch (error) {
    return handleAuthError(res, error);
  }
};

const verifyGuestOTP = async (req, res, next) => {
  try {
    const { email, otp, fullName, phone, name, mobile } = req.body;
    if (!email || !otp) {
      return errorResponse(res, 400, 'Email and OTP code are required');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const ip = req.ip || req.connection.remoteAddress;
    const result = await authService.loginGuestWithOTP(email, otp, { fullName: fullName || name, phone: phone || mobile }, ip);
    return successResponse(res, 200, 'Guest authenticated successfully', result);
  } catch (error) {
    return handleAuthError(res, error);
  }
};

const loginGuestPassword = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return errorResponse(res, 400, 'Email and password are required');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const ip = req.ip || req.connection.remoteAddress;
    const result = await authService.loginGuestWithPassword(email, password, ip);
    return successResponse(res, 200, 'Guest logged in successfully', result);
  } catch (error) {
    return handleAuthError(res, error);
  }
};

const registerGuest = async (req, res, next) => {
  try {
    const { email, password, name, fullName, mobile, phone } = req.body;
    if (!email || !password) {
      return errorResponse(res, 400, 'Email and password are required');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const ip = req.ip || req.connection.remoteAddress;
    const result = await authService.registerGuest({
      email,
      password,
      name: name || fullName,
      mobile: mobile || phone
    }, ip);

    return successResponse(res, 201, 'Guest registered successfully', result);
  } catch (error) {
    return handleAuthError(res, error);
  }
};

const getCurrentUser = async (req, res, next) => {
  try {
    const data = {
      user: req.user,
      staff: req.staff || null,
      guest: req.guest || null
    };
    return successResponse(res, 200, 'User profile fetched', data);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  loginStaff,
  requestGuestOTP,
  verifyGuestOTP,
  loginGuestPassword,
  registerGuest,
  getCurrentUser
};
