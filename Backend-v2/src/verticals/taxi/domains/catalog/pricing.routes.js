import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { TaxiZone, TaxiServiceLocation } from './models/geo.models.js';
import { TaxiVehicle } from './models/vehicle.models.js';
import { TaxiSetPrice, TaxiSurgeSlot, TaxiRideInsurancePlan } from './models/pricing.models.js';
import { MAX_SURGE_PERCENT, parseTime, findOverlappingSlot } from './surge.js';
import { transportTypeOf } from './vehicles.routes.js';
import { ok, parse, oid, qs, pageOf, paginatorOf, withId, flag, isId, idList, adminChain, needAny, readGuard } from './lib.js';

/** Fare rules (set-price), time-slot surge and ride insurance plans. */

const READ = ['taxi_pricing', 'taxi_rides'];
const WRITE = 'taxi_pricing';
const text = (max) => z.string().trim().max(max);
const optional = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]));

// -------------------------------------------------------------------------------------------------- set-price (fare rules)

/** The panel sends "" for a blank number and may send a populated object for an id. */
const n = (max = 10_000_000) => z.preprocess((v) => (v === '' || v === null ? 0 : v), z.coerce.number().finite().min(0).max(max));
const kind = z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(0).max(1).optional()); // 1 = percentage, 0 = fixed
const refId = z.preprocess((v) => (v && typeof v === 'object' ? (v._id ?? v.id) : v), z.union([z.string().trim().refine(isId, 'Invalid id'), z.literal(''), z.null()]).transform((x) => x || null));
const feeKind = z.enum(['percentage', 'fixed']);
const payments = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v), z.array(z.enum(['cash', 'online', 'wallet'])).min(1).max(3));

const priceFields = {
    zone_id: refId, vehicle_type: refId, type_id: refId, service_location_id: refId, transport_type: text(20), pricing_scope: z.literal('ride'),
    payment_type: payments, status: z.enum(['active', 'inactive']), active: flag,
    base_price: n(), base_distance: n(100_000), price_per_distance: n(), time_price: n(), waiting_charge: n(), free_waiting_before: n(1440), free_waiting_after: n(1440),
    service_tax: n(100), ride_surge_amount: n(), order_number: n(100_000), eta_sequence: n(100_000), bill_status: n(1),
    admin_commision_type: kind, admin_commision: n(), customer_commission: n(), admin_commission_type_from_driver: kind, admin_commission_from_driver: n(),
    admin_commission_type_for_owner: kind, admin_commission_for_owner: n(),
    outstation_base_price: n(), outstation_base_distance: n(100_000), outstation_price_per_distance: n(), outstation_time_price: n(),
    outstation_min_km_per_day: n(100_000), outstation_driver_allowance_per_day: n(),
    enable_airport_ride: z.boolean(), enable_outstation_ride: z.boolean(), airport_surge: n(), support_airport_fee: n(), support_outstation: n(),
    enable_cancellation_charge: z.boolean(), user_cancellation_fee_type: feeKind, user_cancellation_fee: n(), driver_cancellation_fee_type: feeKind, driver_cancellation_fee: n(),
    cancellation_fee_goes_to: z.enum(['admin', 'driver']), free_cancellation_time: n(1440), fixed_cancellation_charge: n(), percentage_cancellation_charge: n(100),
    charge_after_driver_accepted: z.boolean(), charge_after_driver_reached_pickup: z.boolean(), charge_after_otp: z.boolean(), max_cancellation_fee: n(),
    enable_cancellation_reasons: z.boolean(), cancellation_policy_message: text(500),
    enable_ride_sharing: z.boolean(), enable_shared_ride: n(1), price_per_seat: n(), shared_price_per_distance: n(), shared_cancel_fee: n(),
};
const priceBody = z.object(optional(priceFields));

