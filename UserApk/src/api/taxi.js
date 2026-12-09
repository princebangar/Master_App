import { api, publicApi, qs, newIdempotencyKey } from './client';
import { mapRide } from './rideMapper';
import { assetUrl } from './mappers';
import { API_URL } from '../config';

/** Taxi for the signed-in customer. Points are { lat, lng }; the server wants [lng, lat]. */
const pt = p => [p.lng, p.lat];

// ---- the vehicles and what they cost ----------------------------------------------------------------------------------

/** Vehicle types priced where the customer is (public). */
export async function listVehicleTypes(lat, lng) {
  const d = await publicApi(`/taxi/users/vehicle-types${qs({ lat, lng, transport_type: 'taxi' })}`);
  return (d?.results || [])
    .map(v => ({
      id: String(v.id || v._id),
      name: v.name,
      desc: v.short_description || '',
      icon: v.icon_types || 'car',
      seats: Number(v.capacity) || 0,
      image: assetUrl(v.image || v.map_icon),
    }))
    .sort((a, b) => vehicleRank(a) - vehicleRank(b));
}

// ---- parcel delivery (the same engine: a parcel rides where a passenger would) ----------------------------------------

/** Delivery vehicles priced where the sender is (public): bike, tempo, mini truck ... */
export async function listDeliveryVehicles(lat, lng) {
  const d = await publicApi(`/taxi/users/vehicle-types${qs({ lat, lng, transport_type: 'delivery' })}`);
  return (d?.results || []).map(v => ({
    id: String(v.id || v._id),
    name: v.name,
    desc: v.short_description || v.size || '',
    icon: v.icon_types || 'truck',
    image: assetUrl(v.image || v.map_icon),
  }));
}

/** What can be sent, each with its weight bands (the band's price is an extra on the fare; the server re-reads it when it prices). */
export async function listGoodsTypes() {
  const d = await publicApi('/taxi/users/goods-types');
  return (d?.results || []).map(g => ({
    id: String(g.id || g._id),
    name: g.goods_type_name || g.name || 'Parcel',
    slots: (g.weight_slots || []).map(w => ({ id: String(w._id || w.id), label: w.label || `${w.min_kg}-${w.max_kg} kg`, price: Number(w.price) || 0 })),
  }));
}

/** Fares for a parcel on each delivery vehicle: { byVehicle: { [id]: { available, total } }, distanceKm, minutes }. */
export async function quoteParcel({ pickup, drop, vehicleTypeIds, goodsTypeId, weightSlotId }) {
  const d = await api('/taxi/rides/quote', {
    method: 'POST',
    body: {
      pickup: pt(pickup),
      drop: pt(drop),
      vehicleTypeIds,
      transport_type: 'delivery',
      ...(goodsTypeId ? { goods: { goodsTypeId, ...(weightSlotId ? { weightSlotId } : {}) } } : {}),
    },
  });
  const byVehicle = {};
  (d?.quotes || []).forEach(q => {
    byVehicle[q.vehicleTypeId] = { available: q.available !== false, total: Number(q.payable ?? q.fare?.total) || 0, extra: Number(q.fare?.goodsExtra) || 0 };
  });
  return {
    zoneName: d?.zone?.name || '',
    distanceKm: Math.round((Number(d?.trip?.distanceMeters) || 0) / 100) / 10,
    minutes: Math.round(Number(d?.trip?.durationMinutes) || 0),
    byVehicle,
  };
}

/**
 * Books the parcel. `parcel` = { senderName, senderMobile, receiverName, receiverMobile, goodsTypeId, weightSlotId, payer, description, instructions }.
 * `key` makes a retry of the same tap return the same parcel, never a second one.
 */
export async function bookParcel({ pickup, drop, pickupAddress, dropAddress, vehicleTypeId, paymentMethod, parcel }, key = newIdempotencyKey()) {
  const d = await api('/taxi/rides', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: { serviceType: 'parcel', transport_type: 'delivery', pickup: pt(pickup), drop: pt(drop), pickupAddress, dropAddress, vehicleTypeId, paymentMethod, parcel },
  });
  return mapRide(d.ride);
}

/** The order ride apps show: the cheapest, quickest ride first (bike, auto), then the cabs from economy up to premium. */
const vehicleRank = v => {
  const k = `${v.icon} ${v.name}`.toLowerCase();
  if (/bike|moto|scooter/.test(k)) return 0;
  if (/auto|rickshaw/.test(k)) return 1;
  if (/premium|sedan|suv|luxury|prime/.test(k)) return 3;
  return 2;
};

/** The road between pickup and drop through the stops, for the map: { polyline (Google-encoded, '' when there is none), distanceKm, minutes }. */
export async function rideRoute({ pickup, drop, stops }) {
  const d = await api('/taxi/rides/route', { method: 'POST', body: { pickup: pt(pickup), drop: pt(drop), ...(stops?.length ? { stops: stops.map(pt) } : {}) } });
  return { polyline: d?.polyline || '', distanceKm: d?.distanceKm ?? null, minutes: d?.durationMinutes ?? null };
}

