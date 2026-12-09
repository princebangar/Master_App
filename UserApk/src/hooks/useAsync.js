import { useCallback, useEffect, useRef, useState } from 'react';
import { loadPref, savePref } from '../utils/storage';

const cache = new Map(); // key -> { at, data }
const FRESH_MS = 45000;
// `persist: true` keeps the last answer on the phone too ('ac:' + key), so the next app launch paints the list at once from disk while the
// fresh answer loads behind it (the same show-old-then-update the in-memory cache already does within one launch).
const DISK_MAX_AGE_MS = 24 * 3600e3;
const diskKey = k => `ac:${k}`;

/** Forget cached lists (after an order, so stock and open/closed state are re-read). */
export const dropCache = prefix => {
  [...cache.keys()].forEach(k => {
    if (!prefix || k.startsWith(prefix)) cache.delete(k);
  });
};

const inflight = new Set();
// requests that are running right now, by key: two screens asking for the same key (Dailyneeds Home, Category and Grocery all ask for
// 'qc:catalog') share ONE request and one answer, so a pull-to-refresh is not followed by a second round of the same calls
const running = new Map();
/** Fetch an answer ahead of the screen that will ask for it (same key, so the screen finds it in the cache and paints at once). */
// The request is shared with a screen that asks while it is still running (`running`), so a list started on the splash is not asked twice.
export function prefetch(key, fn) {
  const c = cache.get(key);
  if ((c && Date.now() - c.at < FRESH_MS) || inflight.has(key) || running.has(key)) return;
  inflight.add(key);
  const call = Promise.resolve().then(fn);
  running.set(key, call);
  call
    .then(data => cache.set(key, { at: Date.now(), data }))
    .catch(() => {})
    .then(() => {
      inflight.delete(key);
      if (running.get(key) === call) running.delete(key);
    });
}

/**
 * Loads data for a screen: { data, loading, error, reload }.
 * `key` names the request (same key = same cached answer for 45 s, shown at once while a fresh one loads); `fn` fetches it.
 * A newer request wins over an older one, and nothing is set after the screen is gone.
 */
export function useAsync(key, fn, { enabled = true, persist = false } = {}) {
  const hit = key ? cache.get(key) : null;
  const [state, setState] = useState({ data: hit ? hit.data : null, loading: enabled && !hit, error: '' });
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const run = useCallback(
    async (force = false, silent = false) => {
      if (!enabled) return;
      const cached = key ? cache.get(key) : null;
      if (cached && !force && Date.now() - cached.at < FRESH_MS) {
        // the same answer already on screen: leave the state alone (a new object would re-render the whole list for nothing)
        setState(s => (s.data === cached.data && !s.loading && !s.error ? s : { data: cached.data, loading: false, error: '' }));
        return;
      }
      const mine = ++seq.current;
      // A silent retry leaves the error screen as it is until the answer arrives, so it does not flicker.
      if (!silent) setState(s => ({ data: cached ? cached.data : s.data, loading: true, error: '' }));
      try {
        let call = key ? running.get(key) : null;
        if (!call) {
          call = Promise.resolve().then(() => fnRef.current());
          if (key) {
            running.set(key, call);
            const done = () => { if (running.get(key) === call) running.delete(key); };
            call.then(done, done);
          }
        }
        const data = await call;
        if (mine !== seq.current) return;
        if (key) cache.set(key, { at: Date.now(), data });
        if (key && persist) savePref(diskKey(key), { at: Date.now(), data });
        retries.current = 0;
        setState({ data, loading: false, error: '' });
      } catch (e) {
        if (mine !== seq.current) return;
        setState(s => ({ data: s.data, loading: false, error: e.message || 'Something went wrong.', fails: (s.fails || 0) + 1 }));
      }
    },
    [key, enabled, persist],
  );

  // nothing in memory yet (a fresh launch): read the last answer from disk and show it until the real one arrives
  useEffect(() => {
    if (!persist || !key || !enabled || cache.get(key)) return undefined;
    let alive = true;
    loadPref(diskKey(key), null).then(d => {
      if (!alive || !d || d.data == null || Date.now() - d.at > DISK_MAX_AGE_MS) return;
      setState(s => (s.data != null ? s : { data: d.data, loading: true, error: '' }));
    });
    return () => {
      alive = false;
    };
  }, [key, enabled, persist]);

  useEffect(() => {
    run(false);
    return () => {
      seq.current += 1;
    };
  }, [run]);

  // After a failed load, quietly try again (after 4, 8, 16, 30, 30 ... seconds, up to 6 times), so a screen heals itself once the network is
  // back without hammering a server that is struggling.
  const retries = useRef(0);
  useEffect(() => {
    if (!state.error || !enabled || retries.current >= 6) return undefined;
    const t = setTimeout(() => {
      retries.current += 1;
      run(true, true);
    }, Math.min(4000 * 2 ** retries.current, 30000));
    return () => clearTimeout(t);
  }, [state.error, state.fails, enabled, run]);

  const reload = useCallback(() => {
    retries.current = 0;
    return run(true);
  }, [run]);
  return { ...state, reload };
}
