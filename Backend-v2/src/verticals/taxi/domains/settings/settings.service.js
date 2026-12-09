import { ApiError } from '../../../../platform/errors/ApiError.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { PlatformProfile } from '../../../../core/settings/platformProfile.model.js';
import { BusinessSetting, AppSetting } from './settings.models.js';
import { categoryOf, ignoredKeys, IMAGE_FIELDS, INLINE_IMAGE } from './settings.schemas.js';
import {
    DEFAULT_GENERAL, DEFAULT_CUSTOMIZATION, DEFAULT_TRANSPORT_RIDE, DEFAULT_BID_RIDE, DEFAULT_WALLET, DEFAULT_TIP, DEFAULT_COUNTRY,
} from './settings.defaults.js';

/**
 * Reads and writes the Taxi settings categories (see settings.schemas.js), and gives the rest of the backend typed
 * readers for the values it acts on.
 *
 * Writes are single-document `$set`s of the changed keys only (so two admins saving different pages never overwrite each
 * other, and no transaction is needed), upserting the one `scope: 'default'` document. An inline image sent in a logo
 * field is stored as a file and replaced by its URL.
 *
 * Typed readers (`transportRide()`, `bidRide()`, `wallet()`, `tip()`): numbers with clamped, safe defaults, cached for
 * 15 s and dropped at once when this process saves. Dispatch and fares (a later slice) read these, so an admin's change
 * is in force within seconds and a missing or damaged value falls back to a safe number, never to 0 or "unlimited".
 */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const CACHE_MS = 15_000;
const STORES = { business: BusinessSetting, app: AppSetting };

const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const n = (v, fallback, { min = -Infinity, max = Infinity } = {}) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback;
};
const on = (v, fallback = false) => (v === undefined || v === null || v === '' ? fallback : ['1', 'true', 1, true].includes(typeof v === 'string' ? v.trim().toLowerCase() : v));

