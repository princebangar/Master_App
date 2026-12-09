import { api, publicApi, qs, newIdempotencyKey } from './client';
import { assetUrl } from './mappers';

/*
 * Home services a customer can browse (no sign-in): /services/catalog. The server decides what is offered at a place (the zone the
 * point is in), so the app only sends where the customer is. Prices come as rupees. Booking arrives in a later slice.
 */
const point = p => (p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: p.lat, lng: p.lng } : {});

// the detail screen's carousel reads `images` (every admin picture), so each one needs the full server address too, not only the cover
const mapService = s => ({
  ...s,
  image: assetUrl(s.image),
  ...(Array.isArray(s.images) ? { images: s.images.map(assetUrl).filter(Boolean) } : {}),
});
const mapCategory = c => ({ ...c, image: assetUrl(c.image) });

/** { located, serviceable, zone, message, categories: [{ id, name, image, serviceCount }], services: [{ id, name, price, durationMinutes, ... }] } */
export async function listCatalog({ at, search, categoryId } = {}) {
  const d = await publicApi(`/services/catalog${qs({ ...point(at), search, categoryId })}`);
  return {
    located: !!d?.located,
    serviceable: d?.serviceable !== false,
    zone: d?.zone || null,
    message: d?.message || '',
    categories: (d?.categories || []).map(mapCategory),
    services: (d?.services || []).map(mapService),
  };
}

/** { service, serviceable, message }: `serviceable` is whether it is offered at that place. */
export async function getService(id, at) {
  const d = await publicApi(`/services/catalog/services/${encodeURIComponent(id)}${qs(point(at))}`);
  return { service: mapService(d.service), serviceable: d?.serviceable !== false, message: d?.message || '' };
}

// ---- the customer's own bookings (signed in)
const mapBooking = b => ({
  ...b,
  service: { ...b.service, image: assetUrl(b.service?.image) },
  worker: b.worker ? { ...b.worker, photo: assetUrl(b.worker.photo) } : null,
});

/**
 * Books a service. `address` is { text, lat, lng }; `scheduledFor` is an ISO time for later, or nothing for now.
 * `key` makes a retry of the same tap ONE booking: keep it for as long as the customer is looking at the same form.
 */
export async function placeBooking({ serviceId, quantity, address, scheduledFor }, key = newIdempotencyKey()) {
  const d = await api('/services/bookings', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: { serviceId, quantity, address, ...(scheduledFor ? { scheduledFor } : {}) },
  });
  return mapBooking(d);
}
/** The days and arrival windows a booking can be scheduled in (set by the admin): { daysAhead, days: [{ date, label, windows: [{ start, end, label }] }] }. */
export const getBookingSlots = () => api('/services/bookings/slots');
export async function listBookings(scope) {
  const d = await api(`/services/bookings${qs({ scope })}`);
  return (d?.bookings || []).map(mapBooking);
}
export const getBooking = async id => mapBooking(await api(`/services/bookings/${encodeURIComponent(id)}`));
/** What cancelling costs right now: { allowed, stage, charge (rupees), reason }. */
export const getCancelQuote = id => api(`/services/bookings/${encodeURIComponent(id)}/cancel-quote`);
/** `chargeAmount` must be the charge from the quote the customer was shown; if the price changed meanwhile nothing is cancelled and the error says so. */
export const cancelBooking = async (id, { reason, chargeAmount } = {}) => mapBooking(await api(`/services/bookings/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: { reason, chargeAmount } }));
/** Rate the professional once after a completed job. */
export const rateBooking = async (id, stars, comment) => mapBooking(await api(`/services/bookings/${encodeURIComponent(id)}/rating`, { method: 'POST', body: { stars, comment } }));

/** Where the professional is, only while they are coming: { visible, status, worker: { lat, lng, updatedAt, stale } | null, destination, distanceKm, etaMinutes }. */
export const getTracking = id => api(`/services/bookings/${encodeURIComponent(id)}/tracking`);

/** The customer's answer on extra work the professional added. Answers the booking as it is now. */
export const answerExtra = async (id, extraId, approve) =>
  mapBooking(await api(`/services/bookings/${encodeURIComponent(id)}/extras/${encodeURIComponent(extraId)}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: {} }));

// ---- paying for a finished job (online; cash is given to the professional, who marks it)
/** { key, orderId, amount (paise), currency }: what the Razorpay sheet needs. */
export const startOnlinePayment = id => api(`/services/bookings/${encodeURIComponent(id)}/pay/online`, { method: 'POST', body: {} });
/** `r` is what Razorpay answered: { razorpay_order_id, razorpay_payment_id, razorpay_signature }. The server checks it; the booking comes back paid. */
export const verifyOnlinePayment = async (id, r) => mapBooking(await api(`/services/bookings/${encodeURIComponent(id)}/pay/verify`, { method: 'POST', body: r }));
