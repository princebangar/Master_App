import { z } from 'zod';
import {
    DEFAULT_GENERAL, DEFAULT_CUSTOMIZATION, DEFAULT_TRANSPORT_RIDE, DEFAULT_BID_RIDE, DEFAULT_WALLET, DEFAULT_TIP,
} from './settings.defaults.js';

/**
 * What the panel may save, per category of /admin/general-settings/:category.
 *
 * Every field is validated and NORMALISED the way the old data and the apps expect: flags are the strings '1' / '0',
 * numbers are decimal strings ('5'), colours are #rgb / #rrggbb. A key that is not listed is DROPPED (not an error):
 * the panel re-sends everything it loaded, including values Master overrides on read (currency, brand), and a stray
 * key must not be able to grow the document or reach the apps. `ignoredKeys()` tells the caller which were dropped.
 *
 *   category      document section   permission     what it holds
 *   general       general            taxi_settings  app name, contact numbers, footer, default map centre, logo
 *   customize     customization      taxi_settings  theme, feature switches, sign-in methods, per-app logos/favicons
 *   transport-ride transport_ride    taxi_settings  dispatch type, search radius, accept windows, scheduling, rounding
 *   bid-ride      bid_ride           taxi_settings  bidding percentages and steps
 *   wallet        wallet_setting     taxi_finance   minimums, joining bonus, transfer switches
 *   tip           tip_setting        taxi_finance   tips on/off, smallest tip
 */
const fail = (ctx, message) => { ctx.addIssue({ code: 'custom', message }); return z.NEVER; };

const flag = z.union([z.boolean(), z.number(), z.string()]).transform((v, ctx) => {
    const s = String(v).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return '1';
    if (['0', 'false', 'no', 'off', ''].includes(s)) return '0';
    return fail(ctx, 'must be on or off (1 or 0)');
});

const num = ({ min = 0, max = 1_000_000, int = false } = {}) => z.union([z.number(), z.string()]).transform((v, ctx) => {
    const s = String(v).trim();
    const n = Number(s);
    if (s === '' || !Number.isFinite(n)) return fail(ctx, 'must be a number');
    if (int && !Number.isInteger(n)) return fail(ctx, 'must be a whole number');
    if (n < min || n > max) return fail(ctx, `must be between ${min} and ${max}`);
    return String(n);
});

const text = (max = 200) => z.string().trim().max(max);
const phone = z.string().trim().max(24).regex(/^[0-9+\-\s()]*$/, 'must contain only digits, spaces, + - ( )');
const color = z.string().trim().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i, 'must be a colour like #405189').transform((s) => s.toLowerCase());

/** A stored image/video reference: empty, a site path, an http(s) URL, or an inline image (the service turns that into a file). */
export const MEDIA_MAX = 4_000_000;
export const INLINE_IMAGE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
export const media = z.string().trim().max(MEDIA_MAX).refine(
    (s) => s === '' || s.startsWith('/') || /^https?:\/\/[^\s]+$/i.test(s) || INLINE_IMAGE.test(s),
    'must be a link, a site path or a PNG/JPG/WebP/GIF image',
);

const mediaMap = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), media).refine((o) => Object.keys(o).length <= 30, 'too many entries');

const flagKeys = (obj) => Object.fromEntries(Object.keys(obj).map((k) => [k, flag]));
const only = (obj, wanted) => Object.fromEntries(Object.entries(obj).filter(([k]) => wanted(k)));

// ------------------------------------------------------------------------------------------------ the categories
const general = z.object({
    app_name: text(80).min(1),
    contact_phone_1: phone, contact_phone_2: phone, contact_booking_number: phone,
    footer_1: text(200), footer_2: text(200),
    default_lat: num({ min: -90, max: 90 }), default_lng: num({ min: -180, max: 180 }),
    logo: media, favicon: media, brand_logo: media,
    landing_video_url: media,
}).partial();

const WALLET_LIKE_FLAGS = ['enable_wallet_transfer_user', 'enable_wallet_transfer_driver', 'enable_wallet_transfer_owner', 'show_wallet_feature_on_mobile_app', 'show_wallet_feature_for_driver', 'show_wallet_feature_for_owner'];
const TRANSPORT_LIKE_FLAGS = ['enable_bus_service', 'enable_shipment_load_feature', 'enable_shipment_unload_feature', 'enable_digital_signature', 'enable_eta_price_on_complete', 'enable_secondary_ride', 'enable_my_route_booking_feature', 'can_round_the_bill_values'];
const customization = z.object({
    ...only(flagKeys(DEFAULT_CUSTOMIZATION), (k) => !/color|_bg$|side_text|theme_mode|currency|country_code/.test(k)),
    ...Object.fromEntries([...WALLET_LIKE_FLAGS, ...TRANSPORT_LIKE_FLAGS].map((k) => [k, flag])), // the panel's Customization page still sends these
    admin_theme_color: color, landing_theme_color: color, sidebar_text_color: color, disp_sidebar_bg: color, disp_side_text: color, primary_color: color, accent_color: color,
    theme_mode: z.enum(['light', 'dark']),
    default_currency_code_for_mobile_app: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'must be a 3-letter currency code'),
    currency_symbol: text(4),
    default_country_code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, 'must be a country code like IN'),
    logos: mediaMap, favicons: mediaMap,
    logo: media, favicon: media,
}).partial();

