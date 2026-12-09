import { logger } from '../../../../platform/logger/logger.js';
import { mapSettings as defaultMapSettings } from '../../../../core/settings/mapSettings.js';

/**
 * The road route for the leg the rider is on: to the restaurant before pickup, to the customer after. Used by the
 * customer's tracking map (origin = the rider's last ping) and can be used by the rider's trip screen (origin = the
 * phone's position).
 *
 * The Directions key is the SERVER key (map settings), never one shipped in an app. The answer always carries the
 * origin, even when no polyline can be built, because the customer map places the rider marker from it. A Directions
 * failure is cosmetic: it never fails the screen. Results are cached per order, leg and ~100 m of origin for 20 s, so a
 * map polling every few seconds does not pay Google for every poll.
 */
const DIRECTIONS_URL = 'https://maps.googleapis.com/maps/api/directions/json';
const TTL_MS = 20_000;
const MAX_CACHE = 2000;

const pointOf = (geo) => {
    const c = geo?.coordinates;
    if (!Array.isArray(c) || c.length < 2) return null;
    const lng = Number(c[0]); const lat = Number(c[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
    return { lat, lng };
};

/** Which leg: before pickup the rider is heading to the restaurant. */
export const legOf = (order) => {
    if (['picked_up', 'reached_drop', 'delivered'].includes(order?.orderStatus)) return 'customer';
    const phase = order?.deliveryState?.currentPhase;
    return phase === 'en_route_to_delivery' || phase === 'at_drop' ? 'customer' : 'restaurant';
};

export const createOrderRoute = ({ fetchImpl = (...a) => fetch(...a), mapSettings = defaultMapSettings, now = Date.now, log = logger } = {}) => {
    const cache = new Map();

    /**
     * @param order   lean order with restaurantId populated (location) and deliveryAddress
     * @param origin  { lat, lng } or null
     * @param target  'restaurant' | 'customer' | undefined (decided from the order's phase)
     */
    const routeFor = async ({ order, origin, target }) => {
        const leg = target === 'restaurant' || target === 'customer' ? target : legOf(order);
        const destination = leg === 'restaurant' ? pointOf(order?.restaurantId?.location) : pointOf(order?.deliveryAddress?.location);
        const base = { target: leg, origin: origin || null, destination: destination || null, polyline: '', durationMins: null, distanceKm: null };
        if (!origin || !destination) return base;

        const key = `${order._id}|${leg}|${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < TTL_MS) return { ...hit.value, origin };

        const apiKey = await mapSettings.getDistanceMatrixApiKey();
        if (!apiKey) return base;
        try {
            const url = `${DIRECTIONS_URL}?origin=${origin.lat},${origin.lng}&destination=${destination.lat},${destination.lng}&mode=driving&key=${encodeURIComponent(apiKey)}`;
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
            const data = await res.json();
            if (data?.status !== 'OK' || !data.routes?.length) {
                log.warn(`Directions returned ${data?.status}: ${data?.error_message || 'no routes'}`);
                return base;
            }
            const route = data.routes[0];
            const l = route.legs?.[0];
            const value = {
                ...base,
                polyline: route.overview_polyline?.points || '',
                durationMins: l ? Math.round((l.duration?.value || 0) / 60) : null,
                distanceKm: l ? Number(((l.distance?.value || 0) / 1000).toFixed(2)) : null,
            };
            if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
            cache.set(key, { at: now(), value });
            return value;
        } catch (err) {
            log.warn(`Route lookup failed for order ${order?._id}: ${err.message}`);
            return base;
        }
    };

    return { routeFor, pointOf };
};
