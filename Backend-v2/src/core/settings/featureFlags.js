import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { notFoundHandler } from '../../platform/errors/errorHandler.js';

/**
 * Feature flags: which whole modules this deployment offers. One record (`_id: 'flags'`, collection `platform_feature_flags`).
 *
 *   food      restaurants and food ordering
 *   taxi      rides (bike taxi, parcel, outstation, rental)
 *   qc        quick commerce (grocery, medical)
 *   services  home services
 *
 * A module that is off is gone from the whole platform: its API answers 404 (see createFeatureGate), and the admin panel and the
 * apps hide it. Nothing is deleted: switching it on again brings everything back. All on until one is switched off in the developer panel.
 *
 * Read on many requests, so it is cached in this process; an update clears the cache at once. With several API processes the
 * others see the change within CACHE_MS.
 */
export const FLAG_KEYS = ['food', 'taxi', 'qc', 'services'];
export const DEFAULT_FLAGS = Object.freeze({ food: true, taxi: true, qc: true, services: true });
const CACHE_MS = 5_000;

const schema = new mongoose.Schema(
    {
        _id: { type: String, default: 'flags' },
        food: { type: Boolean, default: true },
        taxi: { type: Boolean, default: true },
        qc: { type: Boolean, default: true },
        services: { type: Boolean, default: true },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'platform_feature_flags', timestamps: true, versionKey: false },
);
export const FeatureFlags = mongoose.models.FeatureFlags || mongoose.model('FeatureFlags', schema);

const shape = (d) => Object.fromEntries(FLAG_KEYS.map((k) => [k, d?.[k] !== false]));

let cached = null; // { at, p }

/** The current flags ({ food, taxi, qc, services }, all booleans). A failed read is not cached and counts as all on. */
export const getFeatureFlags = async () => {
    // No database connection (starting up, or a test app built with no database): all on, without waiting on a query.
    if (mongoose.connection.readyState !== 1) return { ...DEFAULT_FLAGS };
    const t = Date.now();
    if (cached && t - cached.at < CACHE_MS) return cached.p;
    const p = FeatureFlags.findById('flags').lean().then(shape);
    cached = { at: t, p };
    try {
        return await p;
    } catch (err) {
        if (cached?.p === p) cached = null;
        // Fail open: a database hiccup must not switch modules off.
        logger.warn(`feature flags read failed, treating all modules as on: ${err.message}`);
        return { ...DEFAULT_FLAGS };
    }
};

/** Saves the given flags (only known keys, booleans) and clears the cache. Returns the new flags. */
export const setFeatureFlags = async (patch, { by = '' } = {}) => {
    const $set = { updatedBy: String(by || '') };
    for (const k of FLAG_KEYS) if (typeof patch?.[k] === 'boolean') $set[k] = patch[k];
    const doc = await FeatureFlags.findOneAndUpdate({ _id: 'flags' }, { $set }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
    cached = null;
    return shape(doc);
};

export const clearFeatureFlagsCache = () => { cached = null; };

/**
 * Which flag guards a request path (the path under /api, e.g. /v1/taxi/rides), or null when no flag does.
 *
 * Food is not blocked as a whole prefix: /v1/food/* also carries what every module shares (admin and customer sign-in, the customer's
 * profile, addresses and wallet, the whole admin panel and its Master settings, support chat, the notification inbox, the home
 * banners of the rides and services tabs, public settings, payment webhooks). Only the food-only routes are listed.
 */
const FOOD_ONLY = ['restaurant', 'orders', 'delivery', 'dining', 'search', 'zones', 'explore-icons', 'landing'];
const RULES = [
    [/^\/v1\/taxi(\/|$)/, 'taxi'],
    [/^\/v1\/qc(\/|$)/, 'qc'],
    [/^\/v1\/services(\/|$)/, 'services'],
    [new RegExp(`^/v1/food/(${FOOD_ONLY.join('|')})(/|$)`), 'food'],
];
export const flagForPath = (path) => {
    const p = String(path || '').toLowerCase();
    for (const [re, key] of RULES) if (re.test(p)) return key;
    return null;
};

/**
 * Express middleware for the /api router: a request to a module that is switched off gets 404, the same answer as a route that
 * does not exist. Paths no flag guards never touch the database.
 */
export const createFeatureGate = ({ getFlags = getFeatureFlags } = {}) => async (req, res, next) => {
    const key = flagForPath(req.path);
    if (!key) return next();
    try {
        const flags = await getFlags();
        if (flags[key] === false) return notFoundHandler(req, res);
    } catch { /* fail open, see getFeatureFlags */ }
    return next();
};