const DIRECT = ['service_location_id', 'status', 'service_tax', 'ride_surge_amount', 'order_number', 'bill_status', 'admin_commision_type', 'admin_commision',
    'admin_commission_type_from_driver', 'admin_commission_from_driver', 'admin_commission_type_for_owner', 'admin_commission_for_owner', 'base_price', 'base_distance',
    'price_per_distance', 'time_price', 'waiting_charge', 'free_waiting_before', 'free_waiting_after', 'outstation_base_price', 'outstation_base_distance',
    'outstation_price_per_distance', 'outstation_time_price', 'outstation_min_km_per_day', 'outstation_driver_allowance_per_day', 'enable_airport_ride', 'enable_outstation_ride', 'airport_surge', 'support_airport_fee', 'support_outstation',
    'enable_cancellation_charge', 'user_cancellation_fee_type', 'user_cancellation_fee', 'driver_cancellation_fee_type', 'driver_cancellation_fee', 'cancellation_fee_goes_to',
    'free_cancellation_time', 'fixed_cancellation_charge', 'percentage_cancellation_charge', 'charge_after_driver_accepted', 'charge_after_driver_reached_pickup',
    'charge_after_otp', 'max_cancellation_fee', 'enable_cancellation_reasons', 'cancellation_policy_message', 'enable_ride_sharing', 'enable_shared_ride',
    'price_per_seat', 'shared_price_per_distance', 'shared_cancel_fee', 'payment_type'];

/** The fields to write from a parsed body, with the old panel spellings mapped (customer_commission, eta_sequence). */
const priceDoc = (b) => {
    const out = {};
    for (const k of DIRECT) if (b[k] !== undefined) out[k] = b[k];
    if (b.zone_id !== undefined) out.zone_id = b.zone_id;
    const vehicle = b.vehicle_type !== undefined ? b.vehicle_type : b.type_id;
    if (vehicle !== undefined) out.vehicle_type = vehicle;
    if (b.transport_type !== undefined) out.transport_type = transportTypeOf(b.transport_type);
    if (b.admin_commision === undefined && b.customer_commission !== undefined) out.admin_commision = b.customer_commission;
    if (b.order_number === undefined && b.eta_sequence !== undefined) out.order_number = b.eta_sequence;
    if (b.active !== undefined) { out.active = b.active ? 1 : 0; if (b.status === undefined) out.status = b.active ? 'active' : 'inactive'; }
    else if (b.status !== undefined) out.active = b.status === 'active' ? 1 : 0;
    return out;
};

/** Percent-type numbers must be 0-100; a cross-field rule the single-field schema cannot see. */
const checkRules = (d) => {
    const pct = (type, value, label) => { if (Number(type ?? 1) === 1 && Number(value ?? 0) > 100) throw ApiError.badRequest(`${label} cannot be more than 100%`); };
    pct(d.admin_commision_type, d.admin_commision, 'Customer commission');
    pct(d.admin_commission_type_from_driver, d.admin_commission_from_driver, 'Driver commission');
    pct(d.admin_commission_type_for_owner, d.admin_commission_for_owner, 'Owner commission');
    if (d.user_cancellation_fee_type === 'percentage' && Number(d.user_cancellation_fee ?? 0) > 100) throw ApiError.badRequest('User cancellation fee cannot be more than 100%');
    if (d.driver_cancellation_fee_type === 'percentage' && Number(d.driver_cancellation_fee ?? 0) > 100) throw ApiError.badRequest('Driver cancellation fee cannot be more than 100%');
};

/**
 * The zone and vehicle must exist and be compatible. A new rule needs both; an edit of an older rule (some have no zone,
 * meaning "everywhere") only checks what the edit sends.
 */
const assertRefs = async (doc, current = {}, { create = false } = {}) => {
    const zoneId = doc.zone_id !== undefined ? doc.zone_id : current.zone_id;
    const vehicleId = doc.vehicle_type !== undefined ? doc.vehicle_type : current.vehicle_type;
    if (create && !zoneId) throw ApiError.badRequest('Zone is required');
    if (create && !vehicleId) throw ApiError.badRequest('Vehicle type is required');
    const [zone, vehicle] = await Promise.all([
        zoneId ? TaxiZone.findById(zoneId).select('service_location_id name').lean() : null,
        vehicleId ? TaxiVehicle.findById(vehicleId).select('transport_type name').lean() : null,
    ]);
    if (zoneId && !zone) throw ApiError.badRequest('Unknown zone');
    if (vehicleId && !vehicle) throw ApiError.badRequest('Unknown vehicle type');
    if (doc.service_location_id) { if (!(await TaxiServiceLocation.exists({ _id: doc.service_location_id }))) throw ApiError.badRequest('Unknown service location'); }
    else if (create && doc.service_location_id === undefined && zone?.service_location_id) doc.service_location_id = zone.service_location_id;
    const transport = doc.transport_type ?? current.transport_type ?? 'taxi';
    if (vehicle && transport !== 'both' && vehicle.transport_type !== 'both' && vehicle.transport_type !== transport) throw ApiError.badRequest(`${vehicle.name} is a ${vehicle.transport_type} vehicle and cannot be priced as ${transport}`);
    return { zone, vehicle, zoneId, vehicleId, transport };
};

