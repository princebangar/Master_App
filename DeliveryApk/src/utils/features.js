import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Feature flags: which whole modules this platform offers (Master > Feature flags), from GET /partner-app/delivery-config `features`.
 *   { food, taxi, qc, services }   all on until switched off
 *
 * A module that is off is gone from this app: its session is kept on the phone but not used (api/client.js hasSession), so its
 * orders, offers, tabs and sign-up choices disappear, and they come back when it is switched on again. The server answers 404 for it.
 * Kept here (not only in React state) because the API client and the auth bootstrap read it before any screen is drawn.
 */
const KEY = 'delivery.features.v1';
const ALL_ON = { food: true, taxi: true, qc: true, services: true };
const shape = f => ({ food: f?.food !== false, taxi: f?.taxi !== false, qc: f?.qc !== false, services: f?.services !== false });

let current = ALL_ON;
let loading = null;
const listeners = new Set();

/** Reads the last known flags from the phone (once). Await it before reading sessions. */
export function loadFeatures() {
  if (!loading) {
    loading = AsyncStorage.getItem(KEY)
      .then(raw => { if (raw) current = shape(JSON.parse(raw)); })
      .catch(() => { /* a bad copy means all on */ });
  }
  return loading;
}

/** New flags from the server: kept on the phone; listeners hear about a change. */
export function setFeatures(next) {
  const f = shape(next);
  const changed = Object.keys(ALL_ON).some(k => f[k] !== current[k]);
  current = f;
  AsyncStorage.setItem(KEY, JSON.stringify(f)).catch(() => {});
  if (changed) listeners.forEach(fn => { try { fn(f); } catch { /* one listener must not stop the rest */ } });
}

export const getFeatures = () => current;
/** Is this module on? key: food | qc | taxi | services */
export const featureOn = key => current[key] !== false;
/** The business the delivery sign-in and sign-up go through: Food while it is on, else Quick Commerce. */
export const entryVertical = () => (featureOn('food') ? 'food' : 'qc');
/** A sign-up work choice (food | qc | rides | parcel | outstation): Food and QC are their own modules, the rest are Taxi. */
export const serviceOn = key => (key === 'food' || key === 'qc' ? featureOn(key) : featureOn('taxi'));
/** Food and Quick Commerce both off: there is no delivery work, only rides (if those are on). */
export const deliveryOff = () => !featureOn('food') && !featureOn('qc');
/** Every module this app serves is off: the app shows "service not available". */
export const allOff = () => deliveryOff() && !featureOn('taxi');

export function onFeaturesChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
