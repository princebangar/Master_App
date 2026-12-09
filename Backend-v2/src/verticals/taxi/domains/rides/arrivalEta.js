import { logger } from '../../../../platform/logger/logger.js';

/**
 * How long each of a few drivers would take to REACH a pickup, by road (Google Distance Matrix, driving). One request answers all of them: the drivers are the
 * origins and the pickup is the single destination.
 *
 * It only improves the ORDER in which drivers are asked, so it must never get in the way of a booking:
 *   - it is asked about a handful of the nearest drivers only (the dispatcher passes at most 10), never the whole fleet;
 *   - a short timeout (the search must not wait for Google), and any failure (no key, quota, "no route", network) returns null for those drivers, and the
 *     dispatcher keeps the straight-line order for them;
 *   - answers are kept for a minute (the same pickup is asked again for every round of one search), by a driver position rounded to ~100 m;
 *   - the key is read from the admin's map settings on every call (so it can change without a deploy) and is never logged.
 * Plain driving time without traffic: the traffic-aware figure is a dearer Google product and this only has to rank drivers against each other.
 */
const URL_BASE = 'https://maps.googleapis.com/maps/api/distancematrix/json';
const MAX_ORIGINS = 10;

export const createArrivalEta = ({ getApiKey, fetchImpl = (...a) => fetch(...a), now = Date.now, log = logger, timeoutMs = 2500, ttlMs = 60_000, maxEntries = 3000 } = {}) => {
    const cache = new Map();
    const keyOf = (o, d) => `${Number(o.lat).toFixed(3)},${Number(o.lng).toFixed(3)}|${Number(d.lat).toFixed(4)},${Number(d.lng).toFixed(4)}`;
    const read = (k) => {
        const hit = cache.get(k);
        if (!hit) return undefined;
        if (now() > hit.expiresAt) { cache.delete(k); return undefined; }
        return hit.seconds;
    };
    const write = (k, seconds) => {
        if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
        cache.set(k, { seconds, expiresAt: now() + ttlMs });
    };
    const ok = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;

    /** @returns {Promise<Array<number|null>>} seconds to the destination for each origin, in order; null = not known */
    const etaSeconds = async (origins, destination) => {
        const out = origins.map(() => null);
        if (!ok(destination) || !origins.length) return out;
        const todo = [];
        origins.slice(0, MAX_ORIGINS).forEach((o, i) => {
            if (!ok(o)) return;
            const cached = read(keyOf(o, destination));
            if (cached !== undefined) out[i] = cached; else todo.push(i);
        });
        if (!todo.length) return out;
        let apiKey = null;
        try { apiKey = await getApiKey?.(); } catch (err) { log.warn(`[taxi-eta] could not read the Google key: ${err.message}`); }
        if (!apiKey) return out; // no key set up: the straight-line order stands, quietly
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
            const params = new URLSearchParams({
                origins: todo.map((i) => `${origins[i].lat},${origins[i].lng}`).join('|'),
                destinations: `${destination.lat},${destination.lng}`,
                mode: 'driving', units: 'metric', key: apiKey,
            });
            const res = await fetchImpl(`${URL_BASE}?${params}`, { signal: ctl.signal });
            const data = await res.json();
            if (data?.status !== 'OK') { log.warn(`[taxi-eta] Distance Matrix status ${data?.status || 'unknown'}`); return out; }
            todo.forEach((idx, j) => {
                const el = data.rows?.[j]?.elements?.[0];
                const secs = Number(el?.duration?.value);
                if (el?.status === 'OK' && Number.isFinite(secs) && secs >= 0) { out[idx] = secs; write(keyOf(origins[idx], destination), secs); }
            });
        } catch (err) {
            log.warn(`[taxi-eta] lookup failed: ${err?.name === 'AbortError' ? 'timed out' : (err?.message || 'error')}`);
        } finally { clearTimeout(timer); }
        return out;
    };

    return { etaSeconds, clear: () => cache.clear(), size: () => cache.size };
};
