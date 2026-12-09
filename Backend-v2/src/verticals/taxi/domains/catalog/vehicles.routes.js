import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { TaxiVehicle, TaxiGoodsType, TaxiAppModule, TaxiTransportType, TaxiRideModule, VEHICLE_ICON_TYPES } from './models/vehicle.models.js';
import { TaxiSetPrice, TaxiSurgeSlot, TaxiRideInsurancePlan } from './models/pricing.models.js';
import { ok, parse, oid, qs, pageOf, paginatorOf, withId, flag, money, idList, adminChain, needAny, readGuard } from './lib.js';

/** Vehicle types, goods types, home-screen modules and transport types. */

const READ = ['taxi_pricing', 'taxi_rides', 'taxi_drivers'];
const WRITE = 'taxi_pricing';
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const text = (max) => z.string().trim().max(max);
const optional = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]));
const mediaUrl = z.string().trim().max(2_000_000); // an uploaded URL, or a data URL from the form

/** The panel and old data spell transport types loosely ("all", "both"); anything unknown means taxi. */
export const transportTypeOf = (value = '') => {
    const v = String(value || '').trim().toLowerCase();
    if (v === 'delivery' || v === 'pooling') return v;
    if (v === 'both' || v === 'all') return 'both';
    return 'taxi';
};
const deliveryCategoryOf = (value = '') => {
    const v = String(value || '').trim().toLowerCase();
    if (v === 'trucks') return 'trucks';
    if (['2wheeler', '2_wheeler', 'two_wheeler'].includes(v)) return '2wheeler';
    if (['movers', 'packers_movers', 'packers-and-movers'].includes(v)) return 'movers';
    return '';
};

// -------------------------------------------------------------------------------------------------- vehicle types

const pricingBlock = z.object({
    enabled: z.boolean().optional(), base_price: money.optional(), free_distance: money.optional(), distance_price: money.optional(),
    free_time: money.optional(), time_price: money.optional(),
}).partial();

const vehicleFields = {
    name: text(80).min(2), short_description: text(300), description: text(2000),
    transport_type: z.string().trim().max(20), dispatch_type: z.enum(['normal', 'bidding', 'both']),
    bid_step_amount: z.coerce.number().finite().min(1).max(100_000), bid_step_count: z.coerce.number().int().min(1).max(10), bid_max_increase: z.coerce.number().finite().min(0).max(1_000_000),
    icon_types: z.enum(VEHICLE_ICON_TYPES), capacity: z.coerce.number().int().min(0).max(200),
    ride_surge_amount: money, size: text(60), is_taxi: z.string().trim().max(20), is_accept_share_ride: flag,
    delivery_category: z.string().trim().max(40), delivery_distance_pricing: pricingBlock,
    image: mediaUrl, icon: mediaUrl, map_icon: mediaUrl, mapIcon: mediaUrl,
    status: flag, active: flag,
    app_modules: idList, supported_other_vehicle_types: idList, vehicle_preference: idList,
};
const vehicleCreate = z.object({ ...optional(vehicleFields), name: vehicleFields.name, transport_type: vehicleFields.transport_type.min(1, 'Transport type is required') });
const vehiclePatch = z.object(optional(vehicleFields));

const pricing = (value = {}, fallback = {}) => {
    const s = value && typeof value === 'object' ? value : {}; const d = fallback && typeof fallback === 'object' ? fallback : {};
    return {
        enabled: Boolean(s.enabled ?? d.enabled ?? false), base_price: Number(s.base_price ?? d.base_price ?? 0), free_distance: Number(s.free_distance ?? d.free_distance ?? 0),
        distance_price: Number(s.distance_price ?? d.distance_price ?? 0), free_time: Number(s.free_time ?? d.free_time ?? 0), time_price: Number(s.time_price ?? d.time_price ?? 0),
    };
};

const adminVehicle = (v) => ({
    ...v, id: String(v._id),
    status: Number(v.status ?? 1) === 0 ? 0 : 1, active: v.active !== false && Number(v.status ?? 1) !== 0, // older documents have no `active`
    icon: v.map_icon || v.icon || v.image || '', map_icon: v.map_icon || v.icon || v.image || '',
    delivery_category: v.delivery_category || '', ride_surge_amount: Number(v.ride_surge_amount || 0),
    delivery_distance_pricing: pricing(v.delivery_distance_pricing),
    app_modules: (v.app_modules || []).map(String),
    supported_vehicles: (v.supported_other_vehicle_types || []).map(String).join(','),
    icon_types_for: v.icon_types, trip_dispatch_type: v.dispatch_type, created_at: v.createdAt, updated_at: v.updatedAt,
});