const flatPrice = (p, { vehicle, zone, loc }) => ({
    ...p, id: String(p._id), zone_id: p.zone_id ? String(p.zone_id) : null, vehicle_type: p.vehicle_type ? String(p.vehicle_type) : null,
    service_location_id: p.service_location_id ? String(p.service_location_id) : null,
    type_id: p.vehicle_type ? String(p.vehicle_type) : null, name: vehicle?.name || '', icon: vehicle?.map_icon || vehicle?.icon || '', capacity: vehicle?.capacity || 0,
    is_accept_share_ride: p.enable_shared_ride || 0, currency: loc?.currency_symbol || '₹', unit: zone?.unit === 'miles' ? 2 : 1, unit_in_words: zone?.unit === 'miles' ? 'Miles' : 'Km',
    zone_name: zone?.name || '', service_location_name: loc?.name || '', vehicle_type_name: vehicle?.name || '', drop_zone_name: null,
    transport_type: p.transport_type || 'both', pricing_scope: p.pricing_scope || 'ride', active: Number(p.active ?? 0),
    payment_type: Array.isArray(p.payment_type) ? p.payment_type : ['cash', 'online', 'wallet'],
});

/** What an app needs to build a fare quote preview, and nothing about commissions or the platform's cut. */
const PUBLIC_FIELDS = ['_id', 'id', 'zone_id', 'vehicle_type', 'type_id', 'service_location_id', 'transport_type', 'pricing_scope', 'name', 'icon', 'capacity', 'currency', 'unit', 'unit_in_words',
    'zone_name', 'vehicle_type_name', 'payment_type', 'base_price', 'base_distance', 'price_per_distance', 'time_price', 'waiting_charge', 'free_waiting_before', 'free_waiting_after',
    'service_tax', 'ride_surge_amount', 'enable_airport_ride', 'enable_outstation_ride', 'airport_surge', 'support_airport_fee', 'outstation_base_price', 'outstation_base_distance',
    'outstation_price_per_distance', 'outstation_time_price', 'outstation_min_km_per_day', 'outstation_driver_allowance_per_day', 'enable_cancellation_charge', 'free_cancellation_time', 'cancellation_policy_message', 'active', 'status'];
