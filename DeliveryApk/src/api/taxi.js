import { api, publicApi, saveSession, getSessions, hasSession } from './client';

/**
 * Rides and parcels: the driver's side of the taxi engine (`/taxi/drivers/...` and `/taxi/rides/...`). Every call goes out with the
 * 'taxi' session, which is a taxi / parcel driver account linked to the same phone number as the delivery account.
 */

/** Ask for the Rides & Parcels session using a delivery session (`from`). { linked, reason? }; the tokens are stored when granted. */
export async function linkTaxi(from) {
  if (!hasSession(from)) return { linked: false, reason: 'no_session' };
  const token = getSessions()[from].accessToken;
  const r = await publicApi('/taxi/drivers/auth/link-delivery', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  if (r?.linked && r.accessToken) await saveSession('taxi', r);
  return r || { linked: false };
}

export const fetchDriver = () => api('taxi', '/drivers/me');
export const goTaxiOnline = ({ lat, lng, accuracy }) => api('taxi', '/drivers/online', { method: 'PATCH', body: { lat, lng, ...(Number.isFinite(accuracy) ? { accuracy } : {}) } });
export const goTaxiOffline = () => api('taxi', '/drivers/offline', { method: 'PATCH' });

/** Offers made to this driver that are still open: { results: [offer] }. */
export const fetchOffers = () => api('taxi', '/rides/offers/pending');
export const acceptJob = id => api('taxi', `/rides/${id}/accept`, { method: 'POST' });
/** Bidding: ask for a higher price (one of the offer's `counterChoices`). The passenger then picks a driver. */
export const counterJob = (id, amount) => api('taxi', `/rides/${id}/counter`, { method: 'POST', body: { amount } });
export const rejectJob = id => api('taxi', `/rides/${id}/reject`, { method: 'POST' });

/**
 * Move the job on. `status`: 'arriving' (at the pickup) | 'started' (took the passenger / parcel: the PICKUP code) | 'arrived' (at the drop) |
 * 'completed' (a parcel needs the DELIVERY code the receiver gives). The server checks the codes; nothing money-like is sent.
 */
export const setJobStatus = (id, status, otp) => api('taxi', `/rides/${id}/status`, { method: 'PATCH', body: { status, ...(otp ? { otp: String(otp) } : {}) } });

/** The reasons a driver can pick when cancelling (set by the admin). [] when they cannot be loaded: the app then asks the plain question. */
export async function fetchCancelReasons() {
  try {
    const d = await api('taxi', '/cancel-reasons?userType=driver');
    return (d?.results || []).map(r => String(r.reason || '').trim()).filter(Boolean);
  } catch { return []; }
}

export const cancelJob = (id, reason) => api('taxi', `/rides/${id}/cancel`, { method: 'PATCH', body: { reason: reason || 'Cancelled by driver' } });

/** The job in progress, or null. */
export async function fetchActiveJob() {
  try { return await api('taxi', '/rides/active/me'); } catch (e) { if (e.status === 404) return null; throw e; }
}

export const sendJobLocation = ({ lat, lng, heading, accuracy, ageMs }) => api('taxi', '/rides/location', { method: 'PATCH', body: { lat, lng, ...(Number.isFinite(heading) ? { heading } : {}), ...(Number.isFinite(accuracy) ? { accuracy } : {}), ...(ageMs > 0 ? { ageMs: Math.round(ageMs) } : {}) } });
/** The token the background location service sends this driver's position with. */
export const locationToken = () => api('taxi', '/rides/location-token');
export const fetchJobHistory = (page = 1) => api('taxi', `/rides?limit=30&page=${page}`);

// ------------------------------------------------------------------------------------------------ taxi-only sign-in and sign-up
/** A driver signs in with a phone code. 404 = no such driver (the app then offers registration). */
export const taxiSendLoginOtp = phone => publicApi('/taxi/drivers/auth/send-otp', { method: 'POST', body: { phone } });
export async function taxiVerifyLogin(phone, otp) {
  const r = await publicApi('/taxi/drivers/auth/verify-otp', { method: 'POST', body: { phone, otp } });
  return r; // { accessToken, refreshToken, driver }
}
/** Registration, step by step (the same server flow as the web driver app). */
export const taxiStartSignup = phone => publicApi('/taxi/drivers/onboarding/send-otp', { method: 'POST', body: { phone } });
export const taxiVerifySignup = (registrationId, phone, otp) => publicApi('/taxi/drivers/onboarding/verify-otp', { method: 'POST', body: { registrationId, phone, otp } });
export const taxiSavePersonal = body => publicApi('/taxi/drivers/onboarding/personal', { method: 'PATCH', body });
export const taxiSaveVehicle = body => publicApi('/taxi/drivers/onboarding/vehicle', { method: 'PATCH', body });
export const taxiSaveDocuments = body => publicApi('/taxi/drivers/onboarding/documents', { method: 'PATCH', body });
export async function taxiCompleteSignup(body) {
  const r = await publicApi('/taxi/drivers/onboarding/complete', { method: 'POST', body });
  return r; // tokens: the driver is signed in and waits for approval
}
export const taxiDocumentTemplates = driverClass => publicApi(`/taxi/drivers/document-templates${driverClass ? `?driverClass=${encodeURIComponent(driverClass)}` : ''}`);
/** Cities we operate in and the vehicle types of one city (public reads the customer app also uses). */
export const taxiServiceLocations = () => publicApi('/taxi/drivers/service-locations');
export const taxiVehicleTypes = locationId => publicApi(`/taxi/types/${encodeURIComponent(locationId)}`);

// ------------------------------------------------------------------------------------------------ the driver's own account, money and history
export const updateTaxiProfile = body => api('taxi', '/drivers/me', { method: 'PATCH', body });
export const fetchTaxiWallet = () => api('taxi', '/drivers/wallet');
export const requestTaxiWithdrawal = (body, key) => api('taxi', '/drivers/wallet/withdrawals', { method: 'POST', body, headers: key ? { 'Idempotency-Key': key } : undefined });
export const cancelTaxiWithdrawal = id => api('taxi', `/drivers/wallet/withdrawals/${id}/cancel`, { method: 'PATCH' });
export const uploadTaxiDocument = (key, body) => api('taxi', `/drivers/documents/${encodeURIComponent(key)}`, { method: 'PATCH', body });
export const fetchTaxiHistory = (page = 1, status = '') => api('taxi', `/rides?limit=20&page=${page}${status ? `&status=${status}` : ''}`);
export const fetchTaxiRide = id => api('taxi', `/rides/${id}`);
export const fetchTaxiNotifications = () => api('taxi', '/drivers/notifications');
export const deleteTaxiNotification = id => api('taxi', `/drivers/notifications/${id}`, { method: 'DELETE' });
export const clearTaxiNotifications = () => api('taxi', '/drivers/notifications', { method: 'DELETE' });
export const fetchTaxiTickets = () => api('taxi', '/support/tickets/my?limit=50');
export const fetchTaxiTicket = code => api('taxi', `/support/tickets/${encodeURIComponent(code)}`);
export const createTaxiTicket = body => api('taxi', '/support/tickets', { method: 'POST', body });
export const replyTaxiTicket = (code, message) => api('taxi', `/support/tickets/${encodeURIComponent(code)}/reply`, { method: 'POST', body: { message } });