/** What an app may see of a vehicle type: no admin-only fields, and bidding numbers resolved the way the app builds its buttons. */
export const publicVehicle = (v) => ({
    id: String(v._id), _id: v._id, name: v.name || '', short_description: v.short_description || '', description: v.description || '',
    transport_type: v.transport_type || 'taxi', dispatch_type: v.dispatch_type || 'normal', icon_types: v.icon_types || 'car',
    delivery_category: v.delivery_category || '', delivery_distance_pricing: pricing(v.delivery_distance_pricing),
    capacity: Number(v.capacity || 0), ride_surge_amount: Number(v.ride_surge_amount || 0),
    bidding_enabled: ['bidding', 'both'].includes(String(v.dispatch_type || 'normal')),
    bidStepAmount: Number(v.bid_step_amount || 10), bidStepCount: Number(v.bid_step_count || 4),
    bidMaxIncrease: Number(v.bid_max_increase || 0) > 0 ? Number(v.bid_max_increase) : Number(v.bid_step_amount || 10) * Number(v.bid_step_count || 4),
    image: v.image || '', map_icon: v.map_icon || v.icon || v.image || '', status: 1, active: true,
    app_modules: (v.app_modules || []).map(String),
});

const vehicleLive = { status: { $ne: 0 }, active: { $ne: false } };

/** Vehicles an admin has priced (live rule) in a zone, or null when no zone was given ("do not filter"). */
const pricedVehicleIds = async (zoneId) => {
    if (!zoneId) return null;
    const rows = await TaxiSetPrice.find({
        $or: [{ zone_id: zoneId }, { zone_id: null }],
        status: { $in: ['active', null] }, active: { $in: [1, true, null] },
    }).select('vehicle_type').lean();
    return new Set(rows.map((r) => String(r.vehicle_type)).filter(Boolean));
};

/**
 * Active vehicle types for the apps, optionally for one home-screen module (a vehicle with no modules is offered under
 * all of them) and one zone (only vehicles an admin has priced there).
 */
export const listPublicVehicles = async ({ appModuleId = null, zoneId = null, transportType = '' } = {}) => {
    const filter = { ...vehicleLive };
    if (appModuleId) filter.$or = [{ app_modules: appModuleId }, { app_modules: { $size: 0 } }, { app_modules: { $exists: false } }];
    if (transportType) { const t = transportTypeOf(transportType); filter.transport_type = t === 'both' ? 'both' : { $in: [t, 'both'] }; }
    const [rows, priced] = await Promise.all([TaxiVehicle.find(filter).sort({ createdAt: -1 }).limit(200).lean(), pricedVehicleIds(zoneId)]);
    return (priced ? rows.filter((v) => priced.has(String(v._id))) : rows).map(publicVehicle);
};

const vehicleDoc = (b, base = null) => {
    const out = {};
    const transport = b.transport_type !== undefined ? transportTypeOf(b.transport_type) : base?.transport_type;
    for (const k of ['name', 'short_description', 'description', 'dispatch_type', 'icon_types', 'size', 'image', 'bid_step_amount', 'bid_step_count', 'bid_max_increase', 'ride_surge_amount']) if (b[k] !== undefined) out[k] = b[k];
    if (b.capacity !== undefined) out.capacity = b.capacity;
    if (b.transport_type !== undefined) out.transport_type = transport;
    if (b.is_taxi !== undefined) out.is_taxi = transportTypeOf(b.is_taxi);
    if (b.is_accept_share_ride !== undefined) out.is_accept_share_ride = b.is_accept_share_ride ? 1 : 0;
    const icon = b.map_icon ?? b.mapIcon ?? b.icon;
    if (icon !== undefined) { out.icon = icon; out.map_icon = icon; if (b.image === undefined && !base?.image) out.image = icon; }
    const isDelivery = ['delivery', 'both'].includes(transport);
    if (b.delivery_category !== undefined || b.transport_type !== undefined) out.delivery_category = isDelivery ? deliveryCategoryOf(b.delivery_category ?? base?.delivery_category) : '';
    if (b.delivery_distance_pricing !== undefined || b.transport_type !== undefined) out.delivery_distance_pricing = isDelivery ? pricing(b.delivery_distance_pricing, base?.delivery_distance_pricing) : pricing();
    if (b.status !== undefined) { out.status = b.status ? 1 : 0; out.active = !!b.status; } else if (b.active !== undefined) { out.active = !!b.active; out.status = b.active ? 1 : 0; }
    for (const k of ['app_modules', 'supported_other_vehicle_types', 'vehicle_preference']) if (b[k] !== undefined) out[k] = [...new Set(b[k])];
    return out;
};

