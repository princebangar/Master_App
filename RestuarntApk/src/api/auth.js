import { api, publicApi } from './client';
import { pushTokenForSignIn } from '../utils/push';

export const requestOtp = phone =>
  publicApi('/food/auth/restaurant/request-otp', { method: 'POST', body: { phone } });

export const verifyOtp = async (phone, otp) => {
  const fcmToken = await pushTokenForSignIn();
  return publicApi('/food/auth/restaurant/verify-otp', { method: 'POST', body: { phone, otp, platform: 'mobile', ...(fcmToken ? { fcmToken } : {}) } });
};

export const fetchMe = () => api('/food/auth/me');

/** Ends the session on the server and drops this phone's push token from the account. `business` is said outright: the session is already cleared here. */
export const logoutRemote = (refreshToken, fcmToken = '', business = 'food') =>
  publicApi(`/${business === 'qc' ? 'qc' : 'food'}/auth/logout`, { method: 'POST', body: { refreshToken, ...(fcmToken ? { fcmToken } : {}) } });

export const fetchZones = () => publicApi('/food/zones/public');

// A restaurant the admin turned down cannot sign in. The one-time code gives a short-lived token (not a session) that opens just these two calls:
// see the application's documents and the reason, and send them again.
const withToken = token => ({ 'x-onboarding-token': token });
export const fetchApplicantDocuments = token =>
  publicApi('/food/restaurant/applicant/documents', { headers: withToken(token) }); // { restaurantName, status, rejectionReason, values }
export const sendApplicantDocuments = (token, form) =>
  publicApi('/food/restaurant/applicant/documents', { method: 'PUT', body: form, form: true, headers: withToken(token) }); // { restaurant, status: 'pending' }

export const registerRestaurant = form =>
  publicApi('/food/restaurant/register', { method: 'POST', body: form, form: true });
