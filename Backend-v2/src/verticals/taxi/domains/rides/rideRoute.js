import { logger } from '../../../../platform/logger/logger.js';
import { mapSettings as defaultMapSettings } from '../../../../core/settings/mapSettings.js';
import { toLatLng, normalizeStops } from './trip.js';

/**
 * The road between a pickup and a drop, through the stops in order, for the passenger's map (a straight line across buildings is not a route).
 *
 * The Directions key is the SERVER key (map settings), never one shipped in an app. This is cosmetic: it never prices or
 * books anything (the fare is measured by trip.js), so a Google failure returns an empty polyline and the app falls back to
 * its own drawing. Results are cached per pair of points (~10 m) for 10 minutes, so re-opening the screen or re-picking the
 * same place does not pay Google again.
 */
const DIRECTIONS_URL = 'https://maps.googleapis.com/maps/api/directions/json';
const TTL_MS = 10 * 60_000;
const MAX_CACHE = 2000;

export const createRideRoute = ({ fetchImpl = (...a) => fetch(...a), mapSettings = defaultMapSettings, now = Date.now, log = logger } = {}) => {
    const cache = new Map();

    /** @returns {{ polyline: string, distanceKm: number|null, durationMinutes: number|null }} polyline is Google-encoded, '' when there is no road route. */
    const routeFor = async ({ pickup, drop, stops }) => {
        const from = toLatLng(pickup); const to = toLatLng(drop);
        const none = { polyline: '', distanceKm: null, durationMinutes: null };
        if (!from || !to) return none;
        const via = normalizeStops(stops); // the same stops the fare is measured through

        const key = [from, ...via, to].map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
        const hit = cache.get(key);
        if (hit && now() - hit.at < TTL_MS) return hit.value;

        const apiKey = await mapSettings.getDistanceMatrixApiKey();
        if (!apiKey) return none;
        try {
            const waypoints = via.length ? `&waypoints=${via.map((p) => `${p.lat},${p.lng}`).join('%7C')}` : '';
            const url = `${DIRECTIONS_URL}?origin=${from.lat},${from.lng}&destination=${to.lat},${to.lng}${waypoints}&mode=driving&key=${encodeURIComponent(apiKey)}`;
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
            const data = await res.json();
            if (data?.status !== 'OK' || !data.routes?.length) {
                log.warn(`Ride route: Directions returned ${data?.status}: ${data?.error_message || 'no routes'}`);
                return none;
            }
            const route = data.routes[0];
            const legs = route.legs || []; // one leg per part of the trip: pickup to the first stop, and so on to the drop
            const sum = (field) => legs.reduce((total, leg) => total + (leg[field]?.value || 0), 0);
            const value = {
                polyline: route.overview_polyline?.points || '',
                distanceKm: legs.length ? Number((sum('distance') / 1000).toFixed(2)) : null,
                durationMinutes: legs.length ? Math.round(sum('duration') / 60) : null,
            };
            if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
            cache.set(key, { at: now(), value });
            return value;
        } catch (err) {
            log.warn(`Ride route lookup failed: ${err.message}`);
            return none;
        }
    };

    return { routeFor };
};
