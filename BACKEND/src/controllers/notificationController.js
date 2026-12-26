const { Notification } = require('../models');
const { successResponse, errorResponse } = require('../utils/response');

const getMyNotifications = async (req, res, next) => {
  try {
    const recipientId = req.staff ? req.staff._id : req.guest ? req.guest._id : req.user._id;
    const andConditions = [
      {
        $or: [
          { recipientId: recipientId },
          { recipientUser: recipientId }
        ]
      }
    ];
    if (req.staff) {
      const staffHotelId = req.staff.hotelId?._id || req.staff.hotelId;
      const access = Array.isArray(req.staff.hotelAccess) ? req.staff.hotelAccess : [];
      const allowedHotels = [staffHotelId, ...access].filter(Boolean);
      if (allowedHotels.length > 0) {
        andConditions.push({
          $or: [
            { hotelId: { $in: allowedHotels } },
            { hotelId: null },
            { hotelId: { $exists: false } }
          ]
        });
      }
    }

    const query = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const [rawNotifications, unreadCount] = await Promise.all([
      Notification.find(query).sort({ createdAt: -1 }).limit(30).lean(),
      Notification.countDocuments({ ...query, read: false })
    ]);

    const notifications = (rawNotifications || []).map((n) => ({
      ...n,
      id: n._id
    }));

    return successResponse(res, 200, 'Notifications fetched', {
      notifications,
      unreadCount
    });
  } catch (error) {
    return next(error);
  }
};

const markAsRead = async (req, res, next) => {
  try {
    const { id } = req.params;
    const recipientId = req.staff ? req.staff._id : req.guest ? req.guest._id : req.user._id;

    const notification = await Notification.findOneAndUpdate(
      {
        _id: id,
        $or: [
          { recipientId: recipientId },
          { recipientUser: recipientId }
        ]
      },
      { read: true },
      { new: true }
    );

    if (!notification) {
      return errorResponse(res, 404, 'Notification not found');
    }

    return successResponse(res, 200, 'Notification marked as read', notification);
  } catch (error) {
    return next(error);
  }
};

const markAllAsRead = async (req, res, next) => {
  try {
    const recipientId = req.staff ? req.staff._id : req.guest ? req.guest._id : req.user._id;

    await Notification.updateMany(
      {
        $or: [
          { recipientId: recipientId },
          { recipientUser: recipientId }
        ],
        read: false
      },
      { read: true }
    );

    return successResponse(res, 200, 'All notifications marked as read');
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getMyNotifications,
  markAsRead,
  markAllAsRead
};
