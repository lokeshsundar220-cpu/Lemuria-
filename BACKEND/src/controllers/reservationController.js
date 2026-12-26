const bookingService = require('../services/bookingService');
const { Reservation, Hotel } = require('../models');
const { successResponse, errorResponse } = require('../utils/response');
const { attachReservationLifecycle } = require('../utils/reservationLifecycle');
const { PUBLIC_HOTEL_FIELDS } = require('../config/hotelFields');

const staffCanAccessHotel = (staff, targetHotelId) => {
  if (!staff || !targetHotelId) return false;
  const staffHotelId = String(staff.hotelId?._id || staff.hotelId || staff.hotel || '');
  const access = Array.isArray(staff.hotelAccess) ? staff.hotelAccess.map(String) : [];
  const target = String(targetHotelId);
  return staffHotelId === target || access.includes(target);
};

const createReservation = async (req, res, next) => {
  try {
    const guestId = req.guest ? req.guest._id : req.body.guestId;
    if (!guestId) {
      return errorResponse(res, 400, 'Guest profile required');
    }

    const reservation = await bookingService.createReservation(guestId, req.body);
    return successResponse(res, 201, 'Reservation confirmed successfully', reservation);
  } catch (error) {
    if (error.code === 'ROOM_ALREADY_BOOKED') {
      return errorResponse(res, 409, 'ROOM_ALREADY_BOOKED: The selected room is already reserved for overlapping dates.');
    }
    if (error.code === 'HOUSE_FULL') {
      return errorResponse(res, 409, 'HOUSE_FULL: No rooms are available in this category for the specified dates.');
    }
    return errorResponse(res, 400, error.message);
  }
};

const requestCheckIn = async (req, res, next) => {
  try {
    const { id } = req.params;
    const guestId = req.guest ? req.guest._id : null;
    let targetRes = null;
    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      targetRes = await Reservation.findById(id);
    }
    if (!targetRes) {
      targetRes = await Reservation.findOne({
        $or: [{ reservationCode: id }, { roomNumber: id }]
      });
    }
    if (!targetRes) return errorResponse(res, 404, 'Reservation not found');

    const reservation = await bookingService.requestCheckIn(targetRes._id, guestId, req.body);
    return successResponse(res, 200, 'Check-in request submitted for Reception approval', reservation);
  } catch (error) {
    return errorResponse(res, 400, error.message);
  }
};

const approveCheckIn = async (req, res, next) => {
  try {
    const { id } = req.params;
    const staffId = req.staff ? req.staff._id : null;
    const staffHotelId = req.staff ? (req.staff.hotelId?._id || req.staff.hotelId) : null;
    let targetRes = null;
    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      targetRes = await Reservation.findById(id);
    }
    if (!targetRes) {
      const lookup = { $or: [{ reservationCode: id }, { roomNumber: id }] };
      if (staffHotelId) lookup.hotelId = staffHotelId;
      targetRes = await Reservation.findOne(lookup);
    }
    if (!targetRes) return errorResponse(res, 404, 'Reservation not found');

    if (req.staff && !staffCanAccessHotel(req.staff, targetRes.hotelId)) {
      return errorResponse(res, 403, 'Forbidden: Cannot check in a reservation from another hotel property');
    }

    const reservation = await bookingService.approveCheckIn(targetRes._id, staffId);
    return successResponse(res, 200, 'Guest check-in approved successfully', reservation);
  } catch (error) {
    return errorResponse(res, 400, error.message);
  }
};

