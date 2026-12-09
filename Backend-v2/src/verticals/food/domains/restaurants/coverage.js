import { detectZoneId, haversineKm } from '../../../../core/zones/geo.js';
import { ttlMemo } from '../../../../platform/cache/ttlMemo.js';
import { FoodZone, FoodServiceRadiusSettings } from '../admin/pricingConfig.models.js';
import { resolveEffectiveServiceRadius, normalizeServiceRadiusSettings } from './serviceRadius.js';

/**
 * Which restaurants serve a customer's point on the map, by the SAME rules the cart quote and order placement use:
 * the point must be inside a zone the admin drew, the restaurant must belong to that zone, and the point must be inside
 * the restaurant's delivery radius (its own, capped by the platform ceiling, or the platform default).
 *
 * The listing uses straight-line distance (it cannot call a road-distance service for every restaurant on every page
 * load). Road distance is never shorter than straight-line, so the list can only ever be a little generous at the very
 * edge of a radius; the cart quote, which measures the road, stays the final word.
 *
 * Without a point (a guest who has not chosen a location yet) nothing is filtered. On a platform that has drawn no zones
 * nothing is filtered either, so a new site is not empty until someone finds the zone screen.
 */
// The drawn zones and the platform radius change only when an admin edits them, but every list, search and dish feed needs them:
// kept for 30 s in this process instead of two database round trips on every customer request.
const activeZones = ttlMemo(30_000, () => FoodZone.find({ isActive: true }).select('_id coordinates boundary_mode circle_center circle_radius_meters isActive').lean());
const platformRadius = ttlMemo(30_000, async () => {
    try {
        return normalizeServiceRadiusSettings(await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean());
    } catch {
        return normalizeServiceRadiusSettings(null);
    }
});

export const loadCoverage = async (from) => {
    if (!from) return { applies: false, from: null, zoneId: null, outside: false, radiusSettings: null };
    const [zones, radiusSettings] = await Promise.all([activeZones(), platformRadius()]);
    if (!zones.length) return { applies: false, from, zoneId: null, outside: false, radiusSettings: null };
    const zoneId = detectZoneId(zones, [from.lng, from.lat]);
    return { applies: true, from, zoneId, outside: !zoneId, radiusSettings };
};

/** The straight-line km from the customer to a restaurant, or null when either has no map pin. */
export const distanceTo = (coverage, restaurant) => {
    const c = restaurant?.location?.coordinates;
    if (!coverage?.from || !Array.isArray(c) || c.length !== 2) return null;
    return Math.round(haversineKm(coverage.from.lat, coverage.from.lng, Number(c[1]), Number(c[0])) * 10) / 10;
};

/** Does this restaurant deliver to the customer's point? */
export const servesPoint = (coverage, restaurant) => {
    if (!coverage?.applies) return true;
    if (coverage.outside) return false;
    if (restaurant.zoneId && String(restaurant.zoneId) !== coverage.zoneId) return false;
    const km = distanceTo(coverage, restaurant);
    if (km === null) return true; // a restaurant without a map pin cannot be measured; the zone check above still held
    const { radiusKm } = resolveEffectiveServiceRadius({ restaurantRadiusKm: restaurant.serviceRadiusKm, settings: coverage.radiusSettings });
    return km <= radiusKm;
};

export const OUT_OF_SERVICE_MESSAGE = "We don't deliver to this location yet. Try another address.";
