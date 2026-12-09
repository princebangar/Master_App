import { logger } from '../../platform/logger/logger.js';
import { mapSettings as defaultMapSettings } from '../settings/mapSettings.js';

/**
 * Place search for the customer apps (the drop box of a ride): what a person types, matched around where they are.
 * Google's Places Text Search with the SERVER key (never one in an app): it knows landmarks, shops and partial words, and the
 * results come with their position. A failure (no key, Places not enabled for the key, a timeout) is { ok: false, results: [] },
 * and the app then asks OpenStreetMap itself. Answers are cached for an hour per text and ~1 km, so typing the same thing twice is free.
 */
const URL_ = 'https://maps.googleapis.com/maps/api/place/textsearch/json';
const TTL_MS = 60 * 60_000;
const MAX_CACHE = 2000;
const RADIUS_M = 30_000;

export const createPlaceSearch = ({ fetchImpl = (...a) => fetch(...a), mapSettings = defaultMapSettings, now = Date.now, log = logger } = {}) => {
    const cache = new Map();

    /** @param {{ q: string, lat?: number, lng?: number }} p */
    const search = async ({ q, lat, lng }) => {
        const text = String(q || '').trim().slice(0, 100);
        if (text.length < 2) return { ok: true, results: [] };
        const near = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
        const key = `${text.toLowerCase()}|${near ? `${lat.toFixed(2)},${lng.toFixed(2)}` : ''}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < TTL_MS) return hit.value;

        const apiKey = await mapSettings.getDistanceMatrixApiKey();
        if (!apiKey) return { ok: false, results: [] };
        try {
            const url = `${URL_}?query=${encodeURIComponent(text)}&region=in&language=en${near ? `&location=${lat},${lng}&radius=${RADIUS_M}` : ''}&key=${encodeURIComponent(apiKey)}`;
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
            const data = await res.json();
            if (data?.status === 'ZERO_RESULTS') return { ok: true, results: [] };
            if (data?.status !== 'OK') {
                log.warn(`Place search returned ${data?.status}: ${data?.error_message || ''}`);
                return { ok: false, results: [] };
            }
            const results = (data.results || []).slice(0, 8).map((r) => ({
                id: String(r.place_id || ''),
                title: String(r.name || '').slice(0, 120),
                text: [r.name, r.formatted_address].filter(Boolean).join(', ').slice(0, 300),
                lat: Number(r.geometry?.location?.lat),
                lng: Number(r.geometry?.location?.lng),
            })).filter((r) => r.id && Number.isFinite(r.lat) && Number.isFinite(r.lng));
            const value = { ok: true, results };
            if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
            cache.set(key, { at: now(), value });
            return value;
        } catch (err) {
            log.warn(`Place search failed: ${err.message}`);
            return { ok: false, results: [] };
        }
    };
    return { search };
};