const processCheckOut = async (req, res, next) => {
  try {
    const { id } = req.params;
    const staffId = req.staff ? req.staff._id : null;
    const staffHotelId = req.staff ? (req.staff.hotelId?._id || req.staff.hotelId) : null;
    const guestId = req.guest ? req.guest._id : null;

    let targetReservation = null;
    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      targetReservation = await Reservation.findById(id);
    }
    if (!targetReservation) {
      const lookup = {
        $or: [
          { reservationCode: id },
          { roomId: id.match(/^[0-9a-fA-F]{24}$/) ? id : null },
          { roomNumber: id }
        ],
        status: 'CHECKED_IN'
      };
      if (staffHotelId) lookup.hotelId = staffHotelId;
      targetReservation = await Reservation.findOne(lookup);
    }
    if (!targetReservation) {
      return errorResponse(res, 404, 'Active checked-in reservation not found');
    }

    if (req.staff && !staffCanAccessHotel(req.staff, targetReservation.hotelId)) {
      return errorResponse(res, 403, 'Forbidden: Cannot check out a reservation from another hotel property');
    }

    if (guestId && targetReservation.guestId && targetReservation.guestId.toString() !== guestId.toString()) {
      return errorResponse(res, 403, 'Forbidden: Cannot check out another guest reservation');
    }

    const result = await bookingService.processCheckOut(targetReservation._id, staffId);
    return successResponse(res, 200, 'Guest checkout completed. Housekeeping deep cleaning task created.', result);
  } catch (error) {
    return errorResponse(res, 400, error.message);
  }
};

const getGuestReservations = async (req, res, next) => {
  try {
    const guestId = req.guest._id;
    const reservations = await Reservation.find({ guestId })
      .populate('hotelId', PUBLIC_HOTEL_FIELDS)
      .populate('roomId', 'roomNumber room floor type')
      .sort({ createdAt: -1 })
      .lean();

    const formatted = reservations.map((r) => ({
      ...attachReservationLifecycle(r),
      id: r._id
    }));

    return successResponse(res, 200, 'Reservations fetched', formatted);
  } catch (error) {
    return next(error);
  }
};

const getActiveStayWifi = async (req, res, next) => {
  try {
    const { id } = req.params;
    let reservation = null;
    if (id && id.match(/^[0-9a-fA-F]{24}$/)) {
      reservation = await Reservation.findById(id).select('guestId hotelId status');
    }
    if (!reservation) {
      reservation = await Reservation.findOne({ reservationCode: id }).select('guestId hotelId status');
    }
    if (!reservation) {
      return errorResponse(res, 404, 'Reservation not found');
    }

    if (!req.guest || String(reservation.guestId) !== String(req.guest._id)) {
      return errorResponse(res, 403, 'Forbidden: Cannot access network credentials for another guest reservation');
    }

    if (reservation.status !== 'CHECKED_IN') {
      return errorResponse(res, 403, 'Network credentials are only available during an active checked-in stay');
    }

    const hotel = await Hotel.findById(reservation.hotelId).select('wifiSSID +wifiPassword');
    if (!hotel || !hotel.wifiSSID || !hotel.wifiPassword) {
      return errorResponse(res, 404, 'Network credentials are not configured for this property');
    }

    return successResponse(res, 200, 'Network credentials retrieved', {
      ssid: hotel.wifiSSID,
      password: hotel.wifiPassword
    });
  } catch (error) {
    return next(error);
  }
};

const getHotelReservations = async (req, res, next) => {
  try {
    const hotelId = req.staff ? (req.staff.hotelId?._id || req.staff.hotelId) : req.query.hotelId;
    const { status, date, includeExpired } = req.query;

    const query = { hotelId };
    if (status) query.status = status;
    if (date) {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
      const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));
      query.checkInDate = { $gte: startOfDay, $lte: endOfDay };
    }

    const limit = parseInt(req.query.limit, 10) || 200;

    const reservations = await Reservation.find(query)
      .populate('guestId', 'fullName name email phone guestCode')
      .populate('roomId', 'roomNumber room floor type')
      .populate('hotelId', PUBLIC_HOTEL_FIELDS)
      .sort({ checkInDate: 1 })
      .limit(limit)
      .lean();

    let formatted = reservations.map((r) => ({
      ...attachReservationLifecycle(r),
      id: r._id
    }));

    if (includeExpired === 'false') {
      formatted = formatted.filter((r) => !r.isExpired);
    }

    return successResponse(res, 200, 'Hotel reservations fetched', formatted);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createReservation,
  requestCheckIn,
  approveCheckIn,
  processCheckOut,
  getGuestReservations,
  getActiveStayWifi,
  getHotelReservations
};
