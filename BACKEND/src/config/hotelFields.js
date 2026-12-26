/**
 * Explicit public/non-secret hotel field list so Wi-Fi passwords are never exposed in
 * public listings, hotel detail views, staff records, tasks, or general reservation responses.
 */
const PUBLIC_HOTEL_FIELDS =
  'hotelCode code name city state country timezone address phone email amenities starRating startingPrice description dining facilities imageUrl isActive';

function stripHotelSecrets(hotelDoc) {
  if (!hotelDoc) return hotelDoc;
  const obj = typeof hotelDoc.toObject === 'function' ? hotelDoc.toObject() : { ...hotelDoc };
  delete obj.wifiPassword;
  delete obj.wifiSSID;
  return obj;
}

module.exports = {
  PUBLIC_HOTEL_FIELDS,
  stripHotelSecrets
};
