import { PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getMessaging,
  onMessage,
  setBackgroundMessageHandler,
  subscribeToTopic,
  getToken,
  onTokenRefresh,
  getInitialNotification,
  onNotificationOpenedApp,
} from '@react-native-firebase/messaging';
import { locationAskSettled, onHomeReady } from './startup';
import { api, getSession } from '../api/client';

/**
 * Push notifications (Firebase Cloud Messaging).
 *
 * Every install subscribes to USER_TOPIC, signed in or not; the admin's broadcast to
 * "Customers" or "All" is sent to that topic (Backend-v2 core/notifications/push.js).
 * While the app is closed or in the background Android shows the notification itself;
 * while it is open we show it as an alert.
 */
export const USER_TOPIC = 'all-users';

/** Called once from index.js, before the app registers. */
export function registerBackgroundHandler() {
  // The notification payload is shown by the system; nothing else to do here.
  setBackgroundMessageHandler(getMessaging(), async () => {});
}

async function askPermission() {
  // Android 13+ needs the runtime permission; older versions grant it at install.
  if (Platform.OS === 'android' && Platform.Version >= 33) {
    const r = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    );
    return r === PermissionsAndroid.RESULTS.GRANTED;
  }
  return true;
}

/** Ask for permission, join the topic, and show messages that arrive while the app is open. Returns the unsubscribe. */
// A push that arrives while the app is open is shown by the app itself (a themed toast, set from App.js), never by the system dialog.
let onForeground = null;
export const setForegroundPushHandler = fn => { onForeground = fn; };

// The notification question waits until Home has drawn and the location question (if open) is answered. Asked at launch, its system
// dialog paused the app over the splash: Home was not even mounted until the customer answered it (measured 30 Nov: 7.6 s).
// The pause is counted after the location answer, so Home has its lists before the next dialog covers it.
const ASK_AFTER_HOME_MS = 3000;
const ASK_AT_LATEST_MS = 12000; // Home never reported ready (a screen opened from a notification): ask anyway

export function startPush() {
  const messaging = getMessaging();
  let asked = false;
  const ask = () => {
    if (asked) return;
    asked = true;
    locationAskSettled()
      .then(() => new Promise(r => { afterHome = setTimeout(r, ASK_AFTER_HOME_MS); }))
      .then(locationAskSettled)
      .then(askPermission)
      // Subscribing is safe to repeat; offline it fails and the next launch tries again.
      .then(() => subscribeToTopic(messaging, USER_TOPIC))
      .catch(() => {})
      // The token was only sent at sign-in: a customer signed in before a token change (a new Firebase project, an app
      // update, Firebase rotating it) got no order pushes. Give it to the server on every launch (the server keeps one copy).
      .then(() => saveToken())
      .catch(() => {});
  };
  let afterHome = null;
  // a moment after Home draws, so its location question (asked from an effect) is already open and is waited for
  const offReady = onHomeReady(() => {
    afterHome = setTimeout(ask, 500);
  });
  const atLatest = setTimeout(ask, ASK_AT_LATEST_MS);
  const offRefresh = onTokenRefresh(messaging, t => { saveToken(t).catch(() => {}); });
  const offMessage = onMessage(messaging, msg => {
    const title = msg.notification?.title || msg.data?.title;
    const body = msg.notification?.body || msg.data?.body || '';
    if (title && onForeground) onForeground(body ? `${title}: ${body}` : title);
  });
  return () => {
    offReady();
    clearTimeout(afterHome);
    clearTimeout(atLatest);
    offRefresh();
    offMessage();
  };
}

/**
 * `fn(data)` for a notification the customer tapped: the one that opened the app from closed, and each one tapped while it runs
 * in the background. Returns the way to stop listening.
 */
// A tapped notification is acted on once: the phone keeps handing the one that last opened the app to every fresh start of the app's code
// (a reinstall, the app swiped away and opened from a request card), which would open an old chat again. The last one handled is kept.
const OPENED_KEY = 'push:lastOpened';
const once = async (msg, fn) => {
  const id = String(msg?.messageId || msg?.sentTime || '');
  if (!id) return fn(msg?.data || {});
  try {
    if ((await AsyncStorage.getItem(OPENED_KEY)) === id) return undefined;
    await AsyncStorage.setItem(OPENED_KEY, id);
  } catch (_) {
    /* storage unavailable: act on it anyway */
  }
  return fn(msg?.data || {});
};
export function onPushOpened(fn) {
  const messaging = getMessaging();
  getInitialNotification(messaging)
    .then(msg => msg && once(msg, fn))
    .catch(() => {});
  return onNotificationOpenedApp(messaging, msg => once(msg, fn));
}

/** Gives this phone's push token to the signed-in customer's account. Does nothing when signed out or without a token. */
async function saveToken(token) {
  if (!getSession()?.accessToken) return;
  const t = token || (await getPushToken());
  if (t) await api('/fcm-tokens/mobile/save', { method: 'POST', body: { token: t } });
}

/** This phone's push address, sent to the server at sign-in so order and ride updates reach it. '' when it cannot be had (offline, no Google services). */
export async function getPushToken() {
  try {
    return (await getToken(getMessaging())) || '';
  } catch (_) {
    return '';
  }
}
