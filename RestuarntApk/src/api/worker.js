import { api, publicApi } from './client';

/*
 * Home-services WORKER (a person who goes to the customer's address). Own account, own endpoints: /services/worker/...
 * Sign-up needs the phone code first; an application waits for the admin. Plan: Backend-v2/docs/services-vertical-plan.md.
 */
const BASE = '/services/worker';

// ---- before sign-in
export const requestOtp = phone => publicApi(`${BASE}/auth/request-otp`, { method: 'POST', body: { phone } });
export const verifyOtp = (phone, otp, fcmToken) =>
  publicApi(`${BASE}/auth/verify-otp`, { method: 'POST', body: { phone, otp, ...(fcmToken ? { fcmToken } : {}) } });
/** { documents: [{ key, label, required }], categories: [{ id, name, services: [{ id, name, price, durationMinutes }] }] } */
let configCache = null;
let configPending = null;
export const onboardingConfig = () => {
  configPending = publicApi(`${BASE}/onboarding/config`).then(c => { configCache = c; return c; }).finally(() => { configPending = null; });
  return configPending;
};
/** The last config that came back (null before the first one): the sign-up form opens with it at once and refreshes it in the background. */
export const peekOnboardingConfig = () => configCache;
/** Start loading the config now (the worker's sign-in screen does this), so it is already here when the form opens. */
export const prefetchOnboardingConfig = () => { if (!configCache && !configPending) onboardingConfig().catch(() => {}); };
export const logoutRemote = (refreshToken, fcmToken = '') => publicApi(`${BASE}/auth/logout`, { method: 'POST', body: { refreshToken, ...(fcmToken ? { fcmToken } : {}) } });

/** One picked photo -> a multipart part. */
const part = (name, a) => ({ uri: a.uri, name: a.fileName || `${name}.jpg`, type: a.type || 'image/jpeg' });

/**
 * `values`: { name, email, address, city, serviceIds: [], phone? } ; `photos`: { profilePhoto, doc_<key> } (assets picked just now).
 * Used for the first sign-up (register) and for sending a turned-away application again (reverify).
 */
export const buildForm = (values, photos) => {
  const fd = new FormData();
  Object.entries(values).forEach(([k, v]) => {
    if (v === undefined || v === null || v === '') return;
    fd.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v));
  });
  // a photo already saved on the server (sign-up draft) goes as its reference, not the file again
  Object.entries(photos).forEach(([k, a]) => { if (a?.ref) fd.append(k, a.ref); else if (a?.uri) fd.append(k, part(k, a)); });
  return fd;
};
export const register = form => publicApi(`${BASE}/register`, { method: 'POST', body: form, form: true });
export const reverify = form => publicApi(`${BASE}/reverify`, { method: 'POST', body: form, form: true });

// ---- signed in
export const getMe = () => api(`${BASE}/me`);
export const updateMe = form => api(`${BASE}/me`, { method: 'PATCH', body: form, form: true });
export const setServices = serviceIds => api(`${BASE}/me/services`, { method: 'PUT', body: { serviceIds } });
export const deleteMe = () => api(`${BASE}/me`, { method: 'DELETE' });

// ---- this phone's push token (job requests ring it)
export const savePushToken = token => api(`${BASE}/fcm-token`, { method: 'POST', body: { token } });
export const removePushToken = token => api(`${BASE}/fcm-token`, { method: 'DELETE', body: { token } });

