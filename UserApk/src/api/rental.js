import { api, publicApi, newIdempotencyKey } from './client';

/**
 * Self-drive rental (/taxi/rental). The server owns the prices, the advance, the status and the final charge; these only ask and show.
 */
const qs = o => {
  const p = Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? `?${p.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}` : '';
};

/** The vehicles that can be rented, with their packages, advance terms and the stores they are collected from (nearest first when a position is given). */
export async function listRentalVehicles(point) {
  const d = await publicApi(`/taxi/rental/vehicles${qs({ lat: point?.lat, lng: point?.lng })}`);
  return d?.results || [];
}

/** One document photo (the driving licence or the Aadhaar card). `file` is { uri, type, fileName } from the picker. Returns the key to send with the booking. */
export async function uploadRentalKyc(kind, file) {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', { uri: file.uri, type: file.type || 'image/jpeg', name: file.fileName || `${kind}.jpg` });
  const d = await api('/taxi/rental/kyc', { method: 'POST', body: form });
  return d?.key || '';
}

/** Books a rental. `key` makes a retry of the same tap return the same booking. */
export async function bookRental({ vehicleTypeId, packageId, serviceStoreId, pickupDateTime, returnDateTime, paymentMethod, kyc }, key = newIdempotencyKey()) {
  return api('/taxi/rental/bookings', { method: 'POST', headers: { 'Idempotency-Key': key }, body: { vehicleTypeId, packageId, serviceStoreId, pickupDateTime, returnDateTime, paymentMethod, kyc } });
}

export async function listMyRentals() {
  const d = await api('/taxi/rental/bookings');
  return d?.results || [];
}
export async function activeRental() {
  const d = await api('/taxi/rental/bookings/active');
  return d?.booking || null;
}
export const getRental = id => api(`/taxi/rental/bookings/${id}`);
/** Cancels before the vehicle goes out. Returns the booking; `refundedAmount` and `cancellationFee` say what came back and what was kept. */
export const cancelRental = (id, reason = '') => api(`/taxi/rental/bookings/${id}/cancel`, { method: 'POST', body: { reason } });
/** The customer says they are done. Returns the booking with an `estimate` of the charge so far (the store's final figure may differ). */
export const endRental = id => api(`/taxi/rental/bookings/${id}/end`, { method: 'POST', body: {} });
/** The phone says where the vehicle is (only while it is out). */
export const sendRentalLocation = (id, { lat, lng, heading, speed }) => api(`/taxi/rental/bookings/${id}/location`, { method: 'POST', body: { lat, lng, ...(Number.isFinite(heading) ? { heading } : {}), ...(Number.isFinite(speed) ? { speed } : {}) } });

/** "I need something else" (a longer rental, a bigger vehicle, a group): the admin answers with a quote. */
export const createRentalQuote = body => api('/taxi/rental/quote-requests', { method: 'POST', body });
/** My quote requests, newest first, with what the admin answered. */
export async function listMyRentalQuotes() {
  const d = await api('/taxi/rental/quote-requests');
  return d?.results || [];
}

/** A fresh Razorpay checkout for a booking whose online advance is still unpaid. The booking comes back with `checkout` inside. */
export const payRentalAdvance = id => api(`/taxi/rental/bookings/${id}/pay`, { method: 'POST', body: {} });
/** The app's "I paid": the server checks it with Razorpay before it counts. */
export const verifyRentalAdvance = (id, r) => api(`/taxi/rental/bookings/${id}/verify-payment`, {
  method: 'POST',
  body: { razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature },
});