/**
 * Fares for the given vehicles on this trip, worked out by the server.
 * Returns { zoneName, distanceKm, minutes, byVehicle: { [id]: { available, total, methods } } }.
 */
export async function quoteRide({ pickup, drop, stops, vehicleTypeIds, promo }) {
  const d = await api('/taxi/rides/quote', {
    method: 'POST',
    body: { pickup: pt(pickup), drop: pt(drop), ...(stops?.length ? { stops: stops.map(pt) } : {}), vehicleTypeIds, ...(promo ? { promo_code: promo } : {}) },
  });
  const byVehicle = {};
  (d?.quotes || []).forEach(q => {
    byVehicle[q.vehicleTypeId] = {
      available: q.available !== false,
      total: Number(q.payable ?? q.fare?.total) || 0,
      methods: q.allowedPaymentMethods || ['cash'],
      reason: q.reason || '',
      // how far the customer may move the price before booking (set by the admin): { suggested, min, max, step }, or null
      priceRange: q.priceRange && Number(q.priceRange.max) > Number(q.priceRange.min) ? {
        suggested: Number(q.priceRange.suggested), min: Number(q.priceRange.min), max: Number(q.priceRange.max), step: Math.max(1, Number(q.priceRange.step) || 10),
      } : null,
    };
  });
  return {
    zoneName: d?.zone?.name || '',
    distanceKm: Math.round((Number(d?.trip?.distanceMeters) || 0) / 100) / 10,
    minutes: Math.round(Number(d?.trip?.durationMinutes) || 0),
    byVehicle,
  };
}

// ---- outstation (the same engine: a trip to another city, one way or there and back) ------------------------------------

/**
 * Fares for a trip to another city. `tripType` is 'one_way' or 'round_trip' (with `returnAt`, an ISO time); `scheduledAt` is when it leaves (none = now).
 * The server works out the days away and the price. Returns { distanceKm, days, byVehicle: { [id]: { available, total, methods, fare } } }.
 */
export async function quoteOutstation({ pickup, drop, vehicleTypeIds, tripType, returnAt, passengers, scheduledAt }) {
  const d = await api('/taxi/rides/quote', {
    method: 'POST',
    body: {
      serviceType: 'outstation',
      pickup: pt(pickup),
      drop: pt(drop),
      vehicleTypeIds,
      ...(scheduledAt ? { scheduledAt } : {}),
      outstation: { tripType, passengers, ...(tripType === 'round_trip' && returnAt ? { returnAt } : {}) },
    },
  });
  const byVehicle = {};
  let days = 1;
  (d?.quotes || []).forEach(q => {
    byVehicle[q.vehicleTypeId] = { available: q.available !== false, total: Number(q.payable ?? q.fare?.total) || 0, methods: q.allowedPaymentMethods || ['cash'], fare: q.fare || null };
    if (q.available && q.fare?.outstation?.days) days = Number(q.fare.outstation.days);
  });
  return { distanceKm: Math.round((Number(d?.trip?.distanceMeters) || 0) / 100) / 10, days, byVehicle };
}

/** Books the outstation trip. `key` makes a retry of the same tap return the same ride. */
export async function bookOutstation({ pickup, drop, pickupAddress, dropAddress, vehicleTypeId, paymentMethod, tripType, returnAt, passengers, scheduledAt }, key = newIdempotencyKey()) {
  const d = await api('/taxi/rides', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: {
      serviceType: 'outstation',
      pickup: pt(pickup),
      drop: pt(drop),
      pickupAddress,
      dropAddress,
      vehicleTypeId,
      paymentMethod,
      ...(scheduledAt ? { scheduledAt } : {}),
      outstation: { tripType, passengers, ...(tripType === 'round_trip' && returnAt ? { returnAt } : {}) },
    },
  });
  return mapRide(d.ride);
}

/** Drivers near a point: { count, etaMinutes, drivers: [{ lat, lng }] }. */
export async function nearbyDrivers(point, vehicleTypeId) {
  const d = await api(`/taxi/rides/available-drivers${qs({ lat: point.lat, lng: point.lng, vehicleTypeId })}`);
  return {
    count: Number(d?.totalDrivers) || 0,
    etaMinutes: d?.closestDriverEtaMinutes ?? null,
    drivers: (d?.drivers || [])
      .map(x => ({ id: x.id, vehicleTypeId: x.vehicleTypeId || '', lat: x.location?.coordinates?.[1], lng: x.location?.coordinates?.[0] }))
      .filter(x => Number.isFinite(x.lat)),
  };
}

// ---- a ride ------------------------------------------------------------------------------------------------------------

