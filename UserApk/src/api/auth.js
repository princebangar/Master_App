import { api, publicApi, saveSession, getSession } from './client';

export const requestOtp = phone => publicApi('/auth/unified/request-otp', { method: 'POST', body: { phone } });

/** Verifies the code and starts the session. A new number creates the account (name is saved when given). */
export async function verifyOtp({ phone, otp, name, ref }) {
  // the phone's push address goes along so order and ride updates reach this phone (skipped where push does not exist, e.g. tests)
  let fcmToken = '';
  try {
    fcmToken = await require('../utils/push').getPushToken();
  } catch (_) {
    fcmToken = '';
  }
  const d = await publicApi('/auth/unified/verify-otp', {
    method: 'POST',
    body: { phone, otp, name: name || undefined, ref: ref || undefined, fcmToken: fcmToken || undefined, platform: 'mobile' },
  });
  await saveSession(d);
  return d; // { accessToken, refreshToken, user, isNewUser, needsNamePrompt }
}

export const fetchMe = () => api('/food/auth/me');

export async function logout() {
  const rt = getSession()?.refreshToken;
  try {
    if (rt) await publicApi('/food/auth/logout', { method: 'POST', body: { refreshToken: rt } });
  } catch (_) {
    /* the device forgets the session either way */
  }
  await saveSession(null);
}
