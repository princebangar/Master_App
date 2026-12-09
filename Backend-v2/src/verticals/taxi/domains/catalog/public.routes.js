import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { TaxiZone, TaxiServiceLocation } from './models/geo.models.js';
import { TaxiGoodsType } from './models/vehicle.models.js';
import { TaxiSetPrice } from './models/pricing.models.js';
import { listLocations, liveFilter } from './geo.routes.js';
import { listPublicVehicles, listPublicModules, publicGoods, goodsLive } from './vehicles.routes.js';
import { listSetPrices } from './pricing.routes.js';
import { ok, qs, isId, oid, pageOf, paginatorOf } from './lib.js';

/**
 * What the customer and driver apps read before (or without) signing in: vehicle types, app modules, goods types, service
 * locations, public tariffs and a zone's landmarks. Active records only, safe fields only, no admin numbers.
 */

/** The active zone whose boundary contains a point, or null. */
export const zoneAt = async (lat, lng) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return TaxiZone.findOne({
        active: { $ne: false }, status: { $ne: 'inactive' },
        geometry: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [lng, lat] } } },
    }).select('_id name popular_places').lean();
};

const num = (query, key) => { const v = qs(query, key, 24); return v === '' ? NaN : Number(v); };

export const createUserCatalogRouter = ({ limiters }) => {
    const r = express.Router();
    r.use(limiters.apiRateLimiter);

    // ?appModuleId= narrows to one home-screen module; ?zoneId= (or ?lat=&lng=) to the vehicles priced in that zone.
    r.get('/vehicle-types', asyncHandler(async (req, res) => {
        const moduleId = qs(req.query, 'appModuleId', 24);
        if (moduleId && !isId(moduleId)) throw ApiError.badRequest('Invalid app module id');
        let zoneId = qs(req.query, 'zoneId', 24);
        if (zoneId && !isId(zoneId)) throw ApiError.badRequest('Invalid zone id');
        if (!zoneId) { const z = await zoneAt(num(req.query, 'lat'), num(req.query, 'lng')); zoneId = z ? String(z._id) : ''; }
        const results = await listPublicVehicles({ appModuleId: moduleId ? oid(moduleId) : null, zoneId: zoneId ? oid(zoneId) : null, transportType: qs(req.query, 'transport_type', 20) });
        ok(res, { results, paginator: paginatorOf(results.length, 1, Math.max(results.length, 1)) });
    }));

    r.get('/app-modules', asyncHandler(async (_req, res) => ok(res, { results: await listPublicModules() })));

    r.get('/goods-types', asyncHandler(async (_req, res) => {
        const rows = await TaxiGoodsType.find({ ...goodsLive }).sort({ createdAt: -1 }).limit(100).lean();
        ok(res, { results: rows.map(publicGoods) });
    }));

    r.get('/service-locations', asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query);
        ok(res, await listLocations({ audience: 'public', query: req.query, page, limit }));
    }));

    // Public tariffs: live ride rules, the fare inputs an app needs for a preview, nothing about commissions.
    r.get('/set-prices', asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query);
        const data = await listSetPrices({ audience: 'public', query: req.query, page, limit });
        ok(res, data, 'OK', 200, { results: data.results });
    }));

    // The landmarks an admin set for whichever zone the point falls in. Empty (never an error) outside every zone.
    r.get('/popular-places', asyncHandler(async (req, res) => {
        const zone = await zoneAt(num(req.query, 'lat'), num(req.query, 'lng'));
        const places = (zone?.popular_places || []).filter((p) => p.active !== false && p.name && p.location?.lat != null);
        ok(res, { zoneId: zone ? String(zone._id) : null, zoneName: zone?.name || '', places });
    }));
    return r;
};

export const createDriverCatalogRouter = ({ limiters }) => {
    const r = express.Router();
    r.use(limiters.apiRateLimiter);
    r.get('/service-locations', asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query);
        ok(res, await listLocations({ audience: 'public', query: req.query, page, limit }));
    }));
    return r;
};

/** `/types/:locationId?transport_type=`: the vehicle types an admin has priced in a service location. */
export const createLocationTypesRouter = ({ limiters }) => {
    const r = express.Router();
    r.use(limiters.apiRateLimiter);
    r.get('/:locationId', asyncHandler(async (req, res) => {
        const locationId = oid(req.params.locationId, 'service location id');
        if (!(await TaxiServiceLocation.exists({ _id: locationId, ...liveFilter }))) throw ApiError.notFound('Service location not found');
        const zoneIds = (await TaxiZone.find({ service_location_id: locationId, ...liveFilter }).select('_id').lean()).map((z) => z._id);
        const rules = await TaxiSetPrice.find({
            $or: [{ service_location_id: locationId }, { zone_id: { $in: zoneIds } }],
            active: { $in: [1, true] }, status: { $in: ['active', null] }, pricing_scope: { $in: ['ride', null] },
        }).select('vehicle_type').lean();
        const priced = new Set(rules.map((p) => String(p.vehicle_type)).filter(Boolean));
        const all = await listPublicVehicles({ transportType: qs(req.query, 'transport_type', 20) });
        const results = all.filter((v) => priced.has(String(v.id)));
        ok(res, { results, vehicle_types: results });
    }));
    return r;
};
