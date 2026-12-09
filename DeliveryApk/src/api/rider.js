import { api, publicApi, verticalPublic } from './client';
import { entryVertical } from '../utils/features';

/**
 * Everything the signed-in rider does, per business. The first argument is always the vertical ('food' | 'qc'): the same call
 * is made to /food/delivery/... or /qc/delivery/... with that business's token.
 */
const D = '/delivery';
const qs = o => {
  const e = Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return e.length ? `?${e.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
};

// ---- duty and orders
/** The token the background location service sends this account's position with. */
export const locationToken = v => api(v, `${D}/location-token`);
export const setAvailability = (v, body) => api(v, `${D}/availability`, { method: 'PATCH', body }); // { status:'online'|'offline', latitude, longitude }
export const fetchAvailable = (v, q) => api(v, `${D}/orders/available${qs(q)}`); // { orders, meta }
export const fetchCurrent = v => api(v, `${D}/orders/current`); // { order }
export const fetchOrder = (v, id) => api(v, `${D}/orders/${id}`); // { order }
export const acceptOrder = (v, id) => api(v, `${D}/orders/${id}/accept`, { method: 'PATCH' });
export const rejectOrder = (v, id, reason) => api(v, `${D}/orders/${id}/reject`, { method: 'PATCH', body: { reason } });
export const reachedPickup = (v, id) => api(v, `${D}/orders/${id}/reached-pickup`, { method: 'PATCH' });
export const confirmPickup = (v, id, body) => api(v, `${D}/orders/${id}/confirm-pickup`, { method: 'PATCH', body }); // { confirmedOrderId, latitude, longitude, billImageUrl }
export const reachedDrop = (v, id) => api(v, `${D}/orders/${id}/reached-drop`, { method: 'PATCH' });
export const verifyDropOtp = (v, id, otp) => api(v, `${D}/orders/${id}/verify-drop-otp`, { method: 'POST', body: { otp } });
export const completeOrder = (v, id, body) => api(v, `${D}/orders/${id}/complete`, { method: 'PATCH', body });
export const collectCash = (v, id) => api(v, `${D}/orders/${id}/collect/cash`, { method: 'POST' });
export const collectQr = (v, id) => api(v, `${D}/orders/${id}/collect/qr`, { method: 'POST', body: {} });
export const paymentStatus = (v, id) => api(v, `${D}/orders/${id}/payment-status`);
export const uploadBillPhoto = (v, id, form) => api(v, `${D}/orders/${id}/bill-photo`, { method: 'POST', body: form, form: true });
export const fetchRoute = (v, id, q) => api(v, `${D}/orders/${id}/route${qs(q)}`);
export const rateCustomer = (v, id, body) => api(v, `${D}/orders/${id}/rate-customer`, { method: 'PATCH', body }); // { rating, comment }
export const requestReassign = (v, body) => api(v, `${D}/order-emergency-requests`, { method: 'POST', body });

// ---- money
export const fetchWallet = (v, q) => api(v, `${D}/wallet${qs(q)}`);
export const fetchEarnings = (v, period) => api(v, `${D}/earnings${qs({ period })}`);
export const fetchTrips = (v, q) => api(v, `${D}/trip-history${qs(q)}`); // { trips, meta }; q.status = completed|cancelled|all
export const fetchPocket = (v, q) => api(v, `${D}/pocket-details${qs(q)}`);
export const fetchCashLimit = v => api(v, `${D}/cash-limit`);
export const fetchIncentive = v => api(v, `${D}/incentives/current`); // the ladder running now, or null
// Admin offers "deliver N orders between these dates, earn Rs X": { offers: [{ id, title, description, targetAmount, targetOrders, currentOrders, progress, validTill, achieved, rewardStatus }] }
export const fetchEarningOffers = v => api(v, `${D}/earning-addons/active`);
export const withdraw = (v, amount, key) => api(v, `${D}/wallet/withdraw`, { method: 'POST', body: { amount }, headers: key ? { 'Idempotency-Key': key } : undefined });

// ---- account
export const fetchProfile = v => api(v, `${D}/profile`); // { profile }
export const updateProfile = (v, form) => api(v, `${D}/profile`, { method: 'PATCH', body: form, form: true });
export const updateBank = (v, form) => api(v, `${D}/profile/bank-details`, { method: 'PATCH', body: form, form: true });
export const deleteAccount = v => api(v, `${D}/profile/account`, { method: 'DELETE' });
export const fetchReferral = v => api(v, `${D}/referrals/stats`);
export const fetchTickets = (v, q) => api(v, `${D}/support-tickets${qs(q)}`);
export const createTicket = (v, body) => api(v, `${D}/support-tickets`, { method: 'POST', body });
export const fetchTicket = (v, id) => api(v, `${D}/support-tickets/${id}`);
export const fetchEmergency = v => api(v, `${D}/emergency-help`);

// ---- notifications inbox (one per business)
export const fetchInbox = (v, q) => api(v, `/notifications/inbox${qs(q)}`);
export const readAllInbox = v => api(v, '/notifications/inbox/read-all', { method: 'PATCH' });
export const readInbox = (v, id) => api(v, `/notifications/${id}/read`, { method: 'PATCH' });
export const clearInbox = v => api(v, '/notifications/inbox/all', { method: 'DELETE' });

// ---- before sign-in: sign-up form data and public texts
export const fetchOnboardingOptions = () => verticalPublic(entryVertical(), '/delivery/onboarding/options');
export const fetchOnboardingRequirements = (driverClass, intents) => verticalPublic(entryVertical(), `/delivery/onboarding/requirements${qs({ driverClass, intents: (intents || []).join(',') })}`);
export const checkVehicle = number => verticalPublic(entryVertical(), `/delivery/check-vehicle/${encodeURIComponent(number)}`);
export const registerRider = form => verticalPublic(entryVertical(), '/delivery/register', { method: 'POST', body: form, form: true });
export const reverifyRider = form => verticalPublic(entryVertical(), '/delivery/reverify', { method: 'POST', body: form, form: true });
export const fetchAppConfig = () => publicApi('/partner-app/delivery-config');
/** Which policy pages have text. Older servers have no delivery-config yet: their partner-app config lists the same pages. */
export const fetchLegalFlags = () => fetchAppConfig().catch(e => (e?.status === 404 ? publicApi('/partner-app/config') : Promise.reject(e)));
export const fetchLegal = kind => publicApi(`/partner-app/legal/${kind}`);

// ---- Quick Commerce return pickups (QC riders only): collect returned items from the customer, drop them at the store
export const fetchReturnPickups = () => api('qc', `${D}/returns/available`); // { returns }
export const fetchCurrentReturn = () => api('qc', `${D}/returns/current`); // { return }
export const acceptReturn = id => api('qc', `${D}/returns/${id}/accept`, { method: 'PATCH' });
export const declineReturn = id => api('qc', `${D}/returns/${id}/reject`, { method: 'PATCH' });
export const pickupReturn = (id, otp) => api('qc', `${D}/returns/${id}/pickup`, { method: 'PATCH', body: { otp } });
export const dropReturn = id => api('qc', `${D}/returns/${id}/drop`, { method: 'PATCH' });
