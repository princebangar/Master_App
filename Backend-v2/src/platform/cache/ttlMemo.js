import { config } from '../config/env.js';

/**
 * A tiny in-process cache for read-only, public, identical-for-everyone lookups (zones, the restaurant list, a menu ...).
 *
 *  - one entry per call arguments, kept for `ttlMs`; concurrent identical calls share ONE in-flight promise (single-flight),
 *    so a burst of app starts costs one database round trip, not one per phone;
 *  - a failed call is never cached;
 *  - at most `max` entries (the oldest go first), so a flood of distinct search words cannot grow memory;
 *  - the same object is handed to every caller: callers must treat it as read-only (they only serialise it);
 *  - disabled in tests (NODE_ENV=test), so a test that edits data and reads it back sees the edit at once.
 *
 * It is per process: with several API instances each keeps its own copy, so a change made by an admin shows within `ttlMs`.
 */
export const ttlMemo = (ttlMs, fn, { max = 300, key = (...args) => JSON.stringify(args) } = {}) => {
    if (config.nodeEnv === 'test') return fn;
    const store = new Map();
    const memo = (...args) => {
        const k = key(...args);
        const hit = store.get(k);
        const t = Date.now();
        if (hit && hit.exp > t) return hit.p;
        const p = Promise.resolve().then(() => fn(...args));
        store.set(k, { p, exp: t + ttlMs });
        p.catch(() => { if (store.get(k)?.p === p) store.delete(k); });
        if (store.size > max) store.delete(store.keys().next().value);
        return p;
    };
    memo.clear = () => store.clear();
    return memo;
};
