/**
 * Reservation date validation and lifecycle helpers (non-destructive; does not mutate DB records).
 */

function getStartOfDayInTimeZone(date = new Date(), timeZone = 'Asia/Kolkata') {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = formatter.format(date).split('-').map(Number);
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  } catch {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }
}

function toUtcDateOnly(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function isDateInPast(value, timeZone = 'Asia/Kolkata', referenceDate = new Date()) {
  const target = toUtcDateOnly(value);
  if (!target) return false;
  const today = getStartOfDayInTimeZone(referenceDate, timeZone);
  return target < today;
}

function isReservationExpired(reservation, timeZone = 'Asia/Kolkata', referenceDate = new Date()) {
  if (!reservation || !reservation.checkOutDate) return false;
  if (!['BOOKED', 'CHECK_IN_PENDING'].includes(reservation.status)) return false;
  const checkOut = toUtcDateOnly(reservation.checkOutDate);
  if (!checkOut) return false;
  const tz = reservation.hotelId?.timezone || timeZone || 'Asia/Kolkata';
  const today = getStartOfDayInTimeZone(referenceDate, tz);
  return checkOut < today;
}

function getEffectiveReservationStatus(reservation, timeZone = 'Asia/Kolkata', referenceDate = new Date()) {
  return isReservationExpired(reservation, timeZone, referenceDate) ? 'EXPIRED' : reservation.status;
}

function attachReservationLifecycle(reservation, referenceDate = new Date()) {
  const tz = reservation?.hotelId?.timezone || 'Asia/Kolkata';
  const isExpired = isReservationExpired(reservation, tz, referenceDate);
  return {
    ...reservation,
    isExpired,
    effectiveStatus: isExpired ? 'EXPIRED' : reservation.status
  };
}

module.exports = {
  getStartOfDayInTimeZone,
  toUtcDateOnly,
  isDateInPast,
  isReservationExpired,
  getEffectiveReservationStatus,
  attachReservationLifecycle
};