/** Books the ride. `key` makes a retry of the same tap return the same ride. */
export async function bookRide({ pickup, drop, stops, pickupAddress, dropAddress, vehicleTypeId, paymentMethod, promo, offeredFare, scheduledAt }, key = newIdempotencyKey()) {
  const d = await api('/taxi/rides', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: {
      pickup: pt(pickup),
      drop: pt(drop),
      ...(stops?.length ? { stops: stops.map(s => ({ ...{ lng: s.lng, lat: s.lat }, address: s.text || '' })) } : {}),
      pickupAddress,
      dropAddress,
      vehicleTypeId,
      paymentMethod,
      ...(promo ? { promo_code: promo } : {}),
      ...(offeredFare ? { offeredFare } : {}),
      ...(scheduledAt ? { scheduledAt } : {}), // a ride booked for later: the pickup time (ISO)
    },
  });
  return mapRide(d.ride);
}

/** Add a step (rupees) to the fare while no driver has accepted yet. Returns the ride with its new fare and the steps still allowed. */
export async function boostRide(id, amount) {
  const d = await api(`/taxi/rides/${id}/boost`, { method: 'POST', body: { amount } });
  return mapRide(d.ride);
}

/** Counter-offers (bidding): the prices drivers asked for on a searching ride, cheapest first: { results: [{ id, amount, expiresInSeconds, driver }], fare, open }. */
export const listRideBids = id => api(`/taxi/rides/${id}/bids`);
/** Take one counter: the fare becomes that price and that driver gets the ride. */
export async function acceptRideBid(id, bidId) {
  const d = await api(`/taxi/rides/${id}/bids/${bidId}/accept`, { method: 'POST', body: {} });
  return mapRide(d.ride);
}
export const rejectRideBid = (id, bidId) => api(`/taxi/rides/${id}/bids/${bidId}/reject`, { method: 'POST', body: {} });

/**
 * No driver of the chosen ride type can be found: the server offered other types that have one nearby (`ride.alternatives`). Agreeing turns the SAME ride into
 * that type, priced again by the server; the search starts again. Saying no keeps the search for the chosen type.
 */
export async function switchRideVehicle(id, vehicleTypeId) {
  const d = await api(`/taxi/rides/${id}/alternatives/switch`, { method: 'POST', body: { vehicleTypeId } });
  return { ride: mapRide(d.ride), fare: d.fare, name: d.name || '', promoDropped: !!d.promoDropped };
}
export async function dismissRideAlternatives(id) {
  const d = await api(`/taxi/rides/${id}/alternatives/dismiss`, { method: 'POST', body: {} });
  return mapRide(d.ride);
}

/** The ride in progress, or null. */
export async function activeRide() {
  try {
    const d = await api('/taxi/rides/active/me');
    return d ? mapRide(d.ride || d) : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function listRides() {
  const d = await api('/taxi/rides?limit=50');
  return (d?.results || []).map(mapRide);
}

export async function getRide(id) {
  const d = await api(`/taxi/rides/${id}`);
  return mapRide(d?.ride || d);
}

/**
 * A link a family member can open to follow this ride (no sign-in, nothing personal: first name, vehicle, position, arrival time).
 * Works while the ride is on; the link stops by itself after `hours` (default 4). Returns { url, expiresAt }.
 */
export async function shareRide(id, hours = 4) {
  const d = await api('/taxi/safety/trip/share', { method: 'POST', body: { rideId: id, hours } });
  return { url: `${API_URL}/taxi/safety/track/${d.token}`, expiresAt: d.expiresAt };
}

/** The reasons a passenger can pick when cancelling (set by the admin). [] when they cannot be loaded: the app then cancels without asking. */
export async function listCancelReasons() {
  try {
    const d = await publicApi('/taxi/cancel-reasons?userType=user');
    return (d?.results || []).map(r => String(r.reason || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Paying a finished ride online (UPI / card / netbanking through Razorpay). The server makes the order for the ride's fare (the amount is never the app's);
 * the app opens Razorpay's sheet with it and then reports what Razorpay answered, and the server checks that with Razorpay before it counts the ride as paid.
 */
export async function createRidePayment(id) {
  const d = await api(`/taxi/rides/${id}/complete-payment/razorpay/order`, { method: 'POST', body: {} });
  return { key: d.keyId, orderId: d.orderId, amount: d.amount, currency: d.currency || 'INR', fare: d.fare };
}
export const verifyRidePayment = (id, r) =>
  api(`/taxi/rides/${id}/complete-payment/razorpay/verify`, {
    method: 'POST',
    body: { razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature },
  });

export async function cancelRide(id, reason) {
  const d = await api(`/taxi/rides/${id}/cancel`, { method: 'PATCH', body: { reason: reason || 'Cancelled by passenger' } });
  return { order: mapRide(d?.ride || d), refund: null, charges: null };
}

export const rateRide = (id, rating) => api(`/taxi/rides/${id}/feedback`, { method: 'PATCH', body: { rating } });
