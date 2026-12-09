import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { TaxiServiceLocation, TaxiZone, TaxiAirport } from './models/geo.models.js';
import { TaxiSetPrice, TaxiSurgeSlot, TaxiRideInsurancePlan } from './models/pricing.models.js';
import { zoneGeometry, ringFromPoints, pointsFromRing, latLng } from './geo.js';
import { ok, parse, oid, qs, pageOf, paginatorOf, withId, flag, money, idOrNone, adminChain, needAny, readGuard } from './lib.js';

/** Zones, service locations and airports (the places a taxi platform operates in). */

const READ = ['taxi_pricing', 'taxi_rides', 'taxi_drivers'];
const WRITE = 'taxi_pricing';
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const blank = (schema) => z.preprocess((v) => (v === '' ? null : v), schema.nullable());
const numOrNull = (min = 0, max = 10_000_000) => blank(z.coerce.number().finite().min(min).max(max)).optional();
const text = (max) => z.string().trim().max(max);
const statusOf = (b) => (b.status !== undefined ? String(b.status) : b.active !== undefined ? (b.active ? 'active' : 'inactive') : undefined);
const statusField = z.enum(['active', 'inactive']);

const timezoneOk = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

// -------------------------------------------------------------------------------------------------- service locations

const locationFields = {
    name: text(120).min(2), address: text(300), country: z.union([text(80), z.object({ name: text(80) }).passthrough()]),
    currency_name: text(60), currency_symbol: text(8), currency_code: z.string().trim().length(3, 'Currency code must be 3 letters'),
    timezone: text(60).refine(timezoneOk, 'Unknown timezone'), unit: z.enum(['km', 'miles']),
    latitude: z.coerce.number().finite().min(-90).max(90), longitude: z.coerce.number().finite().min(-180).max(180),
    status: statusField, active: flag,
};
const optional = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]));
const locationCreate = z.object({ ...optional(locationFields), name: locationFields.name });
const locationPatch = z.object(optional(locationFields));

const locationDoc = (b, base = {}) => {
    const name = b.name ?? base.name;
    const latitude = b.latitude ?? base.latitude ?? 22.7196;
    const longitude = b.longitude ?? base.longitude ?? 75.8577;
    const code = String(b.currency_code ?? base.currency_code ?? 'INR').toUpperCase();
    const status = statusOf(b) ?? base.status ?? 'active';
    return {
        name, service_location_name: name,
        address: b.address ?? base.address ?? '',
        country: b.country ?? base.country ?? 'India',
        currency_name: b.currency_name ?? base.currency_name ?? code,
        currency_symbol: b.currency_symbol ?? base.currency_symbol ?? '₹',
        currency_code: code,
        timezone: b.timezone ?? base.timezone ?? 'Asia/Kolkata',
        unit: b.unit ?? base.unit ?? 'km',
        latitude, longitude, location: { type: 'Point', coordinates: [longitude, latitude] },
        status, active: status === 'active',
    };
};

const publicLocation = (l) => ({
    _id: l._id, id: String(l._id), name: l.name, service_location_name: l.service_location_name || l.name, country: l.country,
    currency_symbol: l.currency_symbol, currency_code: l.currency_code, timezone: l.timezone, unit: l.unit,
    latitude: l.latitude, longitude: l.longitude,
});

export const liveFilter = { active: { $ne: false }, status: { $nin: ['inactive', 0] } };

export const listLocations = async ({ audience = 'admin', query = {}, page = 1, limit = 100 } = {}) => {
    const filter = audience === 'admin' ? {} : { ...liveFilter };
    const search = qs(query, 'search', 80);
    if (search) filter.name = new RegExp(esc(search), 'i');
    const [rows, total] = await Promise.all([
        TaxiServiceLocation.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        TaxiServiceLocation.countDocuments(filter),
    ]);
    return { results: rows.map((r) => (audience === 'admin' ? withId(r) : publicLocation(r))), paginator: paginatorOf(total, page, limit) };
};

