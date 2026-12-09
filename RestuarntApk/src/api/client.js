import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../config';
import { isOnline, setOnline, checkInternet } from '../utils/network';

const TIMEOUT_MS = 20000; // a normal request
const UPLOAD_TIMEOUT_MS = 90000; // a photo or document upload on a slow connection
const KEY = 'restaurant.session';
const VERTICAL_KEY = 'restaurant.vertical';

/**
 * One app, two businesses: a restaurant partner (Food) and a Quick Commerce seller (QC). Both speak identical endpoints, one under /food and one under /qc
 * (the same route table). The vertical is chosen at sign-in and kept with the session; every signed-in request is then sent to that business's API.
 */
let vertical = 'food'; // 'food' | 'qc' | 'worker' (a home-services worker: its calls already carry their full /services/worker path)
export const getVertical = () => vertical;
const forVertical = path => {
  if (vertical !== 'qc') return path;
  if (path.startsWith('/food/')) return `/qc/${path.slice(6)}`; // /food/restaurant/... -> /qc/restaurant/...
  if (path.startsWith('/fcm-tokens/')) return `/qc${path}`; // the push devices of a seller are kept on the QC store record
  return path;
};

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let session = null; // { accessToken, refreshToken }
let onSessionLost = () => {};
let refreshing = null;

export const setOnSessionLost = fn => { onSessionLost = fn; };
export const getSession = () => session;

export async function loadSession() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    session = raw ? JSON.parse(raw) : null;
    const saved = session ? await AsyncStorage.getItem(VERTICAL_KEY) : null;
    vertical = saved === 'qc' || saved === 'worker' ? saved : 'food';
  } catch {
    session = null;
    vertical = 'food';
  }
  return session;
}

/** Keep (or clear) the session. `nextVertical` is given only when signing in; a token refresh or an outlet switch keeps the vertical it already had. */
export async function saveSession(tokens, nextVertical) {
  session = tokens ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : null;
  if (!session) vertical = 'food';
  else if (nextVertical) vertical = nextVertical === 'qc' || nextVertical === 'worker' ? nextVertical : 'food';
  if (session) {
    await AsyncStorage.setItem(KEY, JSON.stringify(session));
    await AsyncStorage.setItem(VERTICAL_KEY, vertical);
  } else {
    await AsyncStorage.removeItem(KEY);
    await AsyncStorage.removeItem(VERTICAL_KEY);
  }
}

// While offline, ask the server every few seconds with a cheap public request; the first answer brings the app back online (the screens then refresh).
const PROBE_MS = 5000;
let probeTimer = null;
export async function probeNow() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    await fetch(`${API_URL}/partner-app/config`, { headers: { Accept: 'application/json' }, signal: controller.signal });
    setOnline(true);
    stopProbe();
    return true;
  } catch {
    setOnline(false, (await checkInternet()) ? 'server' : 'internet');
    return false;
  } finally {
    clearTimeout(timer);
  }
}
function stopProbe() { if (probeTimer) { clearInterval(probeTimer); probeTimer = null; } }
function startProbe() {
  if (probeTimer) return;
  probeTimer = setInterval(() => { if (isOnline()) stopProbe(); else probeNow(); }, PROBE_MS);
}

async function raw(path, { method = 'GET', body, auth = false, form = false, token, headers: extra } = {}) {
  const headers = { Accept: 'application/json', ...extra };
  if (!form && body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && (token || session?.accessToken)) headers.Authorization = `Bearer ${token || session.accessToken}`;
  // A request that gets no answer must end: without a limit a weak connection leaves a spinner (and a locked button) forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${API_URL}${auth ? forVertical(path) : path}`, {
      method,
      headers,
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (__DEV__) console.warn(`[api] ${method} ${path} failed before an answer:`, e?.message || e); // the real reason, for a debug build
    const timedOut = controller.signal.aborted;
    const hasInternet = await checkInternet(); // tells "no internet" apart from "server not connected"
    setOnline(false, hasInternet ? 'server' : 'internet');
    startProbe();
    if (!hasInternet) throw new ApiError('No internet connection. Turn on mobile data or Wi-Fi and try again.', 0, { kind: 'internet' });
    throw new ApiError(timedOut ? 'The server is not responding. Please try again in a moment.' : 'Server not connected. Please try again in a moment.', 0, { kind: 'server' });
  }
  clearTimeout(timer);
  setOnline(true); // any answer, even an error from the server, means the connection works
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok || json?.success === false) {
    throw new ApiError(json?.message || `Request failed (${res.status}).`, res.status, json?.data ?? json);
  }
  return json?.data ?? null;
}

// One refresh at a time: a burst of 401s must not spend the same refresh token twice.
async function refresh() {
  if (!session?.refreshToken) throw new ApiError('Your session has expired.', 401);
  if (!refreshing) {
    const path = vertical === 'worker' ? '/services/worker/auth/refresh-token' : forVertical('/food/auth/refresh-token');
    refreshing = raw(path, { method: 'POST', body: { refreshToken: session.refreshToken } })
      .then(async d => { await saveSession(d); return d; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** A read that never got an answer is tried once more (a blip is common on mobile). Writes are never repeated here: a second POST could be a duplicate. */
async function send(path, opts) {
  const isRead = !opts.method || opts.method === 'GET';
  try {
    return await raw(path, { ...opts, auth: true });
  } catch (e) {
    if (!isRead || e.status !== 0) throw e;
    await sleep(800);
    return raw(path, { ...opts, auth: true });
  }
}

/** Signed-in request: on a 401 refresh the tokens once and retry; if the server refuses the refresh the session is gone. */
export async function api(path, opts = {}) {
  try {
    return await send(path, opts);
  } catch (e) {
    if (e.status !== 401) throw e;
    try {
      await refresh();
    } catch (re) {
      // No connection (or a server hiccup) while refreshing is not an expired session: keep it, the next request tries again.
      if (!re.status || re.status >= 500) throw re;
      await saveSession(null);
      onSessionLost();
      throw e;
    }
    return send(path, opts);
  }
}

export const publicApi = (path, opts = {}) => raw(path, opts);
