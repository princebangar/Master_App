import { api, sessionVerticals, hasSession } from './client';
import { API_URL } from '../config';

/**
 * Rental store staff (/taxi/rental/staff). Any signed-in partner session works (Food, QC or Rides & Parcels): the server finds the person
 * by phone number and checks that a store lists it. The server owns every status and every charge; these only ask and send.
 */
const session = () => (hasSession('taxi') ? 'taxi' : sessionVerticals()[0] || 'taxi');
const call = (path, opts = {}) => api(session(), `/taxi/rental/staff${path}`, { noPrefix: true, ...opts });
const qs = o => {
  const p = Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? `?${p.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}` : '';
};

/** { isStaff, name, stores: [{ id, name, address }] }. Never throws: someone who is not staff simply gets isStaff false. */
export async function fetchStaffMe() {
  try { return (await call('/me')) || { isStaff: false, stores: [] }; } catch { return { isStaff: false, stores: [] }; }
}
export async function fetchStoreBookings(storeId, status) {
  const d = await call(`/bookings${qs({ storeId, status })}`);
  return d?.results || [];
}
/** The server may hand out a document link without its host (when it has no public address set): make it one the phone can open. */
const origin = API_URL.replace(/\/api\/v\d+\/?$/, '');
const absolute = u => (u && u.startsWith('/') ? `${origin}${u}` : u);
const withLinks = b => {
  const d = b?.kycDocuments;
  if (!d) return b;
  return { ...b, kycDocuments: { drivingLicense: { ...d.drivingLicense, imageUrl: absolute(d.drivingLicense?.imageUrl) }, aadhaarCard: { ...d.aadhaarCard, imageUrl: absolute(d.aadhaarCard?.imageUrl) } } };
};
export const fetchStoreBooking = async (id, storeId) => withLinks(await call(`/bookings/${id}${qs({ storeId })}`));
/** What the return would come to with this meter reading: { total, advancePaid, due, extraKm, ... }. Nothing is saved. */
export const previewReturn = (id, storeId, meterReading) => call(`/bookings/${id}/return-preview${qs({ storeId, meterReading })}`);
export const confirmBooking = async (id, storeId) => withLinks(await call(`/bookings/${id}/confirm`, { method: 'POST', body: { storeId } }));
export const cancelBookingAtStore = async (id, storeId, reason) => withLinks(await call(`/bookings/${id}/cancel`, { method: 'POST', body: { storeId, reason } }));

const formOf = (fields, photos) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') f.append(k, String(v)); });
  (photos || []).forEach(p => f.append('photos', { uri: p.uri, name: p.name || 'photo.jpg', type: p.type || 'image/jpeg' }));
  return f;
};
/** The vehicle goes out: its registration, the meter, the fuel and photos of it. */
export const handoverBooking = async (id, fields, photos) => withLinks(await call(`/bookings/${id}/handover`, { method: 'POST', form: true, body: formOf(fields, photos) }));
/** The vehicle comes back: the meter, the fuel, photos, and the money taken at the counter. Returns the booking: finalCharge, amountDue and finalBreakdown say what it came to. */
export async function returnBooking(id, fields, photos) {
  return withLinks(await call(`/bookings/${id}/return`, { method: 'POST', form: true, body: formOf(fields, photos) }));
}