// ---- going online and jobs (slice 4)
/** Online needs a place (nearest-first needs it): { online: true, lat, lng }; offline needs none. */
export const setOnline = (online, at) => api(`${BASE}/online`, { method: 'POST', body: online ? { online: true, lat: at.lat, lng: at.lng, ...(Number.isFinite(at.accuracy) ? { accuracy: at.accuracy } : {}) } : { online: false } });
export const sendLocation = at => api(`${BASE}/location`, { method: 'POST', body: { lat: at.lat, lng: at.lng, ...(Number.isFinite(at.accuracy) ? { accuracy: at.accuracy } : {}) } });
/** The token the background location service sends this worker's position with. */
export const locationToken = () => api(`${BASE}/location-token`);
/** { online, requests: [job] }: the jobs asked of this worker right now. Also marks the worker as seen. */
export const jobRequests = () => api(`${BASE}/jobs/requests`);
export const acceptJob = id => api(`${BASE}/jobs/${encodeURIComponent(id)}/accept`, { method: 'POST', body: {} });
export const declineJob = id => api(`${BASE}/jobs/${encodeURIComponent(id)}/decline`, { method: 'POST', body: {} });
/** { jobs: [job] }: scope 'upcoming' (accepted, not finished) or 'past'. */
export const myJobs = (scope = 'upcoming') => api(`${BASE}/jobs?scope=${scope}`);

// ---- doing a job (slice 5): each call answers the job as it is now
const job = (id, step) => `${BASE}/jobs/${encodeURIComponent(id)}/${step}`;
export const onTheWay = id => api(job(id, 'on-the-way'), { method: 'POST', body: {} });
export const arrived = id => api(job(id, 'arrived'), { method: 'POST', body: {} });
/** `code`: the 4-digit START code the customer sees in their app. */
export const startWork = (id, code) => api(job(id, 'start'), { method: 'POST', body: { code } });
export const addExtra = (id, title, amount) => api(job(id, 'extras'), { method: 'POST', body: { title, amount } });
export const withdrawExtra = (id, extraId) => api(`${job(id, 'extras')}/${encodeURIComponent(extraId)}`, { method: 'DELETE' });
export const workDone = id => api(job(id, 'work-done'), { method: 'POST', body: {} });
/** `code`: the 4-digit COMPLETION code the customer sees once the work is done. */
export const completeJob = (id, code) => api(job(id, 'complete'), { method: 'POST', body: { code } });

// ---- money (slice 7)
/** The customer paid you in cash for a finished job. */
export const cashCollected = id => api(`${BASE}/jobs/${encodeURIComponent(id)}/cash-collected`, { method: 'POST', body: {} });
/** { balance, due, cashLimit, overLimit, withdrawable, minWithdrawal, bank, transactions, payouts } (rupees) */
export const getWallet = () => api(`${BASE}/wallet`);
export const saveBank = body => api(`${BASE}/bank`, { method: 'PUT', body });
export const withdraw = amount => api(`${BASE}/withdrawals`, { method: 'POST', body: { amount } });

// ---- giving a job back (slice 8): before the work starts; the job goes to another worker
export const cancelJob = (id, reason) => api(`${BASE}/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: { reason } });

// ---- support tickets (home-services team): the worker's own, /services/worker/support
// A ticket: { id, number, category, subject, status: open|in_progress|closed, bookingNumber, lastBy, lastAt, messages | preview }
export const newRequestKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
/** `key` makes a retry of the same tap the same request (the server also makes one ticket of a double tap). */
export const createTicket = ({ category, subject, message, bookingId, attachments = [] }, key = newRequestKey()) =>
  api(`${BASE}/support/tickets`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: { category, subject, message, attachments, ...(bookingId ? { bookingId } : {}) } });
export const myTickets = () => api(`${BASE}/support/tickets`);
export const getTicket = id => api(`${BASE}/support/tickets/${encodeURIComponent(id)}`);
/** `attachments` are photo addresses from uploadSupportPhoto (up to 3); a reply may be only photos. */
export const replyTicket = (id, text, attachments = []) => api(`${BASE}/support/tickets/${encodeURIComponent(id)}/reply`, { method: 'POST', body: { text, attachments } });
/** `asset` is { uri, type, fileName } from the picker. Returns the saved photo address. */
export const uploadSupportPhoto = async asset => {
  const fd = new FormData();
  fd.append('file', part('support', asset));
  fd.append('folder', 'support');
  const d = await api('/uploads/image', { method: 'POST', body: fd, form: true });
  return d.url;
};
