import { ThirdPartySetting } from './thirdParty.model.js';
import { logger } from '../../platform/logger/logger.js';
import { envSettings } from '../envSettings/store.js';

/**
 * Google Maps keys, resolved DATABASE-FIRST with the environment as the fallback.
 *
 * Storage is the `map_apis` block of the third-party settings document: the same one the admin panel
 * reads and writes. Serving the keys from there means a key change takes effect on the next request
 * (server side) or the next app load (browser), with no rebuild and no redeploy.
 *
 * TWO KEYS, because they are different credentials with different restrictions:
 *   - the browser key (`google_map_key_for_web_apps`): the Maps JavaScript API, restricted by HTTP
 *     referrer. It is served to web apps and is visible to anyone who opens them.
 *   - the server key (`google_map_key_for_distance_matrix`): the Distance Matrix API, called from the
 *     backend, restricted by server IP. It must NEVER be sent to a client.
 * The old code used the browser key for server-side distance lookups and ignored the dedicated field,
 * which forced the admin to leave the browser key unrestricted by referrer for the server to work. The
 * server key is now preferred for distance, falling back to the browser key so an existing setup keeps
 * working.
 *
 * Never throws: a settings lookup must not break a request that only needed a key.
 */

const clean = (value) => (value === undefined || value === null ? '' : String(value).trim().replace(/^['"]|['"]$/g, ''));

export const createMapSettings = ({ ttlMs = 30_000, now = Date.now, env = process.env, log = logger, Model = ThirdPartySetting, developer = envSettings } = {}) => {
    let cache = null;

    const load = async () => {
        if (cache && now() - cache.at < ttlMs) return cache.value;
        let mapApis = {};
        let ok = true;
        try {
            const doc = await Model.findOne({ scope: 'default' }).lean() || await Model.findOne({}).lean();
            mapApis = doc?.map_apis || {};
        } catch (err) {
            ok = false;
            log.error(`Map settings lookup failed, using env: ${err.message}`);
        }
        const keys = await developer(); // a key saved in the developer panel wins
        const value = {
            web: clean(keys.GOOGLE_MAPS_API_KEY) || clean(mapApis.google_map_key_for_web_apps),
            server: clean(keys.GOOGLE_MAPS_SERVER_API_KEY) || clean(mapApis.google_map_key_for_distance_matrix),
            mapType: clean(mapApis.map_type),
            envKey: clean(env.VITE_GOOGLE_MAPS_API_KEY) || clean(env.GOOGLE_MAPS_API_KEY),
        };
        // A failed read is not remembered: caching "no key" for 30 s would keep a real key hidden after the database is back.
        if (ok) cache = { at: now(), value };
        return value;
    };

    return {
        invalidateCache: () => { cache = null; },

        /** The browser-safe Maps JavaScript key (served to web apps). */
        getGoogleMapsApiKey: async () => { const k = await load(); return k.web || k.envKey; },

        /** The key for server-side Distance Matrix calls. Never send this to a client. */
        getDistanceMatrixApiKey: async () => { const k = await load(); return k.server || k.web || k.envKey; },

        /** For the admin panel's form: what is stored, what is in force and where it comes from. The server key is masked. */
        getMapApiSettings: async () => {
            const k = await load();
            const mask = (v) => (v ? `${v.slice(0, 4)}${'•'.repeat(Math.max(0, v.length - 8))}${v.slice(-4)}` : '');
            return {
                google_map_key_for_web_apps: k.web,
                google_map_key_for_distance_matrix: mask(k.server),
                hasServerKey: Boolean(k.server),
                map_type: k.mapType,
                source: k.web ? 'database' : (k.envKey ? 'environment' : 'none'),
                effectiveApiKey: k.web || k.envKey,
                hasEnvFallback: Boolean(k.envKey),
            };
        },

        /**
         * Save keys from the admin panel. A field that is not sent is left alone, and a masked value
         * (the one the panel was shown) is ignored so re-saving the form cannot overwrite the real key
         * with its own mask.
         */
        saveGoogleMapsApiKey: async (apiKey, extra = {}) => {
            const update = {};
            if (apiKey !== undefined) update['map_apis.google_map_key_for_web_apps'] = clean(apiKey);
            if (extra.distanceMatrixKey !== undefined && !String(extra.distanceMatrixKey).includes('•')) {
                update['map_apis.google_map_key_for_distance_matrix'] = clean(extra.distanceMatrixKey);
            }
            if (extra.mapType !== undefined) update['map_apis.map_type'] = clean(extra.mapType);
            if (!Object.keys(update).length) return (await Model.findOne({ scope: 'default' }).lean())?.map_apis || {};
            const doc = await Model.findOneAndUpdate({ scope: 'default' }, { $set: update }, { new: true, upsert: true }).lean();
            cache = null;
            return doc?.map_apis || {};
        },
    };
};

export const mapSettings = createMapSettings();
