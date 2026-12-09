import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../config';

// A read that gets no answer in 12 s is a bad connection (and is tried once more); a write is given longer because it may really be working.
const READ_TIMEOUT_MS = 12000;
const WRITE_TIMEOUT_MS = 20000;
const KEY = 'user.session';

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

export const setOnSessionLost = fn => {
  onSessionLost = fn;
};
export const getSession = () => session;

// Whether the last request could reach the server. The app shows a "no internet" bar while this is false.
let offline = false;
let offlineReason = null; // 'internet' (the phone has no internet) or 'server' (internet works, our server does not answer)
const netListeners = new Set();
const setOffline = (v, why = null) => {
  const nextReason = v ? why || offlineReason || 'server' : null;
  if (offline === v && offlineReason === nextReason) return;
  offline = v;
  offlineReason = nextReason;
  netListeners.forEach(fn => fn(v));
};
export const isOffline = () => offline;
export const getOfflineReason = () => offlineReason;
/** Can the phone reach the internet at all (not our server)? A tiny request to a public endpoint; any answer means yes. */
async function checkInternet() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    await fetch('https://clients3.google.com/generate_204', { method: 'GET', signal: controller.signal });
    return true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
export const onNetworkChange = fn => {
  netListeners.add(fn);
  return () => netListeners.delete(fn);
};
/** A tiny request to find out if the server can be reached again; updates the offline state. */
export const probeNetwork = async () => {
  try {
    await fetch(`${API_URL}/health`, { method: 'GET' });
    setOffline(false);
    return true;
  } catch (_) {
    setOffline(true, (await checkInternet()) ? 'server' : 'internet');
    return false;
  }
};

export async function loadSession() {
  try {
    const stored = await AsyncStorage.getItem(KEY);
    session = stored ? JSON.parse(stored) : null;
  } catch (_) {
    session = null;
  }
  return session;
}

export async function saveSession(tokens) {
  session = tokens ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : null;
  try {
    if (session) await AsyncStorage.setItem(KEY, JSON.stringify(session));
    else await AsyncStorage.removeItem(KEY);
  } catch (_) {
    /* the session still works in memory */
  }
}

async function raw(path, { method = 'GET', body, auth = false, headers: extra } = {}) {
  const headers = { Accept: 'application/json', ...extra };
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  if (auth && session?.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const timedOut = controller.signal.aborted;
    const hasInternet = await checkInternet(); // tells "no internet" apart from "server not connected"
    setOffline(true, hasInternet ? 'server' : 'internet');
    if (!hasInternet) throw new ApiError('No internet connection. Turn on mobile data or Wi-Fi and try again.', 0, { kind: 'internet' });
    throw new ApiError(timedOut ? 'The server is not responding. Please try again in a moment.' : 'Server not connected. Please try again in a moment.', 0, { kind: 'server' });
  }
  clearTimeout(timer);
  setOffline(false);
  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    /* non-JSON body */
  }
  if (!res.ok || json?.success === false) {
    throw new ApiError(json?.message || `Request failed (${res.status}).`, res.status, json?.data ?? json);
  }
  return json?.data ?? null;
}

// One refresh at a time: a burst of 401s must not spend the same refresh token twice.
function refresh() {
  if (!session?.refreshToken) return Promise.reject(new ApiError('Your session has expired.', 401));
  if (!refreshing) {
    refreshing = raw('/food/auth/refresh-token', { method: 'POST', body: { refreshToken: session.refreshToken } })
      .then(async d => {
        await saveSession(d);
        return d;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function send(path, opts) {
  const isRead = !opts.method || opts.method === 'GET';
  try {
    return await raw(path, { ...opts, auth: true });
  } catch (e) {
    if (!isRead || e.status !== 0) throw e;
    await sleep(800); // a read that got no answer is tried once more; a write never is (a second POST could duplicate)
    return raw(path, { ...opts, auth: true });
  }
}

// The same read asked for twice at the same moment (two screens, two providers, an app-state event at launch) is ONE request: both
// callers get its answer. Writes are never shared.
const inflight = new Map();
const isGet = opts => !opts.method || opts.method === 'GET';
const shared = (key, run) => {
  const hit = inflight.get(key);
  if (hit) return hit;
  const p = run().finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
};

/** Signed-in request: on a 401 refresh once and retry; if the server refuses the refresh the session is gone. */
export const api = (path, opts = {}) =>
  isGet(opts) && opts.body === undefined ? shared(`${session?.accessToken || ''}|${path}`, () => signedIn(path, opts)) : signedIn(path, opts);

async function signedIn(path, opts) {
  try {
    return await send(path, opts);
  } catch (e) {
    if (e.status !== 401) throw e;
    try {
      await refresh();
    } catch (r) {
      if (r.status === 401 || r.status === 403) {
        await saveSession(null);
        onSessionLost();
      }
      throw r;
    }
    return send(path, opts);
  }
}

/** Request that needs no sign-in (login, browsing). */
export const publicApi = (path, opts = {}) => (isGet(opts) && opts.body === undefined ? shared(`public|${path}`, () => raw(path, opts)) : raw(path, opts));

/** Builds a query string, skipping empty values. */
export const qs = params => {
  const parts = Object.entries(params || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

/** A key for a write the user may tap twice: the server answers the second request with the first result. */
export const newIdempotencyKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