export const createSettingsService = ({ storage = fileStorage, now = Date.now } = {}) => {
    let cache = null;
    const invalidate = () => { cache = null; };

    const loadDocs = async () => {
        const [business, app] = await Promise.all([BusinessSetting.findOne({ scope: 'default' }).lean(), AppSetting.findOne({ scope: 'default' }).lean()]);
        return { business, app };
    };

    /** What Master (Platform settings) manages wins over the Taxi copy, as before. Never throws. */
    const masterBrand = async () => {
        try {
            const p = await PlatformProfile.findById('platform').lean();
            return { brand: p?.brand || {}, contact: p?.contact || {}, business: p?.business || {} };
        } catch { return { brand: {}, contact: {}, business: {} }; }
    };

    const merged = (docs, store, key, defaults) => ({ ...defaults, ...plain(docs[store]?.[key]) });

    const inlineToUrl = async (value, folder) => {
        if (typeof value !== 'string' || !value.startsWith('data:')) return value;
        if (!INLINE_IMAGE.test(value)) throw ApiError.badRequest('That image could not be read. Use a PNG, JPG, WebP or GIF file.');
        const buffer = Buffer.from(value.slice(value.indexOf(',') + 1).replace(/\s+/g, ''), 'base64');
        if (buffer.length > MAX_IMAGE_BYTES) throw ApiError.badRequest('That image is larger than 5 MB.');
        const put = await storage.put({ buffer, folder, visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
        return put.url;
    };

    // ------------------------------------------------------------------------------------------ category read / write
    const readCategory = async (name) => {
        const cat = categoryOf(name);
        if (!cat) throw ApiError.notFound('Unknown settings category');
        const docs = await loadDocs();
        const settings = merged(docs, cat.store, cat.key, cat.defaults);
        if (cat.key === 'general' || cat.key === 'customization') {
            const m = await masterBrand();
            if (cat.key === 'general') {
                if (m.brand.name) settings.app_name = m.brand.name;
                if (m.brand.logoUrl) settings.logo = m.brand.logoUrl;
                if (m.brand.faviconUrl) settings.favicon = m.brand.faviconUrl;
                if (m.contact.phone) settings.contact_booking_number = `${m.contact.phoneCountryCode || ''}${m.contact.phone}`;
            }
            if (m.business.currencySymbol) settings.currency_symbol = m.business.currencySymbol;
            if (m.business.currencyCode) settings.default_currency_code_for_mobile_app = m.business.currencyCode;
        }
        return settings;
    };

    /**
     * @returns {{ settings, changed: string[], before, after, ignored: string[] }}
     * `input` is the already-parsed object (the route validates the shape of the body; this validates the values).
     */
    const writeCategory = async (name, input) => {
        const cat = categoryOf(name);
        if (!cat) throw ApiError.notFound('Unknown settings category');
        const body = Object.fromEntries(Object.entries(plain(input)).filter(([, v]) => v !== null && v !== undefined));
        const ignored = ignoredKeys(cat, body);
        const result = cat.schema.safeParse(body);
        if (!result.success) {
            const issue = result.error.issues[0];
            throw ApiError.badRequest(`${issue.path.join('.') || 'settings'}: ${issue.message}`, { details: result.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) });
        }
        const clean = { ...result.data };

        for (const field of IMAGE_FIELDS[cat.key] || []) if (field in clean) clean[field] = await inlineToUrl(clean[field], 'taxi-brand');
        for (const map of ['logos', 'favicons']) {
            if (!clean[map]) continue;
            const out = {};
            for (const [k, v] of Object.entries(clean[map])) out[k] = await inlineToUrl(v, 'taxi-brand');
            clean[map] = out;
        }

        const keys = Object.keys(clean);
        const docs = await loadDocs();
        const current = plain(docs[cat.store]?.[cat.key]);
        const before = Object.fromEntries(keys.map((k) => [k, current[k] ?? cat.defaults[k] ?? null]));
        if (keys.length) {
            const set = Object.fromEntries(keys.map((k) => [`${cat.key}.${k}`, clean[k]]));
            await STORES[cat.store].findOneAndUpdate({ scope: 'default' }, { $set: set, $setOnInsert: { scope: 'default' } }, { upsert: true, setDefaultsOnInsert: false });
            invalidate();
        }
        return { settings: await readCategory(name), changed: keys, before, after: clean, ignored };
    };

    // ------------------------------------------------------------------------------------------ typed readers
    const typed = async () => {
        if (cache && now() - cache.at < CACHE_MS) return cache.value;
        const docs = await loadDocs();
        const tr = merged(docs, 'business', 'transport_ride', DEFAULT_TRANSPORT_RIDE);
        const bid = merged(docs, 'business', 'bid_ride', DEFAULT_BID_RIDE);
        const gen = merged(docs, 'business', 'general', DEFAULT_GENERAL);
        const w = merged(docs, 'app', 'wallet_setting', DEFAULT_WALLET);
        const t = merged(docs, 'app', 'tip_setting', DEFAULT_TIP);
        const value = Object.freeze({
            outstation: Object.freeze({ roundTripEnabled: on(gen.enable_outstation_round_trip, true) }),
            transportRide: Object.freeze({
                dispatchMode: { '2': 'broadcast', '3': 'batch' }[String(tr.trip_dispatch_type).trim()] || 'one_by_one',
                batchSize: n(tr.dispatch_batch_size, 3, { min: 1, max: 10 }),
                crossZone: on(tr.dispatch_cross_zone, true),
                searchRadiusKm: n(tr.driver_search_radius, 5, { min: 0.5, max: 200 }),
                // the search starts at searchRadiusKm and reaches maxRadiusKm after expandSeconds (never below where it starts; 0 = the full radius at once)
                maxRadiusKm: Math.max(n(tr.driver_search_radius, 5, { min: 0.5, max: 200 }), n(tr.driver_search_max_radius, 15, { min: 0.5, max: 200 })),
                expandSeconds: n(tr.driver_search_expand_seconds, 45, { min: 0, max: 600 }),
                maxGpsAccuracyM: n(tr.driver_max_gps_accuracy, 100, { min: 0, max: 5000 }),
                etaSort: on(tr.dispatch_eta_sort, true),
                suggestAlternative: on(tr.dispatch_suggest_alternative, true),
                alternativeAfterSeconds: n(tr.dispatch_alternative_after_seconds, 20, { min: 5, max: 300 }),
                etaCandidates: n(tr.dispatch_eta_candidates, 6, { min: 1, max: 10 }),
                driverAcceptSeconds: n(tr.trip_accept_reject_duration_for_driver, 30, { min: 5, max: 300 }),
                maxSearchSeconds: n(tr.maximum_time_for_find_drivers_for_regular_ride, 300, { min: 10, max: 3600 }),
                biddingMaxSearchSeconds: n(tr.maximum_time_for_find_drivers_for_bitting_ride, 300, { min: 10, max: 3600 }),
                biddingRiderAcceptSeconds: n(tr.maximum_time_for_accept_reject_bidding_ride, 60, { min: 5, max: 3600 }),
                biddingMaxDistanceKm: n(tr.bidding_ride_maximum_distance, 50, { min: 1, max: 1000 }),
                scheduleLeadMinutes: n(tr.user_can_make_a_ride_after_x_miniutes, 15, { min: 0, max: 1440 }),
                scheduleSearchHours: n(tr.minimum_time_for_search_drivers_for_schedule_ride, 1, { min: 0, max: 168 }),
                scheduleStartMinutes: n(tr.minimum_time_for_starting_trip_drivers_for_schedule_ride, 15, { min: 0, max: 1440 }),
                roundBill: on(tr.can_round_the_bill_values, true),
            }),
            bidRide: Object.freeze({
                driverLowPercent: n(bid.bidding_low_percentage, 10, { min: 0, max: 100 }),
                driverHighPercent: n(bid.bidding_high_percentage, 20, { min: 0, max: 500 }),
                driverStepAmount: n(bid.bidding_amount_increase_or_decrease, 10, { min: 0, max: 10_000 }),
                riderLowPercent: n(bid.user_bidding_low_percentage, 10, { min: 0, max: 100 }),
                riderHighPercent: n(bid.user_bidding_high_percentage, 20, { min: 0, max: 500 }),
                riderStepAmount: n(bid.user_bidding_amount_increase_or_decrease, 10, { min: 0, max: 10_000 }),
                riderWaitMinutes: n(bid.user_fare_increase_wait_minutes, 2, { min: 0, max: 60 }),
            }),
            wallet: Object.freeze({
                minTransfer: n(w.minimum_wallet_amount_for_transfer, 100, { min: 0 }),
                driverMinBalanceForRide: n(w.driver_wallet_minimum_amount_to_get_an_order, 0, { min: 0 }),
                minTopup: n(w.minimum_amount_added_to_wallet, 500, { min: 0 }),
                joiningBonusEnabled: on(w.enable_joining_bonus, true),
                joiningBonusUser: n(w.joining_bonus_for_user, 50, { min: 0 }),
                joiningBonusDriver: n(w.joining_bonus_for_driver, 50, { min: 0 }),
                transferUser: on(w.enable_wallet_transfer_user, true),
                transferDriver: on(w.enable_wallet_transfer_driver, true),
            }),
            tip: Object.freeze({ enabled: on(t.enable_tips, true), minAmount: n(t.min_tip_amount, 10, { min: 0 }) }),
        });
        cache = { at: now(), value };
        return value;
    };

    // ------------------------------------------------------------------------------------------ public bootstrap
    /**
     * What `GET /common/settings` serves the apps and the panel's theme. Only the keys the panel can save (settings.schemas.js)
     * leave here, so a stray key in an old document is never published.
     */
    const publicBootstrap = async () => {
        const docs = await loadDocs();
        const m = await masterBrand();
        const known = (category, obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => k in categoryOf(category).schema.shape));
        const general = known('general', merged(docs, 'business', 'general', DEFAULT_GENERAL));
        const customization = known('customize', merged(docs, 'business', 'customization', DEFAULT_CUSTOMIZATION));
        if (m.brand.name) general.app_name = m.brand.name;
        if (m.brand.logoUrl) general.logo = m.brand.logoUrl;
        if (m.brand.faviconUrl) general.favicon = m.brand.faviconUrl;
        if (m.business.currencySymbol) customization.currency_symbol = m.business.currencySymbol;
        if (m.business.currencyCode) customization.default_currency_code_for_mobile_app = m.business.currencyCode;
        return {
            general,
            customization,
            transportRide: known('transport-ride', merged(docs, 'business', 'transport_ride', DEFAULT_TRANSPORT_RIDE)),
            bidRide: known('bid-ride', merged(docs, 'business', 'bid_ride', DEFAULT_BID_RIDE)),
            wallet: known('wallet', merged(docs, 'app', 'wallet_setting', DEFAULT_WALLET)),
            tip: known('tip', merged(docs, 'app', 'tip_setting', DEFAULT_TIP)),
            country: { ...DEFAULT_COUNTRY, ...Object.fromEntries(Object.entries(plain(docs.app?.country)).filter(([k]) => k in DEFAULT_COUNTRY)) },
            paymentGateway: null,
        };
    };

    return {
        readCategory, writeCategory, publicBootstrap, invalidate, inlineToUrl,
        transportRide: async () => (await typed()).transportRide,
        bidRide: async () => (await typed()).bidRide,
        outstation: async () => (await typed()).outstation,
        wallet: async () => (await typed()).wallet,
        tip: async () => (await typed()).tip,
    };
};

export const settingsService = createSettingsService();