const assertVehicleName = async (name, transport, exceptId = null) => {
    if (!name) return;
    const both = transport === 'both' ? ['taxi', 'delivery', 'pooling', 'both'] : [transport, 'both'];
    const dup = await TaxiVehicle.exists({ ...(exceptId ? { _id: { $ne: exceptId } } : {}), name: new RegExp(`^${esc(name)}$`, 'i'), transport_type: { $in: both } });
    if (dup) throw ApiError.conflict('A vehicle type with this name already exists for this transport type');
};

const assertRefs = async (b) => {
    if (b.app_modules?.length && (await TaxiAppModule.countDocuments({ _id: { $in: b.app_modules } })) !== new Set(b.app_modules).size) throw ApiError.badRequest('Unknown app module');
    if (b.supported_other_vehicle_types?.length && (await TaxiVehicle.countDocuments({ _id: { $in: b.supported_other_vehicle_types } })) !== new Set(b.supported_other_vehicle_types).size) throw ApiError.badRequest('Unknown supported vehicle type');
};

export const createVehicleTypesRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    // Catalog: full admin records, or the safe projection for a customer/driver/anonymous caller (driver sign-up reads it before login).
    const list = asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        if (req.audience !== 'admin') {
            const results = await listPublicVehicles({ transportType: qs(req.query, 'transport_type', 20) });
            return ok(res, { results, paginator: paginatorOf(results.length, 1, Math.max(results.length, 1)) });
        }
        const filter = {};
        const tt = qs(req.query, 'transport_type', 20);
        if (tt) { const t = transportTypeOf(tt); filter.transport_type = t === 'both' ? 'both' : { $in: [t, 'both'] }; }
        const [rows, total] = await Promise.all([TaxiVehicle.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiVehicle.countDocuments(filter)]);
        return ok(res, { results: rows.map(adminVehicle), paginator: paginatorOf(total, page, limit) });
    });
    const guard = readGuard(auth, READ, { allowPublic: true });
    r.get('/', guard, list);
    r.get('/list', guard, list);

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(vehicleCreate, req.body);
        const doc = vehicleDoc(body);
        await assertVehicleName(doc.name, doc.transport_type);
        await assertRefs(body);
        const created = await TaxiVehicle.create({ ...doc, is_taxi: doc.is_taxi || doc.transport_type });
        await recordAudit(req, 'taxi.vehicle_type.create', { entity: 'taxi_vehicle', entityId: created._id, after: { name: created.name, transport_type: created.transport_type } });
        ok(res, adminVehicle(created.toObject()), 'Vehicle type created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'vehicle type id');
        const body = parse(vehiclePatch, req.body);
        const cur = await TaxiVehicle.findById(id);
        if (!cur) throw ApiError.notFound('Vehicle type not found');
        const doc = vehicleDoc(body, cur.toObject());
        if (doc.name !== undefined || doc.transport_type !== undefined) await assertVehicleName(doc.name ?? cur.name, doc.transport_type ?? cur.transport_type, id);
        if (body.supported_other_vehicle_types?.some((v) => v === String(id))) throw ApiError.badRequest('A vehicle type cannot support itself');
        await assertRefs(body);
        cur.set(doc);
        await cur.save();
        await recordAudit(req, 'taxi.vehicle_type.update', { entity: 'taxi_vehicle', entityId: id, after: { name: cur.name, status: cur.status } });
        ok(res, adminVehicle(cur.toObject()), 'Vehicle type updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'vehicle type id');
        const cur = await TaxiVehicle.findById(id).lean();
        if (!cur) throw ApiError.notFound('Vehicle type not found');
        const [prices, slots, plans] = await Promise.all([
            TaxiSetPrice.countDocuments({ vehicle_type: id }), TaxiSurgeSlot.countDocuments({ vehicle_type_ids: id }), TaxiRideInsurancePlan.countDocuments({ vehicle_type_ids: id }),
        ]);
        if (prices || slots || plans) throw ApiError.conflict(`This vehicle type is still used by ${prices} fare rule(s), ${slots} surge slot(s) and ${plans} insurance plan(s). Remove those first, or switch the vehicle to inactive.`);
        await TaxiVehicle.deleteOne({ _id: id });
        await recordAudit(req, 'taxi.vehicle_type.delete', { entity: 'taxi_vehicle', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'Vehicle type deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- goods types

const slotSchema = z.object({
    _id: z.string().optional(), label: text(60).optional(),
    min_kg: z.union([z.literal(''), z.null(), z.coerce.number()]).optional(), max_kg: z.union([z.literal(''), z.null(), z.coerce.number()]).optional(),
    price: z.union([z.literal(''), z.null(), z.coerce.number()]).optional(), active: z.boolean().optional(),
});

const goodsFields = {
    name: text(80).min(2), goods_type_name: text(80).min(2), goods_types_for: text(60), goods_type_for: text(60),
    active: flag, status: z.enum(['active', 'inactive']), translation_dataset: text(2000), icon: mediaUrl, weight_slots: z.array(slotSchema).max(30),
};
const goodsCreate = z.object(optional(goodsFields));
const goodsPatch = z.object(optional(goodsFields));

/** Weight bands from the form: blank rows are dropped; a band needs max > min and a price >= 0; an existing band keeps its _id. */
const cleanSlots = (raw) => {
    const slots = [];
    for (const row of raw) {
        const blank = [row.min_kg, row.max_kg, row.price].every((v) => v === '' || v == null);
        if (blank) continue;
        const min = Number(row.min_kg); const max = Number(row.max_kg); const price = Number(row.price);
        if (!Number.isFinite(min) || min < 0 || !Number.isFinite(max) || max <= min) throw ApiError.badRequest('Each weight slot needs a valid range (maximum must be above minimum)');
        if (!Number.isFinite(price) || price < 0 || price > 10_000_000) throw ApiError.badRequest('Each weight slot needs a price of 0 or more');
        const slot = { label: String(row.label || '').trim() || `${min} - ${max} kg`, min_kg: min, max_kg: max, price, active: row.active !== false };
        if (row._id && /^[a-f0-9]{24}$/i.test(row._id)) slot._id = row._id;
        slots.push(slot);
    }
    return slots;
};

const serializeGoods = (g) => ({
    _id: g._id, id: String(g._id), name: g.goods_type_name || g.name || '', goods_type_name: g.goods_type_name || g.name || '',
    translation_dataset: g.translation_dataset || '', goods_types_for: g.goods_types_for || 'both', company_key: g.company_key || null,
    active: g.active !== undefined ? Number(g.active) : 1, status: g.status || (Number(g.active ?? 1) ? 'active' : 'inactive'), icon: g.icon || '',
    created_at: g.createdAt, updated_at: g.updatedAt, goods_type_translation_words: g.goods_type_translation_words || [],
    weight_slots: (g.weight_slots || []).map((s) => ({ _id: s._id, id: String(s._id), label: s.label || '', min_kg: Number(s.min_kg) || 0, max_kg: Number(s.max_kg) || 0, price: Number(s.price) || 0, active: s.active !== false })),
});

/** Apps see only active goods types, and only active weight bands. */
export const publicGoods = (g) => {
    const s = serializeGoods(g);
    return { _id: s._id, id: s.id, name: s.name, goods_type_name: s.goods_type_name, goods_types_for: s.goods_types_for, icon: s.icon, active: 1, weight_slots: s.weight_slots.filter((x) => x.active) };
};
export const goodsLive = { active: { $nin: [0, false] }, status: { $ne: 'inactive' } };

const goodsStatus = (b) => (b.active !== undefined ? (b.active ? 1 : 0) : b.status !== undefined ? (b.status === 'active' ? 1 : 0) : undefined);

export const createGoodsTypesRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', readGuard(auth, READ), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const isAdmin = req.audience === 'admin';
        const filter = isAdmin ? {} : { ...goodsLive };
        const [rows, total] = await Promise.all([TaxiGoodsType.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiGoodsType.countDocuments(filter)]);
        ok(res, { results: rows.map(isAdmin ? serializeGoods : publicGoods), paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(goodsCreate, req.body);
        const name = body.goods_type_name || body.name;
        if (!name) throw ApiError.badRequest('Goods type name is required');
        if (await TaxiGoodsType.exists({ goods_type_name: new RegExp(`^${esc(name)}$`, 'i') })) throw ApiError.conflict('A goods type with this name already exists');
        const active = goodsStatus(body) ?? 1;
        const doc = await TaxiGoodsType.create({
            goods_type_name: name, name, goods_types_for: body.goods_types_for || body.goods_type_for || 'both', active, status: active ? 'active' : 'inactive',
            translation_dataset: body.translation_dataset || '', icon: body.icon || '', weight_slots: cleanSlots(body.weight_slots || []),
        });
        await recordAudit(req, 'taxi.goods_type.create', { entity: 'taxi_goods_type', entityId: doc._id, after: { name } });
        ok(res, serializeGoods(doc.toObject()), 'Goods type created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'goods type id');
        const body = parse(goodsPatch, req.body);
        const cur = await TaxiGoodsType.findById(id);
        if (!cur) throw ApiError.notFound('Goods type not found');
        const name = body.goods_type_name ?? body.name;
        if (name !== undefined) {
            if (await TaxiGoodsType.exists({ _id: { $ne: id }, goods_type_name: new RegExp(`^${esc(name)}$`, 'i') })) throw ApiError.conflict('A goods type with this name already exists');
            cur.goods_type_name = name; cur.name = name;
        }
        if (body.goods_types_for !== undefined || body.goods_type_for !== undefined) cur.goods_types_for = body.goods_types_for ?? body.goods_type_for;
        const active = goodsStatus(body);
        if (active !== undefined) { cur.active = active; cur.status = active ? 'active' : 'inactive'; }
        if (body.translation_dataset !== undefined) cur.translation_dataset = body.translation_dataset;
        if (body.icon !== undefined) cur.icon = body.icon;
        if (body.weight_slots !== undefined) cur.weight_slots = cleanSlots(body.weight_slots);
        await cur.save();
        await recordAudit(req, 'taxi.goods_type.update', { entity: 'taxi_goods_type', entityId: id, after: { name: cur.goods_type_name, status: cur.status } });
        ok(res, serializeGoods(cur.toObject()), 'Goods type updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'goods type id');
        const cur = await TaxiGoodsType.findByIdAndDelete(id).lean();
        if (!cur) throw ApiError.notFound('Goods type not found');
        await recordAudit(req, 'taxi.goods_type.delete', { entity: 'taxi_goods_type', entityId: id, before: { name: cur.goods_type_name } });
        ok(res, { deleted: true }, 'Goods type deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- app modules

const moduleFields = {
    name: text(80).min(2),
    transport_type: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['taxi', 'delivery', 'pooling', 'both'])),
    service_type: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['normal', 'rental', 'outstation', 'pooling', 'bid'])),
    icon_types_for: z.union([text(40), z.null()]), order_by: z.coerce.number().int().min(0).max(10_000),
    short_description: text(300), description: text(2000), mobile_menu_icon: mediaUrl, mobile_menu_cover_image: z.union([mediaUrl, z.null()]),
    active: flag, company_key: z.union([text(60), z.null()]),
};
const moduleCreate = z.object({ ...optional(moduleFields), name: moduleFields.name });
const modulePatch = z.object(optional(moduleFields));

const serializeModule = (m) => ({
    _id: m._id, id: String(m._id), name: m.name, transport_type: m.transport_type, service_type: m.service_type, icon_types_for: m.icon_types_for,
    order_by: m.order_by, short_description: m.short_description, description: m.description, mobile_menu_icon: m.mobile_menu_icon,
    mobile_menu_cover_image: m.mobile_menu_cover_image, active: m.active, created_at: m.createdAt, updated_at: m.updatedAt,
});
const publicModule = (m) => ({ _id: m._id, id: String(m._id), name: m.name, transport_type: m.transport_type, service_type: m.service_type, icon_types_for: m.icon_types_for,
    order_by: m.order_by, short_description: m.short_description, mobile_menu_icon: m.mobile_menu_icon, mobile_menu_cover_image: m.mobile_menu_cover_image, active: 1 });

export const listPublicModules = async () => (await TaxiAppModule.find({ active: { $nin: [0, false] } }).sort({ order_by: 1, createdAt: -1 }).limit(100).lean()).map(publicModule);

export const createAppModulesRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', readGuard(auth, READ), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100 });
        if (req.audience !== 'admin') return ok(res, { results: await listPublicModules() });
        const [rows, total] = await Promise.all([TaxiAppModule.find().sort({ order_by: 1, createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiAppModule.countDocuments()]);
        ok(res, { results: rows.map(serializeModule), paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(moduleCreate, req.body);
        if (await TaxiAppModule.exists({ name: new RegExp(`^${esc(body.name)}$`, 'i'), transport_type: body.transport_type || 'taxi', service_type: body.service_type || 'normal' })) throw ApiError.conflict('An app module with this name already exists');
        const doc = await TaxiAppModule.create({
            name: body.name, transport_type: body.transport_type || 'taxi', service_type: body.service_type || 'normal', icon_types_for: body.icon_types_for ?? null,
            order_by: body.order_by ?? 1, short_description: body.short_description || '', description: body.description || '', mobile_menu_icon: body.mobile_menu_icon || '',
            mobile_menu_cover_image: body.mobile_menu_cover_image ?? null, active: body.active === false ? 0 : 1, company_key: body.company_key ?? null,
        });
        await recordAudit(req, 'taxi.app_module.create', { entity: 'taxi_app_module', entityId: doc._id, after: { name: doc.name } });
        ok(res, serializeModule(doc.toObject()), 'App module created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'app module id');
        const body = parse(modulePatch, req.body);
        const set = { ...body };
        if (body.active !== undefined) set.active = body.active ? 1 : 0;
        const cur = await TaxiAppModule.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
        if (!cur) throw ApiError.notFound('App module not found');
        await recordAudit(req, 'taxi.app_module.update', { entity: 'taxi_app_module', entityId: id, after: { name: cur.name, active: cur.active } });
        ok(res, serializeModule(cur), 'App module updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'app module id');
        const cur = await TaxiAppModule.findById(id).lean();
        if (!cur) throw ApiError.notFound('App module not found');
        const used = await TaxiVehicle.countDocuments({ app_modules: id });
        if (used) throw ApiError.conflict(`This app module is still chosen by ${used} vehicle type(s). Remove it from them first, or switch the module to inactive.`);
        await TaxiAppModule.deleteOne({ _id: id });
        await recordAudit(req, 'taxi.app_module.delete', { entity: 'taxi_app_module', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'App module deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- transport types, ride modules

const DEFAULT_TRANSPORT_TYPES = [
    { name: 'taxi', display_name: 'Taxi' }, { name: 'delivery', display_name: 'Delivery' },
    { name: 'pooling', display_name: 'Pooling' }, { name: 'both', display_name: 'Taxi & Delivery' },
];

/** The four transport types, created on first read (idempotent upserts; nothing existing is overwritten). */
const ensureTransportTypes = async () => {
    await TaxiTransportType.bulkWrite(DEFAULT_TRANSPORT_TYPES.map((t) => ({ updateOne: { filter: { name: t.name }, update: { $setOnInsert: { ...t, active: true } }, upsert: true } })));
};

export const createTransportTypesRouter = ({ auth }) => {
    const r = express.Router();
    r.get('/', readGuard(auth, READ), asyncHandler(async (_req, res) => {
        await ensureTransportTypes();
        const rows = await TaxiTransportType.find({ active: true }).sort({ createdAt: 1 }).lean();
        ok(res, { results: rows.map((t) => ({ ...withId(t) })) });
    }));
    return r;
};

/** `/common/ride_modules`: which kinds of ride the platform runs. Falls back to taxi + delivery when none are stored. */
export const createRideModulesRouter = () => {
    const r = express.Router();
    r.get('/', asyncHandler(async (_req, res) => {
        const rows = await TaxiRideModule.find({ active: { $ne: false } }).sort({ createdAt: 1 }).limit(50).lean();
        const results = rows.length ? rows.map(withId) : ['taxi', 'delivery'].map((transport_type) => ({ transport_type, active: true }));
        ok(res, { results });
    }));
    return r;
};
