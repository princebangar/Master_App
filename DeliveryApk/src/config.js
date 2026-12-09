// The API this build talks to (plain http: the manifest allows cleartext traffic).
//   Debug build (Metro, `__DEV__`): the backend on this PC, port 5000, reached through `adb reverse tcp:5000 tcp:5000`
//     (phone connected by USB; works on any Wi-Fi and needs no firewall rule). Without USB, use this PC's Wi-Fi address instead,
//     e.g. http://192.168.1.20:5000/api/v1 (Windows Firewall must allow inbound port 5000).
//   Release build: the deployed server http://187.127.165.150:5200/api/v1
const LOCAL_API = 'http://10.58.254.229:5000/api/v1';
const DEPLOYED_API = 'https://aodo.in/api/v1';
export const API_URL = __DEV__ ? LOCAL_API : DEPLOYED_API;

/** The two businesses one rider can deliver for. `path` is the API prefix of each. */
export const VERTICALS = {
  food: { key: 'food', label: 'Food', prefix: '/food', pickupWord: 'Restaurant' },
  qc: { key: 'qc', label: 'Quick Commerce', short: 'QC', prefix: '/qc', pickupWord: 'Store' },
};
export const VERTICAL_KEYS = ['food', 'qc'];

/**
 * Rides and parcels: a taxi / parcel driver account, reached through the same app and the same phone number. It is NOT one of the two
 * delivery businesses above (it has its own routes and its own jobs), so it is kept out of VERTICALS / VERTICAL_KEYS and every loop that
 * asks "each business" for orders; the client still holds its session under the key 'taxi'.
 */
export const TAXI = {
  key: 'taxi',
  label: 'Rides & Parcels',
  prefix: '/taxi',
  refreshPath: '/taxi/drivers/auth/refresh-token',
  logoutPath: '/taxi/drivers/auth/logout',
};
export const SERVICES = { ...VERTICALS, taxi: TAXI };