export const createServiceLocationsRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', readGuard(auth, READ), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query);
        ok(res, await listLocations({ audience: req.audience, query: req.query, page, limit }));
    }));

    // Closest first, for the driver sign-up and the booking screen. Public, active only, bounded.
    r.get('/nearby', asyncHandler(async (req, res) => {
        const latText = qs(req.query, 'latitude', 20); const lngText = qs(req.query, 'longitude', 20);
        const lat = latText === '' ? NaN : Number(latText); const lng = lngText === '' ? NaN : Number(lngText);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw ApiError.badRequest('Valid latitude and longitude are required');
        const maxDistance = Math.min(Math.max(Number(qs(req.query, 'maxDistance', 10)) || 50_000, 100), 500_000);
        const limit = Math.min(Math.max(Number.parseInt(qs(req.query, 'limit', 4), 10) || 20, 1), 50);
        const rows = await TaxiServiceLocation.find({ ...liveFilter, location: { $near: { $geometry: { type: 'Point', coordinates: [lng, lat] }, $maxDistance: maxDistance } } }).limit(limit).lean();
        ok(res, { results: rows.map(publicLocation) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(locationCreate, req.body);
        const dup = await TaxiServiceLocation.exists({ name: new RegExp(`^${esc(body.name)}$`, 'i') });
        if (dup) throw ApiError.conflict('A service location with this name already exists');
        const doc = await TaxiServiceLocation.create(locationDoc(body));
        await recordAudit(req, 'taxi.service_location.create', { entity: 'taxi_service_location', entityId: doc._id, after: { name: doc.name } });
        ok(res, withId(doc.toObject()), 'Service location created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'service location id');
        const body = parse(locationPatch, req.body);
        const cur = await TaxiServiceLocation.findById(id);
        if (!cur) throw ApiError.notFound('Service location not found');
        if (body.name && body.name.toLowerCase() !== String(cur.name).toLowerCase()) {
            if (await TaxiServiceLocation.exists({ _id: { $ne: id }, name: new RegExp(`^${esc(body.name)}$`, 'i') })) throw ApiError.conflict('A service location with this name already exists');
        }
        cur.set(locationDoc(body, cur.toObject()));
        await cur.save();
        await recordAudit(req, 'taxi.service_location.update', { entity: 'taxi_service_location', entityId: id, after: { name: cur.name, status: cur.status } });
        ok(res, withId(cur.toObject()), 'Service location updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'service location id');
        const cur = await TaxiServiceLocation.findById(id).lean();
        if (!cur) throw ApiError.notFound('Service location not found');
        const [zones, airports, prices] = await Promise.all([
            TaxiZone.countDocuments({ service_location_id: id }), TaxiAirport.countDocuments({ service_location_id: id }), TaxiSetPrice.countDocuments({ service_location_id: id }),
        ]);
        if (zones || airports || prices) throw ApiError.conflict(`This service location is still used by ${zones} zone(s), ${airports} airport(s) and ${prices} fare rule(s). Remove those first, or switch it to inactive.`);
        await TaxiServiceLocation.deleteOne({ _id: id });
        await recordAudit(req, 'taxi.service_location.delete', { entity: 'taxi_service_location', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'Service location deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- zones

const place = z.object({
    name: text(80), image: text(500).optional(), address: text(300).optional(), active: z.boolean().optional(),
    location: z.object({ lat: z.coerce.number(), lng: z.coerce.number() }).optional(), lat: z.coerce.number().optional(), lng: z.coerce.number().optional(),
}).passthrough();

const zoneFields = {
    name: text(80).min(2), service_location_id: idOrNone,
    unit: z.union([z.enum(['km', 'miles']), z.literal('')]),
    peak_zone_ride_count: numOrNull(0, 100_000), peak_zone_radius: numOrNull(0, 1000), peak_zone_selection_duration: numOrNull(0, 100_000),
    peak_zone_duration: numOrNull(0, 100_000), peak_zone_surge_percentage: numOrNull(0, 300),
    ride_surge_enabled: z.boolean(),
    maximum_distance_for_regular_rides: numOrNull(0, 10_000), maximum_distance_for_outstation_rides: numOrNull(0, 10_000),
    status: statusField, active: flag, boundary_mode: z.enum(['polygon', 'circle']),
    coordinates: z.array(latLng).max(500), circle_center: latLng, circle_radius_meters: z.coerce.number().finite(),
    popular_places: z.array(place).max(50),
};
const zoneCreate = z.object({ ...optional(zoneFields), name: zoneFields.name });
const zonePatch = z.object(optional(zoneFields));

/** Landmarks: a place with no name or no coordinates is dropped; 0,0 is an empty form field; at most 12. */
const cleanPlaces = (value) => (Array.isArray(value) ? value : []).map((raw) => {
    const la = Number(raw?.location?.lat ?? raw?.lat); const lo = Number(raw?.location?.lng ?? raw?.lng);
    const name = String(raw?.name || '').trim();
    if (!name || !Number.isFinite(la) || !Number.isFinite(lo) || (la === 0 && lo === 0)) return null;
    return { name, image: String(raw?.image || '').trim(), address: String(raw?.address || '').trim(), location: { lat: la, lng: lo }, active: raw?.active !== false };
}).filter(Boolean).slice(0, 12);

const serializeZone = (z, location = null) => ({
    _id: z._id, id: String(z._id), name: z.name || '',
    service_location_id: z.service_location_id ? String(z.service_location_id._id || z.service_location_id) : '',
    service_location_name: location?.name || z.service_location_id?.name || '',
    unit: z.unit || 'km',
    peak_zone_ride_count: z.peak_zone_ride_count, peak_zone_radius: z.peak_zone_radius, peak_zone_selection_duration: z.peak_zone_selection_duration,
    peak_zone_duration: z.peak_zone_duration, peak_zone_surge_percentage: z.peak_zone_surge_percentage,
    ride_surge_enabled: Boolean(z.ride_surge_enabled),
    maximum_distance_for_regular_rides: z.maximum_distance_for_regular_rides, maximum_distance_for_outstation_rides: z.maximum_distance_for_outstation_rides,
    active: z.active !== false, status: z.status || (z.active === false ? 'inactive' : 'active'),
    boundary_mode: z.boundary_mode || 'polygon',
    circle_center: Number.isFinite(Number(z.circle_center?.lat)) && Number.isFinite(Number(z.circle_center?.lng)) ? { lat: Number(z.circle_center.lat), lng: Number(z.circle_center.lng) } : null,
    circle_radius_meters: Number.isFinite(Number(z.circle_radius_meters)) ? Number(z.circle_radius_meters) : null,
    coordinates: pointsFromRing(z.geometry?.coordinates?.[0]),
    popular_places: cleanPlaces(z.popular_places),
    createdAt: z.createdAt, updatedAt: z.updatedAt,
});

/** What a customer or driver app may see of a zone: the shape and name, never the admin's tuning numbers. */
const publicZone = (z) => ({
    _id: z._id, id: String(z._id), name: z.name || '',
    service_location_id: z.service_location_id ? String(z.service_location_id) : '',
    unit: z.unit || 'km', boundary_mode: z.boundary_mode || 'polygon',
    circle_center: z.circle_center?.lat != null ? { lat: z.circle_center.lat, lng: z.circle_center.lng } : null,
    circle_radius_meters: z.circle_radius_meters ?? null,
    coordinates: pointsFromRing(z.geometry?.coordinates?.[0]),
    popular_places: cleanPlaces(z.popular_places).filter((p) => p.active),
    status: 'active', active: true,
});

const zoneNumbers = (b) => Object.fromEntries(['peak_zone_ride_count', 'peak_zone_radius', 'peak_zone_selection_duration', 'peak_zone_duration', 'peak_zone_surge_percentage',
    'maximum_distance_for_regular_rides', 'maximum_distance_for_outstation_rides'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));

const assertLocationExists = async (id) => {
    if (id && !(await TaxiServiceLocation.exists({ _id: id }))) throw ApiError.badRequest('Unknown service location');
};

const withLocation = async (zone) => {
    const loc = zone.service_location_id ? await TaxiServiceLocation.findById(zone.service_location_id).select('name').lean() : null;
    return serializeZone(zone, loc);
};

export const createZonesRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', readGuard(auth, READ), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const isAdmin = req.audience === 'admin';
        const filter = isAdmin ? {} : { ...liveFilter };
        const slId = qs(req.query, 'service_location_id', 24);
        if (slId) filter.service_location_id = oid(slId, 'service location id');
        const [rows, total] = await Promise.all([TaxiZone.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiZone.countDocuments(filter)]);
        let results;
        if (isAdmin) {
            const locs = new Map((await TaxiServiceLocation.find({ _id: { $in: rows.map((z) => z.service_location_id).filter(Boolean) } }).select('name').lean()).map((l) => [String(l._id), l]));
            results = rows.map((z) => serializeZone(z, locs.get(String(z.service_location_id))));
        } else results = rows.map(publicZone);
        ok(res, { results, paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(zoneCreate, req.body);
        await assertLocationExists(body.service_location_id);
        const status = statusOf(body) ?? 'active';
        const zone = await TaxiZone.create({
            name: body.name, service_location_id: body.service_location_id ?? null, unit: body.unit || 'km',
            ...zoneNumbers(body), ride_surge_enabled: body.ride_surge_enabled === true,
            active: status === 'active', status, popular_places: cleanPlaces(body.popular_places), ...zoneGeometry(body),
        });
        await recordAudit(req, 'taxi.zone.create', { entity: 'taxi_zone', entityId: zone._id, after: { name: zone.name } });
        ok(res, await withLocation(zone.toObject()), 'Zone created', 201);
    }));

    r.patch('/:id/toggle-status', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'zone id');
        const zone = await TaxiZone.findById(id);
        if (!zone) throw ApiError.notFound('Zone not found');
        zone.active = !zone.active; zone.status = zone.active ? 'active' : 'inactive';
        await zone.save();
        await recordAudit(req, 'taxi.zone.toggle', { entity: 'taxi_zone', entityId: id, after: { status: zone.status } });
        ok(res, await withLocation(zone.toObject()), `Zone ${zone.status}`);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'zone id');
        const body = parse(zonePatch, req.body);
        const zone = await TaxiZone.findById(id);
        if (!zone) throw ApiError.notFound('Zone not found');
        if (body.name !== undefined) zone.name = body.name;
        if (body.service_location_id !== undefined) { await assertLocationExists(body.service_location_id); zone.service_location_id = body.service_location_id; }
        if (body.unit !== undefined) zone.unit = body.unit || 'km';
        for (const [k, v] of Object.entries(zoneNumbers(body))) zone[k] = v;
        if (body.ride_surge_enabled !== undefined) zone.ride_surge_enabled = body.ride_surge_enabled === true;
        const status = statusOf(body);
        if (status !== undefined) { zone.status = status; zone.active = status === 'active'; }
        if (body.popular_places !== undefined) zone.popular_places = cleanPlaces(body.popular_places);
        if (body.coordinates !== undefined || body.boundary_mode !== undefined || body.circle_center !== undefined || body.circle_radius_meters !== undefined) {
            zone.set(zoneGeometry(body, zone.toObject()));
        }
        await zone.save();
        await recordAudit(req, 'taxi.zone.update', { entity: 'taxi_zone', entityId: id, after: { name: zone.name, status: zone.status } });
        ok(res, await withLocation(zone.toObject()), 'Zone updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'zone id');
        const cur = await TaxiZone.findById(id).lean();
        if (!cur) throw ApiError.notFound('Zone not found');
        const [prices, airports, slots, plans] = await Promise.all([
            TaxiSetPrice.countDocuments({ zone_id: id }), TaxiAirport.countDocuments({ zone_id: id }),
            TaxiSurgeSlot.countDocuments({ zone_ids: id }), TaxiRideInsurancePlan.countDocuments({ zone_ids: id }),
        ]);
        if (prices || airports || slots || plans) throw ApiError.conflict(`This zone is still used by ${prices} fare rule(s), ${airports} airport(s), ${slots} surge slot(s) and ${plans} insurance plan(s). Remove those first, or switch the zone to inactive.`);
        await TaxiZone.deleteOne({ _id: id });
        await recordAudit(req, 'taxi.zone.delete', { entity: 'taxi_zone', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'Zone deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- airports

const airportFields = {
    name: text(120).min(2), code: text(8), service_location_id: idOrNone, zone_id: idOrNone,
    terminal: text(80), address: text(300), contact_number: text(30),
    latitude: blank(z.coerce.number().min(-90).max(90)), longitude: blank(z.coerce.number().min(-180).max(180)),
    boundary_coordinates: z.array(latLng).max(500),
    airport_surge: blank(money), support_airport_fee: blank(money), status: statusField, active: flag,
};
const airportCreate = z.object({ ...optional(airportFields), name: airportFields.name, service_location_id: idOrNone.refine((v) => !!v, 'Service location is required') });
const airportPatch = z.object(optional(airportFields));

const serializeAirport = (a, loc, zone) => ({
    _id: a._id, id: String(a._id), name: a.name || '', code: a.code || '',
    service_location_id: a.service_location_id ? { _id: a.service_location_id, name: loc?.name || '', country: loc?.country || '' } : null,
    zone_id: a.zone_id ? { _id: a.zone_id, name: zone?.name || '' } : null,
    terminal: a.terminal || '', address: a.address || '', contact_number: a.contact_number || '',
    latitude: a.latitude, longitude: a.longitude, boundary_coordinates: pointsFromRing(a.boundary?.coordinates?.[0]),
    airport_surge: Number(a.airport_surge ?? 0), support_airport_fee: Number(a.support_airport_fee ?? 0),
    status: a.status || (a.active === false ? 'inactive' : 'active'), active: a.active !== false, createdAt: a.createdAt, updatedAt: a.updatedAt,
});

const airportRows = async (rows) => {
    const [locs, zones] = await Promise.all([
        TaxiServiceLocation.find({ _id: { $in: rows.map((a) => a.service_location_id).filter(Boolean) } }).select('name country').lean(),
        TaxiZone.find({ _id: { $in: rows.map((a) => a.zone_id).filter(Boolean) } }).select('name').lean(),
    ]);
    const L = new Map(locs.map((l) => [String(l._id), l])); const Z = new Map(zones.map((z) => [String(z._id), z]));
    return rows.map((a) => serializeAirport(a, L.get(String(a.service_location_id)), Z.get(String(a.zone_id))));
};

const airportDoc = (b, base = {}) => {
    const out = {};
    for (const k of ['name', 'terminal', 'address', 'contact_number']) if (b[k] !== undefined) out[k] = b[k];
    if (b.code !== undefined) out.code = b.code.toUpperCase();
    if (b.service_location_id !== undefined) out.service_location_id = b.service_location_id;
    if (b.zone_id !== undefined) out.zone_id = b.zone_id;
    if (b.airport_surge !== undefined) out.airport_surge = b.airport_surge ?? 0;
    if (b.support_airport_fee !== undefined) out.support_airport_fee = b.support_airport_fee ?? 0;
    const status = statusOf(b);
    if (status !== undefined) { out.status = status; out.active = status === 'active'; }
    const latitude = b.latitude !== undefined ? b.latitude : base.latitude ?? null;
    const longitude = b.longitude !== undefined ? b.longitude : base.longitude ?? null;
    if (b.latitude !== undefined || b.longitude !== undefined) {
        if ((latitude === null) !== (longitude === null)) throw ApiError.badRequest('Give both latitude and longitude, or neither');
        out.latitude = latitude; out.longitude = longitude;
        out.location = latitude !== null ? { type: 'Point', coordinates: [longitude, latitude] } : undefined;
    }
    if (b.boundary_coordinates !== undefined) out.boundary = b.boundary_coordinates.length >= 3 ? { type: 'Polygon', coordinates: [ringFromPoints(b.boundary_coordinates, 'Airport boundary')] } : undefined;
    return out;
};

const assertAirportRefs = async (b) => {
    await assertLocationExists(b.service_location_id);
    if (b.zone_id && !(await TaxiZone.exists({ _id: b.zone_id }))) throw ApiError.badRequest('Unknown zone');
};

export const createAirportsRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', adminChain(auth), needAny(READ, 'read'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const filter = {};
        const slId = qs(req.query, 'service_location_id', 24);
        if (slId) filter.service_location_id = oid(slId, 'service location id');
        const [rows, total] = await Promise.all([TaxiAirport.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiAirport.countDocuments(filter)]);
        const airports = await airportRows(rows);
        ok(res, { airports, results: airports, paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(airportCreate, req.body);
        await assertAirportRefs(body);
        const doc = await TaxiAirport.create(airportDoc(body));
        await recordAudit(req, 'taxi.airport.create', { entity: 'taxi_airport', entityId: doc._id, after: { name: doc.name } });
        ok(res, (await airportRows([doc.toObject()]))[0], 'Airport created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'airport id');
        const body = parse(airportPatch, req.body);
        const cur = await TaxiAirport.findById(id);
        if (!cur) throw ApiError.notFound('Airport not found');
        await assertAirportRefs(body);
        cur.set(airportDoc(body, cur.toObject()));
        await cur.save();
        await recordAudit(req, 'taxi.airport.update', { entity: 'taxi_airport', entityId: id, after: { name: cur.name, status: cur.status } });
        ok(res, (await airportRows([cur.toObject()]))[0], 'Airport updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'airport id');
        const cur = await TaxiAirport.findByIdAndDelete(id).lean();
        if (!cur) throw ApiError.notFound('Airport not found');
        await recordAudit(req, 'taxi.airport.delete', { entity: 'taxi_airport', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'Airport deleted');
    }));
    return r;
};
