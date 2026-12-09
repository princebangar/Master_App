import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { mostSpecificFirst, zoneContains, haversineKm } from '../../../../core/zones/geo.js';
import { FoodZone } from '../admin/pricingConfig.models.js';

/**
 * Public delivery zones (no sign-in: the customer app picks its zone before login, a restaurant picks one at sign-up).
 *
 *   GET /v1/food/zones/public                      active zones for dropdowns (no boundary)
 *   GET /v1/food/zones/detect?lat=&lng=            { status: IN_SERVICE|OUT_OF_SERVICE, zoneId, zone }
 *   GET /v1/food/zones/nearby?lat=&lng=&radiusKm=  active zones with their boundary (for the hotspot map), nearest first when a point is given
 *
 * Detect uses the same rule as checkout and dispatch (most specific zone wins, polygon and circle zones), so the app
 * never shows a zone the order would then not be placed in.
 */
const ZONE_FIELDS = 'name zoneName serviceLocation country unit isActive coordinates boundary_mode circle_center circle_radius_meters createdAt';

const coordOf = (v, min, max) => {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : NaN;
};
const pointOf = (query, { required }) => {
    const lat = coordOf(query.lat ?? query.latitude, -90, 90);
    const lng = coordOf(query.lng ?? query.longitude, -180, 180);
    if (lat === null && lng === null && !required) return null;
    if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) throw ApiError.badRequest('lat and lng are required (valid coordinates)');
    return { lat, lng };
};

/** Rough centre of a zone, for "nearest first". */
const centreOf = (z) => {
    if (z.boundary_mode === 'circle' && z.circle_center) {
        const lat = Number(z.circle_center.latitude ?? z.circle_center.lat); const lng = Number(z.circle_center.longitude ?? z.circle_center.lng);
        return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    }
    const ring = (z.coordinates || []).filter((p) => Number.isFinite(Number(p?.latitude)) && Number.isFinite(Number(p?.longitude)));
    if (!ring.length) return null;
    return { lat: ring.reduce((s, p) => s + Number(p.latitude), 0) / ring.length, lng: ring.reduce((s, p) => s + Number(p.longitude), 0) / ring.length };
};
const view = (z) => ({ ...z, _id: String(z._id), id: String(z._id), zoneName: z.zoneName || z.name });

export const createPublicZonesRouter = () => {
    const router = express.Router();

    // Zones are few and an admin edit must apply at once (an order is checked against the same zones), so no cache.
    const activeZones = () => FoodZone.find({ isActive: true }).select(ZONE_FIELDS).sort({ createdAt: 1 }).limit(2000).lean();

    router.get('/public', asyncHandler(async (_req, res) => {
        const rows = await FoodZone.find({ isActive: true }).select('name zoneName serviceLocation country').sort({ name: 1 }).limit(1000).lean();
        const zones = rows.map((z) => ({ _id: String(z._id), id: String(z._id), name: z.name, zoneName: z.zoneName || z.name, serviceLocation: z.serviceLocation || '', country: z.country }));
        sendResponse(res, 200, 'Zones fetched successfully', { zones });
    }));

    router.get('/detect', asyncHandler(async (req, res) => {
        const { lat, lng } = pointOf(req.query, { required: true });
        const hit = mostSpecificFirst(await activeZones()).find((z) => zoneContains(z, lat, lng));
        res.setHeader('Cache-Control', 'no-store');
        if (!hit) return sendResponse(res, 200, 'Out of service', { status: 'OUT_OF_SERVICE', zoneId: null, zone: null });
        return sendResponse(res, 200, 'Zone detected', { status: 'IN_SERVICE', zoneId: String(hit._id), zone: view(hit) });
    }));

    router.get('/nearby', asyncHandler(async (req, res) => {
        const point = pointOf(req.query, { required: false });
        const radius = Number(req.query.radiusKm);
        let zones = (await activeZones()).map((z) => {
            const c = centreOf(z);
            const distanceKm = point && c ? Math.round(haversineKm(point.lat, point.lng, c.lat, c.lng) * 100) / 100 : null;
            return { ...view(z), distanceKm, containsPoint: point ? zoneContains(z, point.lat, point.lng) : undefined };
        });
        if (point) {
            if (Number.isFinite(radius) && radius > 0) zones = zones.filter((z) => z.containsPoint || (z.distanceKm !== null && z.distanceKm <= Math.min(radius, 500)));
            zones.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
        }
        sendResponse(res, 200, 'Nearby zones fetched', { zones });
    }));

    return router;
};
