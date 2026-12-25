const jwt = require('jsonwebtoken');
const { Staff, Guest, User } = require('../models');
const { errorResponse } = require('../utils/response');
const { getJwtSecret } = require('../config/env');
const { getDBStatus } = require('../config/db');

const DB_ERROR_NAMES = new Set([
  'MongoNetworkError',
  'MongoServerSelectionError',
  'MongooseServerSelectionError',
  'MongoTimeoutError',
  'MongoNotConnectedError'
]);

/**
 * Verify JWT token and attach user / staff / guest to request object
 */
const authenticate = async (req, res, next) => {
  try {
    let token = null;

    if (
      req.headers.authorization &&
      req.headers.authorization.startsWith('Bearer ')
    ) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return errorResponse(res, 401, 'Authentication token required');
    }

    if (!getDBStatus().connected) {
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }

    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);

    if (decoded.role === 'STAFF') {
      const staffProfile = await Staff.findById(decoded.id).populate('hotelId');
      if (!staffProfile) {
        return errorResponse(res, 401, 'Staff account no longer exists');
      }

      if (!staffProfile.isEnabled() || staffProfile.accountStatus === 'DISABLED' || staffProfile.accountStatus === 'DELETED' || staffProfile.enabled === false) {
        return errorResponse(res, 403, 'Staff account is disabled. Contact manager.');
      }
      if (staffProfile.accountStatus === 'SUSPENDED') {
        return errorResponse(res, 403, 'Staff account is suspended.');
      }

      req.staff = staffProfile;
      req.user = {
        _id: staffProfile._id,
        email: staffProfile.email,
        role: 'STAFF'
      };
    } else if (decoded.role === 'GUEST') {
      const guestProfile = await Guest.findById(decoded.id);
      if (!guestProfile) {
        return errorResponse(res, 401, 'Guest account no longer exists');
      }

      req.guest = guestProfile;
      req.user = {
        _id: guestProfile._id,
        email: guestProfile.email,
        role: 'GUEST'
      };
    } else {
      const user = await User.findById(decoded.id);
      if (!user) {
        return errorResponse(res, 401, 'User account no longer exists');
      }
      req.user = user;
    }

    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return errorResponse(res, 401, 'Invalid authentication token');
    }
    if (error.name === 'TokenExpiredError') {
      return errorResponse(res, 401, 'Authentication token expired');
    }
    if (DB_ERROR_NAMES.has(error.name) || !getDBStatus().connected) {
      console.error(`[Auth DB Error] ${error.name}`);
      return errorResponse(res, 503, 'Service temporarily unavailable. Please try again shortly.');
    }
    console.error(`[Auth Internal Error] ${error.name}`);
    return errorResponse(res, 500, 'Authentication service encountered an unexpected error.');
  }
};

const authorizeRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return errorResponse(
        res,
        403,
        `Access denied. Requires one of the following roles: ${allowedRoles.join(', ')}`
      );
    }
    next();
  };
};

const { normalizeDepartment } = require('../utils/department');

const authorizeDepartment = (...allowedDepartments) => {
  return (req, res, next) => {
    if (!req.staff) {
      return errorResponse(res, 403, 'Access denied: Staff authorization required');
    }

    const userDept = normalizeDepartment(req.staff.department);
    const userRole = (req.staff.role || '').toUpperCase();
    const allowed = allowedDepartments.map((d) => normalizeDepartment(d));

    if (
      userDept === 'manager' ||
      userRole === 'MANAGER' ||
      allowed.includes(userDept)
    ) {
      return next();
    }

    return errorResponse(
      res,
      403,
      `Access denied. Requires department: ${allowedDepartments.join(', ')}`
    );
  };
};

const authorizeManager = (req, res, next) => {
  if (!req.staff) {
    return errorResponse(res, 403, 'Access denied: Staff authorization required');
  }

  const userDept = normalizeDepartment(req.staff.department);
  const userRole = (req.staff.role || '').toUpperCase();

  if (userDept === 'manager' || userRole === 'MANAGER') {
    return next();
  }

  return errorResponse(res, 403, 'Access denied. Manager role required.');
};

const requireOnDuty = (req, res, next) => {
  if (!req.staff) {
    return errorResponse(res, 403, 'Staff profile required');
  }

  // Managers are exempt from operational duty shift requirements
  const userDept = normalizeDepartment(req.staff.department);
  const userRole = (req.staff.role || '').toUpperCase();
  if (userDept === 'manager' || userRole === 'MANAGER') {
    return next();
  }

  const duty = (req.staff.duty || req.staff.dutyStatus || '').toUpperCase();
  if (duty !== 'ON_DUTY' && duty !== 'ON') {
    return errorResponse(res, 403, 'Staff is currently OFF_DUTY. Please start duty first.');
  }

  next();
};

module.exports = {
  authenticate,
  authorizeRole,
  authorizeDepartment,
  authorizeManager,
  requireOnDuty
};
