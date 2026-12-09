import { api, publicApi, verticalPublic, saveSession, clearSessions, getSessions, hasSession, logoutPathOf } from './client';
import { pushTokenForSignIn } from '../utils/push';

/**
 * Sign-in is by phone code on ONE business first (food), then the other business is linked with no second code.
 * `verifyOtp` answers one of:
 *   { needsRegistration, phone }                 unknown number -> sign-up form
 *   { pendingApproval, isRejected, ... }         waiting for / turned away by the admin
 *   { accessToken, refreshToken, user }          signed in
 * The same phone may be approved in food, in QC, or both; each approved one becomes a session.
 */
export const requestOtp = (phone, vertical = 'food') => verticalPublic(vertical, '/auth/delivery/request-otp', { method: 'POST', body: { phone } });

export async function verifyOtp(phone, otp, vertical = 'food') {
  const fcmToken = await pushTokenForSignIn();
  return verticalPublic(vertical, '/auth/delivery/verify-otp', { method: 'POST', body: { phone, otp, ...(fcmToken ? { fcmToken } : {}) } });
}

/** Ask `target` for a session using the session we hold for `from` (same phone, approved there). Stores it when granted. { linked, reason? } */
export async function linkSession(from, target) {
  if (!hasSession(from)) return { linked: false, reason: 'no_session' };
  const token = getSessions()[from].accessToken;
  const r = await verticalPublic(target, '/auth/delivery/link', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  if (r?.linked && r.accessToken) await saveSession(target, r);
  return r || { linked: false };
}

export const fetchMe = vertical => api(vertical, '/auth/me');

/** Ends every session on its server; `fcmToken` (this phone's push token) is dropped from the account there too. */
export async function logoutRemote(fcmToken = '') {
  const s = getSessions();
  await Promise.all(Object.keys(s).map(v => publicApi(logoutPathOf(v), { method: 'POST', body: { refreshToken: s[v]?.refreshToken, ...(fcmToken ? { fcmToken } : {}) } }).catch(() => {})));
}
export { clearSessions };
