import { PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMessaging, getToken, onMessage, onTokenRefresh, deleteToken, getInitialNotification, onNotificationOpenedApp } from '@react-native-firebase/messaging';
import { savePushToken, removePushToken } from '../api/restaurant';
import { getSession } from '../api/client';

/**
 * Firebase push for the signed-in restaurant. `start` asks for the notification permission (Android 13+), gives this
 * phone's token to the server, keeps it up to date when Firebase changes it, and calls `onMessage` for a push that
 * arrives while the app is open (a push that arrives with the app closed is shown by Android itself).
 * Returns a function that stops listening. Never throws: no push must never stop the app from working.
 */
let current = '';
let remover = removePushToken;

/** `account`: where this signed-in person's token is kept (the restaurant / store by default; a worker passes their own). */
export function startPush(onForegroundMessage, { save = savePushToken, remove = removePushToken } = {}) {
  remover = remove;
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
      if (token) { current = token; save(token).catch(() => {}); }
      stops.push(onTokenRefresh(m, t => { current = t; save(t).catch(() => {}); }));
      stops.push(onMessage(m, msg => onForegroundMessage?.(msg)));
    } catch { /* push is optional */ }
  })();
  return () => { live = false; stops.forEach(s => { try { s(); } catch { /* already stopped */ } }); };
}

/**
 * A notification the owner TAPPED (the app was in the background or closed): `fn(data)` gets the push's data once. The phone hands the
 * notification that last opened the app to every fresh start of the app's code, so the last id handled is kept (an old order must not
 * reopen). Returns the way to stop listening. Never throws.
 */
const OPENED_KEY = 'push:lastOpened';
export function onPushOpened(fn) {
  const once = async msg => {
    const id = String(msg?.messageId || msg?.sentTime || '');
    if (id) {
      try {
        if ((await AsyncStorage.getItem(OPENED_KEY)) === id) return;
        await AsyncStorage.setItem(OPENED_KEY, id);
      } catch { /* storage unavailable: act on it anyway */ }
    }
    fn(msg?.data || {});
  };
  try {
    const m = getMessaging();
    getInitialNotification(m).then(msg => { if (msg) once(msg); }).catch(() => {});
    return onNotificationOpenedApp(m, msg => { once(msg); });
  } catch {
    return () => {};
  }
}

/**
 * This phone's push token for the sign-in call, so a partner who is still waiting for (or was turned down by) the admin
 * gets the decision as a notification. '' when unavailable; never throws.
 * With nobody signed in here the phone first gets a NEW token: a copy it gave earlier and that no sign-out could take back (an
 * application's code check has no session; an account left without signing out) stops reaching it, so another account's
 * orders never ring for whoever signs in now.
 * Deleting and getting a token are two trips to Firebase (seconds on a slow network), so the work starts as soon as the code is
 * sent (`preparePushTokenForSignIn`) and the code check waits for it at most SIGN_IN_WAIT_MS: a late token is saved by
 * `startPush` after sign-in. The notification permission is not asked here (the permissions screen and `startPush` ask it):
 * a dialog here held the code check until it was answered.
 */
const SIGN_IN_WAIT_MS = 2000;
let prepared = null;
async function freshSignInToken() {
  try {
    const m = getMessaging();
    if (!getSession()) { try { await deleteToken(m); } catch { /* keeps the old one; the phone's ring guard still holds */ } }
    return (await getToken(m)) || '';
  } catch { return ''; }
}
/** Starts getting the sign-in token in the background (called when the code is sent). Safe to call more than once. */
export function preparePushTokenForSignIn() {
  if (!prepared) prepared = freshSignInToken();
  return prepared;
}
export async function pushTokenForSignIn() {
  const job = preparePushTokenForSignIn();
  let timer;
  const token = await Promise.race([job, new Promise(r => { timer = setTimeout(() => r(''), SIGN_IN_WAIT_MS); })]);
  clearTimeout(timer);
  prepared = null; // the next sign-in on this phone gets its own fresh token
  return token;
}

/**
 * On sign-out: this phone stops receiving this account's pushes. Call it BEFORE the session is cleared. `remove` is the account's own
 * remover (a worker passes theirs). The token is asked of the phone when push never started here (a pending account, a profile that did
 * not load, sign-out before the token came): the sign-in call already gave it to the server. The token is always deleted on the phone,
 * so even a copy the server keeps (another account, an old server) can no longer reach it. Returns the token (for the logout call) or ''.
 */
export async function stopPush(remove = remover) {
  let token = current;
  current = '';
  if (!token) { try { token = (await getToken(getMessaging())) || ''; } catch { token = ''; } }
  if (!token) return '';
  try { await remove(token); } catch { /* the logout call removes it too; the server drops dead tokens by itself */ }
  try { await deleteToken(getMessaging()); } catch { /* ignore */ }
  return token;
}