const transportRide = z.object({
    ...Object.fromEntries(TRANSPORT_LIKE_FLAGS.map((k) => [k, flag])),
    trip_dispatch_type: z.union([z.string(), z.number()]).transform((v, ctx) => (['1', '2', '3'].includes(String(v).trim()) ? String(v).trim() : fail(ctx, 'must be 1 (one by one), 2 (broadcast) or 3 (smart batch)'))),
    dispatch_batch_size: num({ min: 1, max: 10, int: true }),
    dispatch_cross_zone: flag,
    maximum_time_for_accept_reject_bidding_ride: num({ min: 5, max: 3600, int: true }),
    maximum_time_for_find_drivers_for_bitting_ride: num({ min: 10, max: 3600, int: true }),
    maximum_time_for_find_drivers_for_regular_ride: num({ min: 10, max: 3600, int: true }),
    trip_accept_reject_duration_for_driver: num({ min: 5, max: 300, int: true }),
    driver_search_radius: num({ min: 0.5, max: 200 }),
    driver_search_max_radius: num({ min: 0.5, max: 200 }),
    driver_max_gps_accuracy: num({ min: 0, max: 5000, int: true }),
    dispatch_eta_sort: flag,
    dispatch_suggest_alternative: flag,
    dispatch_alternative_after_seconds: num({ min: 5, max: 300, int: true }),
    dispatch_eta_candidates: num({ min: 1, max: 10, int: true }),
    driver_search_expand_seconds: num({ min: 0, max: 600, int: true }),
    bidding_ride_maximum_distance: num({ min: 1, max: 1000 }),
    user_can_make_a_ride_after_x_miniutes: num({ min: 0, max: 1440, int: true }),
    minimum_time_for_search_drivers_for_schedule_ride: num({ min: 0, max: 168 }),
    minimum_time_for_starting_trip_drivers_for_schedule_ride: num({ min: 0, max: 1440, int: true }),
    max_dist_secondary_ride: num({ min: 0, max: 100 }),
    how_many_times_a_driver_can_enable_the_my_route_booking_per_day: num({ min: 0, max: 50, int: true }),
}).partial();

const bidRide = z.object({
    bidding_low_percentage: num({ min: 0, max: 100 }), bidding_high_percentage: num({ min: 0, max: 500 }), bidding_amount_increase_or_decrease: num({ min: 0, max: 10_000 }),
    user_bidding_low_percentage: num({ min: 0, max: 100 }), user_bidding_high_percentage: num({ min: 0, max: 500 }), user_bidding_amount_increase_or_decrease: num({ min: 0, max: 10_000 }),
    user_fare_increase_wait_minutes: num({ min: 0, max: 60 }),
}).partial();

const wallet = z.object({
    ...Object.fromEntries(['minimum_wallet_amount_for_transfer', 'driver_wallet_minimum_amount_to_get_an_order', 'owner_wallet_minimum_amount_to_get_an_order', 'minimum_amount_added_to_wallet'].map((k) => [k, num({ min: 0, max: 1_000_000 })])),
    joining_bonus_for_user: num({ min: 0, max: 100_000 }), joining_bonus_for_driver: num({ min: 0, max: 100_000 }),
    enable_joining_bonus: flag,
    ...Object.fromEntries(WALLET_LIKE_FLAGS.map((k) => [k, flag])),
}).partial();

const tip = z.object({ enable_tips: flag, min_tip_amount: num({ min: 0, max: 10_000 }) }).partial();

/** category -> where it lives. `store` picks the document, `key` the section in it. */
export const CATEGORIES = Object.freeze({
    general: { store: 'business', key: 'general', resource: 'taxi_settings', schema: general, defaults: DEFAULT_GENERAL },
    customize: { store: 'business', key: 'customization', resource: 'taxi_settings', schema: customization, defaults: DEFAULT_CUSTOMIZATION },
    customization: { store: 'business', key: 'customization', resource: 'taxi_settings', schema: customization, defaults: DEFAULT_CUSTOMIZATION }, // old name
    'transport-ride': { store: 'business', key: 'transport_ride', resource: 'taxi_settings', schema: transportRide, defaults: DEFAULT_TRANSPORT_RIDE },
    'bid-ride': { store: 'business', key: 'bid_ride', resource: 'taxi_settings', schema: bidRide, defaults: DEFAULT_BID_RIDE },
    wallet: { store: 'app', key: 'wallet_setting', resource: 'taxi_finance', schema: wallet, defaults: DEFAULT_WALLET },
    tip: { store: 'app', key: 'tip_setting', resource: 'taxi_finance', schema: tip, defaults: DEFAULT_TIP },
});

export const categoryOf = (name) => (Object.hasOwn(CATEGORIES, name) ? CATEGORIES[name] : null);

/** Input keys the category does not know (they are dropped on save). */
export const ignoredKeys = (category, input) => Object.keys(input || {}).filter((k) => !(k in category.schema.shape));

/** Keys that hold an image the service may have to turn from an inline image into a stored file. */
export const IMAGE_FIELDS = Object.freeze({ general: ['logo', 'favicon', 'brand_logo'], customization: ['logo', 'favicon'] });
