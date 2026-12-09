import { publicApi } from './client';

// Grocery (Quick Commerce store) partner sign-up. The "onboarding token" only opens the application endpoints.
const TYPE = 'store';
const withToken = token => ({ 'x-onboarding-token': token });

export const requestOtp = phone => publicApi('/qc/partner/request-otp', { method: 'POST', body: { phone, type: TYPE } });

// `fcmToken`: this phone's push address, so the admin's decision on an application reaches it (kept for a waiting or turned-down store too)
export const verifyOtp = (phone, otp, fcmToken = '') =>
  publicApi('/qc/partner/verify-otp', { method: 'POST', body: { phone, otp, type: TYPE, platform: 'mobile', ...(fcmToken ? { fcmToken } : {}) } });

export const submitApplication = (token, body) =>
  publicApi('/qc/partner/application', { method: 'POST', body, headers: withToken(token) });

/** One photo or document -> its stored link. `kind` decides private (pan, gst, fssai) or public storage. */
export const uploadFile = async (token, kind, asset) => {
  const fd = new FormData();
  fd.append('kind', kind);
  fd.append('file', { uri: asset.uri, name: asset.fileName || `${kind}.jpg`, type: asset.type || 'image/jpeg' });
  const d = await publicApi('/qc/partner/upload', { method: 'POST', body: fd, form: true, headers: withToken(token) });
  return d.url;
};
