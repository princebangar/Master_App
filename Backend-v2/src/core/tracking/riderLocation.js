import { haversineKm } from '../zones/geo.js';

/**
 * Rules for a rider's live position, with no database and no sockets in them.
 *
 *   parseLocation(input)  validates what the app sent and returns a clean { lat, lng, heading, speed, accuracy, timestamp }
 *                         (or { error }). Accepts lat/lng, latitude/longitude, or a GeoJSON-style { coordinates: [lng, lat] }.
 *   createLocationThrottle()  at most one accepted update per rider every `minIntervalMs`; a position that has barely moved
 *                         is dropped until `keepAliveMs` has passed, so a parked rider does not write to the database every 2 s.
 */
const MAX_SPEED_MS = 70; // 250 km/h: anything faster is a bad fix, not a motorbike
const MAX_SKEW_MS = 5 * 60_000;

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

export const parseLocation = (input, { now = Date.now } = {}) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'invalid_payload' };
    const coords = Array.isArray(input.coordinates) ? input.coordinates : null;
    const lat = num(input.lat ?? input.latitude ?? coords?.[1]);
    const lng = num(input.lng ?? input.lon ?? input.longitude ?? coords?.[0]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: 'invalid_coordinates' };
    if (lat === 0 && lng === 0) return { error: 'invalid_coordinates' }; // the "no fix yet" value some phones send

    const heading = num(input.heading ?? input.bearing);
    const speed = num(input.speed);
    const accuracy = num(input.accuracy);
    const sent = num(input.timestamp);
    const t = now();
    return {
        lat, lng,
        heading: Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : 0,
        speed: Number.isFinite(speed) && speed >= 0 ? Math.min(speed, MAX_SPEED_MS) : 0,
        accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
        // A phone's clock may be wrong: trust it only when it is close to ours.
        timestamp: Number.isFinite(sent) && Math.abs(sent - t) <= MAX_SKEW_MS ? sent : t,
    };
};

export const createLocationThrottle = ({ minIntervalMs = 2000, minMoveMeters = 5, keepAliveMs = 15_000, now = Date.now, maxKeys = 50_000 } = {}) => {
    const last = new Map();
    return {
        /** { ok: true } and the position is remembered, or { ok: false, reason }. */
        check(key, { lat, lng }) {
            const t = now();
            const prev = last.get(key);
            if (prev) {
                const elapsed = t - prev.at;
                if (elapsed < minIntervalMs) return { ok: false, reason: 'throttled' };
                const movedM = haversineKm(prev.lat, prev.lng, lat, lng) * 1000;
                if (movedM < minMoveMeters && elapsed < keepAliveMs) return { ok: false, reason: 'unchanged' };
            }
            if (last.size >= maxKeys) { // bounded: forget the oldest quarter
                const oldest = [...last.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, Math.ceil(maxKeys / 4));
                oldest.forEach(([k]) => last.delete(k));
            }
            last.set(key, { at: t, lat, lng });
            return { ok: true };
        },
        forget: (key) => last.delete(key),
        get size() { return last.size; },
    };
};