const publicPrice = (p) => Object.fromEntries(PUBLIC_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

export const listSetPrices = async ({ audience = 'admin', query = {}, page = 1, limit = 100 } = {}) => {
    const filter = { pricing_scope: { $in: ['ride', null] } };
    if (audience !== 'admin') { filter.active = { $in: [1, true] }; filter.status = { $in: ['active', null] }; }
    const zoneId = qs(query, 'zone_id', 24); const vehicleId = qs(query, 'vehicle_type', 24);
    if (zoneId) filter.zone_id = oid(zoneId, 'zone id');
    if (vehicleId) filter.vehicle_type = oid(vehicleId, 'vehicle type id');
    const [rows, total] = await Promise.all([TaxiSetPrice.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiSetPrice.countDocuments(filter)]);
    const [vehicles, zones] = await Promise.all([
        TaxiVehicle.find({ _id: { $in: rows.map((p) => p.vehicle_type).filter(Boolean) } }).select('name icon map_icon capacity').lean(),
        TaxiZone.find({ _id: { $in: rows.map((p) => p.zone_id).filter(Boolean) } }).select('name unit service_location_id').lean(),
    ]);
    const locIds = [...new Set([...rows.map((p) => p.service_location_id), ...zones.map((z) => z.service_location_id)].filter(Boolean).map(String))];
    const locs = new Map((await TaxiServiceLocation.find({ _id: { $in: locIds } }).select('name currency_symbol').lean()).map((l) => [String(l._id), l]));
    const V = new Map(vehicles.map((v) => [String(v._id), v])); const Z = new Map(zones.map((z) => [String(z._id), z]));
    const flat = rows.map((p) => {
        const zone = Z.get(String(p.zone_id));
        return flatPrice(p, { vehicle: V.get(String(p.vehicle_type)), zone, loc: locs.get(String(p.service_location_id || zone?.service_location_id)) });
    });
    return audience === 'admin' ? { results: flat, paginator: paginatorOf(total, page, limit, { data: flat }) } : { results: flat.map(publicPrice), paginator: paginatorOf(total, page, limit) };
};

export const createSetPricesRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    // Admin: every rule. A customer or driver token (the booking screens price vehicles with it): live rules, fare inputs only.
    r.get('/', readGuard(auth, READ), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query);
        const data = await listSetPrices({ audience: req.audience, query: req.query, page, limit });
        // The panel's price list reads `results` / `paginator` at the top as well (old response shape).
        ok(res, data, 'OK', 200, { results: data.results, paginator: data.paginator });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const body = parse(priceBody, req.body);
        const doc = priceDoc(body);
        const refs = await assertRefs(doc, {}, { create: true });
        checkRules(doc);
        const dup = await TaxiSetPrice.exists({ zone_id: refs.zoneId, vehicle_type: refs.vehicleId, transport_type: refs.transport, pricing_scope: { $in: ['ride', null] } });
        if (dup) throw ApiError.conflict(`${refs.vehicle?.name} already has a fare rule in ${refs.zone?.name} for ${refs.transport}. Edit that rule instead.`);
        const created = await TaxiSetPrice.create({ pricing_scope: 'ride', transport_type: refs.transport, ...doc, zone_id: refs.zoneId, vehicle_type: refs.vehicleId });
        await recordAudit(req, 'taxi.set_price.create', { entity: 'taxi_set_price', entityId: created._id, after: { zone: refs.zone?.name, vehicle: refs.vehicle?.name, base_price: created.base_price } });
        ok(res, withId(created.toObject()), 'Fare rule created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'fare rule id');
        const body = parse(priceBody, req.body);
        const cur = await TaxiSetPrice.findById(id);
        if (!cur) throw ApiError.notFound('Fare rule not found');
        const doc = priceDoc(body);
        const refs = await assertRefs(doc, cur.toObject());
        const merged = { ...cur.toObject(), ...doc };
        checkRules(merged);
        if (String(refs.zoneId) !== String(cur.zone_id) || String(refs.vehicleId) !== String(cur.vehicle_type) || refs.transport !== cur.transport_type) {
            if (await TaxiSetPrice.exists({ _id: { $ne: id }, zone_id: refs.zoneId, vehicle_type: refs.vehicleId, transport_type: refs.transport, pricing_scope: { $in: ['ride', null] } })) throw ApiError.conflict(`${refs.vehicle?.name} already has a fare rule in ${refs.zone?.name} for ${refs.transport}.`);
        }
        cur.set(doc);
        await cur.save();
        await recordAudit(req, 'taxi.set_price.update', { entity: 'taxi_set_price', entityId: id, before: { base_price: merged.base_price }, after: { base_price: cur.base_price, active: cur.active } });
        ok(res, withId(cur.toObject()), 'Fare rule updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'fare rule id');
        const cur = await TaxiSetPrice.findByIdAndDelete(id).lean();
        if (!cur) throw ApiError.notFound('Fare rule not found');
        await recordAudit(req, 'taxi.set_price.delete', { entity: 'taxi_set_price', entityId: id, before: { zone_id: String(cur.zone_id), vehicle_type: String(cur.vehicle_type) } });
        ok(res, { deleted: true }, 'Fare rule deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- surge slots

const days = z.array(z.coerce.number().int().min(0).max(6)).max(7);
const slotFields = {
    name: text(80), zone_ids: idList, vehicle_type_ids: idList, all_vehicles: z.boolean(), days,
    start_time: z.string().trim(), end_time: z.string().trim(), percent: z.coerce.number().finite(), active: z.boolean(),
};
const slotBody = z.object(optional(slotFields));

const cleanSlot = (b, base = {}) => {
    const m = { ...base, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
    const zone_ids = [...new Set((m.zone_ids || []).map(String))];
    const dayList = [...new Set((m.days || []).map(Number))].sort();
    const allVehicles = m.all_vehicles === true || (b.all_vehicles === undefined && (m.vehicle_type_ids || []).length === 0 && base.vehicle_type_ids !== undefined);
    const vehicle_type_ids = allVehicles ? [] : [...new Set((m.vehicle_type_ids || []).map(String))];
    const percent = Number(m.percent);
    if (!zone_ids.length) throw ApiError.badRequest('Choose at least one zone');
    if (!dayList.length) throw ApiError.badRequest('Choose at least one day');
    if (parseTime(m.start_time) === null) throw ApiError.badRequest('Start time must be HH:MM');
    if (parseTime(m.end_time) === null) throw ApiError.badRequest('End time must be HH:MM');
    if (m.start_time === m.end_time) throw ApiError.badRequest('Start and end time cannot be the same');
    if (!(percent > 0) || percent > MAX_SURGE_PERCENT) throw ApiError.badRequest(`Surge must be between 1 and ${MAX_SURGE_PERCENT}%`);
    if (!allVehicles && !vehicle_type_ids.length) throw ApiError.badRequest('Choose vehicles, or apply to all vehicles');
    return { name: String(m.name || '').trim(), zone_ids, vehicle_type_ids, days: dayList, start_time: String(m.start_time).trim(), end_time: String(m.end_time).trim(), percent: Math.round(percent * 100) / 100, active: m.active !== false };
};

const serializeSlot = (s) => ({ ...s, id: String(s._id), zone_ids: (s.zone_ids || []).map(String), vehicle_type_ids: (s.vehicle_type_ids || []).map(String), all_vehicles: (s.vehicle_type_ids || []).length === 0 });

const assertSlotRefs = async (slot) => {
    if ((await TaxiZone.countDocuments({ _id: { $in: slot.zone_ids } })) !== slot.zone_ids.length) throw ApiError.badRequest('Unknown zone');
    if (slot.vehicle_type_ids.length && (await TaxiVehicle.countDocuments({ _id: { $in: slot.vehicle_type_ids } })) !== slot.vehicle_type_ids.length) throw ApiError.badRequest('Unknown vehicle type');
};

const assertNoClash = async (slot, exceptId = null) => {
    if (slot.active === false) return;
    const others = await TaxiSurgeSlot.find({ zone_ids: { $in: slot.zone_ids }, active: true, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
    const clash = findOverlappingSlot(slot, others);
    if (clash) throw ApiError.conflict(`Overlaps "${clash.name || `${clash.start_time}-${clash.end_time}`}" (${clash.percent}%) for the same zone and vehicle`);
};

export const createSurgeSlotsRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', adminChain(auth), needAny(READ, 'read'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const [rows, total] = await Promise.all([TaxiSurgeSlot.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiSurgeSlot.countDocuments()]);
        ok(res, { results: rows.map(serializeSlot), paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const slot = cleanSlot(parse(slotBody, req.body));
        await assertSlotRefs(slot);
        await assertNoClash(slot);
        const created = await TaxiSurgeSlot.create(slot);
        await recordAudit(req, 'taxi.surge_slot.create', { entity: 'taxi_surge_slot', entityId: created._id, after: { percent: created.percent, start: created.start_time, end: created.end_time } });
        ok(res, serializeSlot(created.toObject()), 'Surge slot created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'surge slot id');
        const cur = await TaxiSurgeSlot.findById(id).lean();
        if (!cur) throw ApiError.notFound('Surge slot not found');
        const slot = cleanSlot(parse(slotBody, req.body), cur);
        await assertSlotRefs(slot);
        await assertNoClash(slot, id);
        const saved = await TaxiSurgeSlot.findByIdAndUpdate(id, slot, { new: true }).lean();
        await recordAudit(req, 'taxi.surge_slot.update', { entity: 'taxi_surge_slot', entityId: id, before: { percent: cur.percent }, after: { percent: saved.percent, active: saved.active } });
        ok(res, serializeSlot(saved), 'Surge slot updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'surge slot id');
        const cur = await TaxiSurgeSlot.findByIdAndDelete(id).lean();
        if (!cur) throw ApiError.notFound('Surge slot not found');
        await recordAudit(req, 'taxi.surge_slot.delete', { entity: 'taxi_surge_slot', entityId: id, before: { percent: cur.percent } });
        ok(res, { deleted: true }, 'Surge slot deleted');
    }));
    return r;
};

// -------------------------------------------------------------------------------------------------- ride insurance

const MAX_PREMIUM_PERCENT = 50;
const planFields = {
    name: text(80), description: text(500), provider: text(80), terms_url: text(500), cover_amount: z.coerce.number().finite().min(0).max(100_000_000),
    premium_type: z.enum(['flat', 'percent']), premium_value: z.coerce.number().finite(), vehicle_type_ids: idList, zone_ids: idList, all_vehicles: z.boolean(),
    sort_order: z.coerce.number().finite().min(-100_000).max(100_000), active: z.boolean(),
};
const planBody = z.object(optional(planFields));
const round2 = (v) => Math.round(Number(v) * 100) / 100;

const cleanPlan = (b, base = {}) => {
    const m = { ...base, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
    const name = String(m.name || '').trim();
    const premiumType = m.premium_type || 'flat';
    const value = Number(m.premium_value);
    const allVehicles = m.all_vehicles === true || (b.all_vehicles === undefined && (m.vehicle_type_ids || []).length === 0 && base.vehicle_type_ids !== undefined);
    const vehicle_type_ids = allVehicles ? [] : [...new Set((m.vehicle_type_ids || []).map(String))];
    if (!name) throw ApiError.badRequest('Plan name is required');
    if (!(value > 0)) throw ApiError.badRequest('Premium must be more than 0');
    if (premiumType === 'percent' && value > MAX_PREMIUM_PERCENT) throw ApiError.badRequest(`Premium cannot be more than ${MAX_PREMIUM_PERCENT}% of the fare`);
    if (!allVehicles && !vehicle_type_ids.length) throw ApiError.badRequest('Choose vehicles, or apply to all vehicles');
    return {
        name, description: String(m.description || '').trim(), provider: String(m.provider || '').trim(), terms_url: String(m.terms_url || '').trim(),
        cover_amount: round2(m.cover_amount || 0), premium_type: premiumType, premium_value: round2(value), vehicle_type_ids,
        zone_ids: [...new Set((m.zone_ids || []).map(String))], sort_order: Number.isFinite(Number(m.sort_order)) ? Number(m.sort_order) : 0, active: m.active !== false,
    };
};
const serializePlan = (p) => ({ ...p, id: String(p._id), vehicle_type_ids: (p.vehicle_type_ids || []).map(String), zone_ids: (p.zone_ids || []).map(String),
    all_vehicles: (p.vehicle_type_ids || []).length === 0, all_zones: (p.zone_ids || []).length === 0 });

const assertPlanRefs = async (plan) => {
    if (plan.zone_ids.length && (await TaxiZone.countDocuments({ _id: { $in: plan.zone_ids } })) !== plan.zone_ids.length) throw ApiError.badRequest('Unknown zone');
    if (plan.vehicle_type_ids.length && (await TaxiVehicle.countDocuments({ _id: { $in: plan.vehicle_type_ids } })) !== plan.vehicle_type_ids.length) throw ApiError.badRequest('Unknown vehicle type');
};

export const createInsuranceRouter = ({ auth }) => {
    const r = express.Router();
    const write = [...adminChain(auth), needAny(WRITE, 'write')];

    r.get('/', adminChain(auth), needAny(READ, 'read'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const [rows, total] = await Promise.all([TaxiRideInsurancePlan.find().sort({ sort_order: 1, createdAt: -1 }).skip(skip).limit(limit).lean(), TaxiRideInsurancePlan.countDocuments()]);
        ok(res, { results: rows.map(serializePlan), paginator: paginatorOf(total, page, limit) });
    }));

    r.post('/', write, asyncHandler(async (req, res) => {
        const plan = cleanPlan(parse(planBody, req.body));
        await assertPlanRefs(plan);
        const created = await TaxiRideInsurancePlan.create(plan);
        await recordAudit(req, 'taxi.insurance.create', { entity: 'taxi_insurance_plan', entityId: created._id, after: { name: created.name, premium: created.premium_value } });
        ok(res, serializePlan(created.toObject()), 'Insurance plan created', 201);
    }));

    r.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'insurance plan id');
        const cur = await TaxiRideInsurancePlan.findById(id).lean();
        if (!cur) throw ApiError.notFound('Insurance plan not found');
        const plan = cleanPlan(parse(planBody, req.body), cur);
        await assertPlanRefs(plan);
        const saved = await TaxiRideInsurancePlan.findByIdAndUpdate(id, plan, { new: true }).lean();
        await recordAudit(req, 'taxi.insurance.update', { entity: 'taxi_insurance_plan', entityId: id, before: { premium: cur.premium_value }, after: { premium: saved.premium_value, active: saved.active } });
        ok(res, serializePlan(saved), 'Insurance plan updated');
    }));

    r.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'insurance plan id');
        // Rides keep their own frozen copy of the plan, so deleting one changes no past ride.
        const cur = await TaxiRideInsurancePlan.findByIdAndDelete(id).lean();
        if (!cur) throw ApiError.notFound('Insurance plan not found');
        await recordAudit(req, 'taxi.insurance.delete', { entity: 'taxi_insurance_plan', entityId: id, before: { name: cur.name } });
        ok(res, { deleted: true }, 'Insurance plan deleted');
    }));
    return r;
};
