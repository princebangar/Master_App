import { logger } from '../../platform/logger/logger.js';
import { mapSettings as defaultMapSettings } from '../settings/mapSettings.js';

/**
 * The street address at a point, for the customer apps ("17C, New Palasia, Indore").
 *
 * Why the server and not the phone: the phone used OpenStreetMap's free Nominatim, whose Indian data is thin (it said "Juni
 * Indore Tahsil" for a house in New Palasia). Google's Geocoding API knows the street. The key is the SERVER key from map
 * settings, never one shipped in an app. A failure is not an error for the customer: the answer is { found: false } and the app
 * falls back to its own lookup. Results are cached per ~10 m for a day, so a person standing still does not pay twice.
 */
const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const TTL_MS = 24 * 60 * 60_000;
const MAX_CACHE = 5000;

const NOT_FOUND = { found: false, text: '', road: '', area: '', city: '', state: '', pincode: '' };

const comp = (result, ...types) => result.address_components?.find((c) => types.some((t) => c.types.includes(t)))?.long_name || '';

/** The most specific result: a house or street address beats a plus code, a business or an area. */
const best = (results) => {
    for (const wanted of ['street_address', 'premise', 'subpremise', 'route', 'sublocality', 'neighborhood']) {
        const hit = results.find((r) => r.types?.includes(wanted));
        if (hit) return hit;
    }
    return results.find((r) => !r.types?.includes('plus_code')) || results[0] || null;
};

export const createReverseGeocode = ({ fetchImpl = (...a) => fetch(...a), mapSettings = defaultMapSettings, now = Date.now, log = logger } = {}) => {
    const cache = new Map();

    /** @param {{ lat: number, lng: number }} p */
    const lookup = async ({ lat, lng }) => {
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return NOT_FOUND;
        const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < TTL_MS) return hit.value;

        const apiKey = await mapSettings.getDistanceMatrixApiKey();
        if (!apiKey) return NOT_FOUND;
        try {
            const res = await fetchImpl(`${GEOCODE_URL}?latlng=${lat},${lng}&language=en&key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(5000) });
            const data = await res.json();
            if (data?.status !== 'OK' || !data.results?.length) {
                if (data?.status !== 'ZERO_RESULTS') log.warn(`Reverse geocode returned ${data?.status}: ${data?.error_message || ''}`);
                return NOT_FOUND;
            }
            const r = best(data.results);
            if (!r) return NOT_FOUND;
            const house = comp(r, 'street_number', 'premise', 'subpremise');
            const route = comp(r, 'route');
            const value = {
                found: true,
                text: r.formatted_address || '',
                road: [house, route].filter(Boolean).join(', '),
                area: comp(r, 'sublocality_level_1', 'sublocality', 'neighborhood', 'sublocality_level_2'),
                city: comp(r, 'locality', 'administrative_area_level_2'),
                state: comp(r, 'administrative_area_level_1'),
                pincode: comp(r, 'postal_code'),
            };
            if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
            cache.set(key, { at: now(), value });
            return value;
        } catch (err) {
            log.warn(`Reverse geocode failed: ${err.message}`);
            return NOT_FOUND;
        }
    };

    return { lookup };
};
