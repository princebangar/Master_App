import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL, SERVICES, VERTICAL_KEYS } from '../config';
import { isOnline, setOnline, checkInternet } from '../utils/network';
import { featureOn, loadFeatures } from '../utils/features';

/**
 * ONE app, TWO businesses. A rider is a separate account in Food and in Quick Commerce (QC), approved separately, so the app keeps
 * up to two sessions: { food: {accessToken, refreshToken}, qc: {...} }. Every signed-in call names its vertical and goes to
 * `/food/...` or `/qc/...` with that vertical's token. Sign-in happens once (a phone code on the first vertical); the other
 * session is obtained with `/delivery/link` (see auth.js) when that account is approved.
 */
const TIMEOUT_MS = 20000;
const UPLOAD_TIMEOUT_MS = 90000;
const KEY = 'delivery.sessions.v1';

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
    this.code = data?.code;
  }
}

let sessions = {}; // { food?: {accessToken, refreshToken}, qc?: {...} }
let onSessionLost = () => {};
const refreshing = {};

export const setOnSessionLost = fn => { onSessionLost = fn; };
export const getSessions = () => sessions;
// A module switched off (Master > Feature flags) has no session as far as the app is concerned: its tokens stay on the phone, unused,
// so everything built on it (orders, offers, tabs, the rides half) is gone until it is switched on again.
export const hasSession = v => Boolean(sessions[v]?.accessToken) && featureOn(v);
// The two delivery businesses that hold a session (the Rides & Parcels session, key 'taxi', is asked for separately).
export const sessionVerticals = () => VERTICAL_KEYS.filter(hasSession);

export async function loadSessions() {
  await loadFeatures(); // the last known flags decide which saved sessions count
  try {
    const raw = await AsyncStorage.getItem(KEY);
    sessions = raw ? JSON.parse(raw) || {} : {};
  } catch { sessions = {}; }
  return sessions;
}
async function persist() {
  try {
    if (Object.keys(sessions).length) await AsyncStorage.setItem(KEY, JSON.stringify(sessions));
    else await AsyncStorage.removeItem(KEY);
  } catch { /* storage is a convenience: the in-memory session still works */ }
}
/** Keep (or with null, drop) one vertical's tokens. */
export async function saveSession(vertical, tokens) {
  if (tokens?.accessToken) sessions = { ...sessions, [vertical]: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } };
  else { const { [vertical]: _gone, ...rest } = sessions; sessions = rest; }
  await persist();
}
export async function clearSessions() { sessions = {}; await persist(); }

// While offline, ask the server every few seconds with a cheap public request; the first answer brings the app back online.
let probeTimer = null;
export async function probeNow() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    await fetch(`${API_URL}/partner-app/config`, { headers: { Accept: 'application/json' }, signal: controller.signal });
    setOnline(true); stopProbe();
    return true;
  } catch {
    setOnline(false, (await checkInternet()) ? 'server' : 'internet');
    return false;
  } finally { clearTimeout(timer); }
}
function stopProbe() { if (probeTimer) { clearInterval(probeTimer); probeTimer = null; } }
function startProbe() {
  if (probeTimer) return;
  probeTimer = setInterval(() => { if (isOnline()) stopProbe(); else probeNow(); }, 5000);
}

async function raw(url, { method = 'GET', body, token, form = false, headers: extra } = {}) { // (`noPrefix` is read by send, not here)
  const headers = { Accept: 'application/json', ...extra };
  if (!form && body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${API_URL}${url}`, { method, headers, body: body === undefined ? undefined : form ? body : JSON.stringify(body), signal: controller.signal });
  } catch (e) {
    clearTimeout(timer);
    if (__DEV__) console.warn(`[api] ${method} ${url} failed before an answer:`, e?.message || e);
    const timedOut = controller.signal.aborted;
    const hasInternet = await checkInternet(); // tells "no internet" apart from "server not connected"
    setOnline(false, hasInternet ? 'server' : 'internet'); startProbe();
    if (!hasInternet) throw new ApiError('No internet connection. Turn on mobile data or Wi-Fi and try again.', 0, { kind: 'internet' });
    throw new ApiError(timedOut ? 'The server is not responding. Please try again in a moment.' : 'Server not connected. Please try again in a moment.', 0, { kind: 'server' });
  }
  clearTimeout(timer);
  setOnline(true);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok || json?.success === false) throw new ApiError(json?.message || `Request failed (${res.status}).`, res.status, json?.data ?? json);
  return json?.data ?? null;
}

/** One refresh per vertical at a time: a burst of 401s must not spend the same refresh token twice. */
async function refresh(vertical) {
  const rt = sessions[vertical]?.refreshToken;
  if (!rt) throw new ApiError('Your session has expired.', 401);
  if (!refreshing[vertical]) {
    refreshing[vertical] = raw(SERVICES[vertical].refreshPath || `${SERVICES[vertical].prefix}/auth/refresh-token`, { method: 'POST', body: { refreshToken: rt } })
      .then(async d => { await saveSession(vertical, d); return d; })
      .finally(() => { refreshing[vertical] = null; });
  }
  return refreshing[vertical];
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function send(vertical, path, opts) {
  const token = sessions[vertical]?.accessToken;
  if (!token) throw new ApiError('Not signed in.', 401);
  const url = opts.noPrefix ? path : `${SERVICES[vertical].prefix}${path}`; // noPrefix: a route that lives outside /food and /qc (push tokens)
  const isRead = !opts.method || opts.method === 'GET';
  try { return await raw(url, { ...opts, token }); } catch (e) {
    if (!isRead || e.status !== 0) throw e; // a blip on a read is retried once; a write never is (it could duplicate)
    await sleep(800);
    return raw(url, { ...opts, token: sessions[vertical]?.accessToken });
  }
}

/**
 * Signed-in call on one business: api('food', '/delivery/orders/current'). On a 401 the tokens are refreshed once and the call
 * repeated; if the server refuses the refresh, that vertical's session is gone (and `onSessionLost(vertical)` runs).
 */
export async function api(vertical, path, opts = {}) {
  try { return await send(vertical, path, opts); } catch (e) {
    if (e.status !== 401) throw e;
    try { await refresh(vertical); } catch (re) {
      if (!re.status || re.status >= 500) throw re; // no connection while refreshing is not an expired session
      await saveSession(vertical, null);
      onSessionLost(vertical);
      throw e;
    }
    return send(vertical, path, opts);
  }
}

/** A call that needs no sign-in (sign-up, codes, public settings). `prefix` is the vertical, or '' for a shared route. */
export const publicApi = (path, opts = {}) => raw(path, opts);
export const verticalPublic = (vertical, path, opts = {}) => raw(`${SERVICES[vertical].prefix}${path}`, opts);
/** The path that ends one service's session on the server. */
export const logoutPathOf = vertical => SERVICES[vertical].logoutPath || `${SERVICES[vertical].prefix}/auth/logout`;
