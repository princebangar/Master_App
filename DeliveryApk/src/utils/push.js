import { PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMessaging, getToken, onMessage, onTokenRefresh, deleteToken, getInitialNotification, onNotificationOpenedApp } from '@react-native-firebase/messaging';
import { sessionVerticals, api, hasSession } from '../api/client';

/**
 * Firebase push for the signed-in rider: new delivery requests and admin notices. `startPush` asks for the permission
 * (Android 13+), gives this phone's token to every business the rider is signed in to, keeps it fresh, and calls
 * `onForegroundMessage` for a push that arrives while the app is open. Never throws: no push must never stop the app.
 */
let current = '';
// Push devices live at /fcm-tokens (food) and /qc/fcm-tokens (QC): outside the per-business prefix.
const fcm = (v, tail) => `${v === 'qc' ? '/qc' : ''}/fcm-tokens/${tail}`;
const save = token => Promise.all(sessionVerticals().map(v => api(v, fcm(v, 'mobile/save'), { method: 'POST', body: { token }, noPrefix: true }).catch(() => {})));
const remove = token => Promise.all(sessionVerticals().map(v => api(v, fcm(v, 'remove'), { method: 'DELETE', body: { token }, noPrefix: true }).catch(() => {})));

export function startPush(onForegroundMessage) {
  const stops = [];
  let live = true;
  (async () => {
    try {
      if (Platform.OS === 'android' && Platform.Version >= 33) {
        const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        if (r !== PermissionsAndroid.RESULTS.GRANTED) return;
      }
      const m = getMessaging();
      const token = await getToken(m);
      if (!live) return;
      if (token) { current = token; save(token); }
      stops.push(onTokenRefresh(m, t => { current = t; save(t); }));
      stops.push(onMessage(m, msg => onForegroundMessage?.(msg)));
    } catch { /* push is optional */ }
  })();
  return () => { live = false; stops.forEach(s => { try { s(); } catch { /* stopped */ } }); };
}

/** `fn(data)` for a notification the rider tapped (the one that opened the app, and each later one). Returns the way to stop. Never throws. */
// A tapped notification is acted on once: the phone keeps handing the one that last opened the app to every fresh start of the app's code
// (a reinstall, the app swiped away and opened from a request card), which would open an old chat again. The last one handled is kept.
const OPENED_KEY = 'push:lastOpened';
const once = async (msg, fn) => {
  const id = String(msg?.messageId || msg?.sentTime || '');
  if (!id) return fn(msg?.data || {});
  try {
    if ((await AsyncStorage.getItem(OPENED_KEY)) === id) return undefined;
    await AsyncStorage.setItem(OPENED_KEY, id);
  } catch { /* storage unavailable: act on it anyway */ }
  return fn(msg?.data || {});
};
export function onPushOpened(fn) {
  try {
    const m = getMessaging();
    getInitialNotification(m).then(msg => msg && once(msg, fn)).catch(() => {});
    return onNotificationOpenedApp(m, msg => once(msg, fn));
  } catch { return () => {}; }
}

/** Give this phone's token to the Rides & Parcels (taxi driver) account too: ride requests are pushed to it, not to the delivery account. Never throws. */
export async function registerTaxiPush() {
  try {
    if (!hasSession('taxi')) return;
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      if (r !== PermissionsAndroid.RESULTS.GRANTED) return;
    }
    const token = (await getToken(getMessaging())) || '';
    if (token) await api('taxi', '/drivers/fcm-token', { method: 'POST', body: { token, platform: 'android' } });
  } catch { /* push is optional */ }
}

/**
 * The phone's push token for the sign-in call (so a rider waiting for approval hears the decision). '' when unavailable.
 * With nobody signed in here the phone first gets a NEW token: a copy it gave earlier and that no sign-out could take back (an
 * application's code check has no session; an account left without signing out) stops reaching it, so another rider's requests
 * never ring for whoever signs in now. A second business linked during the same sign-in keeps the token (a session exists by then).
 */
export async function pushTokenForSignIn() {
  try {
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      if (r !== PermissionsAndroid.RESULTS.GRANTED) return '';
    }
    const m = getMessaging();
    if (!sessionVerticals().length && !hasSession('taxi')) { try { await deleteToken(m); } catch { /* keeps the old one; the phone's ring guard still holds */ } }
    return (await getToken(m)) || '';
  } catch { return ''; }
}

/**
 * On sign-out, BEFORE the sessions are cleared: this phone stops receiving this rider's pushes, from every business it was given to
 * (food, QC and Rides & Parcels). The token is asked of the phone when push never started here (the sign-in call already gave it to the
 * server). It is always deleted on the phone, so even a copy the server keeps can no longer reach it. Returns the token (for the logout call).
 */
export async function stopPush() {
  let token = current; current = '';
  if (!token) { try { token = (await getToken(getMessaging())) || ''; } catch { token = ''; } }
  if (!token) return '';
  try { await remove(token); } catch { /* the logout call removes it too; the server drops dead tokens itself */ }
  if (hasSession('taxi')) { try { await api('taxi', '/drivers/fcm-token', { method: 'DELETE', body: { token } }); } catch { /* an older server: the phone's delete below still stops it */ } }
  try { await deleteToken(getMessaging()); } catch { /* ignore */ }
  return token;
}
