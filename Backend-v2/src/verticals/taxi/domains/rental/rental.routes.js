import crypto from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles } from '../../../../core/auth/guards.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { ok, parse, isId, oid, qs, withId, adminChain, needAny, flag } from '../catalog/lib.js';
import { TaxiServiceStore, TaxiRentalVehicleType, TaxiRentalPackageType, TaxiRentalQuote, TaxiRentalBooking } from './rental.models.js';
import { vehicleView } from './rental.service.js';
import { BOOKING_STATUS as S } from './rental.rules.js';

/**
 * Self-drive rental, over HTTP.
 *
 *   /api/v1/taxi/rental                      the customer: the catalogue (public), documents, bookings, cancel / end / location
 *   /api/v1/taxi/rental/staff                the people at a store (they sign in to the delivery app by phone): confirm, hand over, take back
 *   /api/v1/taxi/admin/service-stores        the admin: stores and who works there
 *   /api/v1/taxi/admin/types/rental-vehicles | rental-packages
 *   /api/v1/taxi/admin/rental-booking-requests | rental-tracking | rental-quote-requests
 *
 * The admin paths are the ones the Taxi admin pages already call. Prices are never read from a request: the package, its price and the
 * advance come from the stored vehicle.
 */
const RES = 'taxi_pricing'; // the rental pages sit under Pricing in the panel, so they follow its permission
const results = (res, rows, extra = {}) => ok(res, { results: rows, total: rows.length, ...extra });
const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const txt = (max) => z.string().trim().max(max);
const numLike = z.preprocess((v) => (v === '' || v === null || v === undefined ? undefined : v), z.coerce.number().finite());
const nonNeg = numLike.pipe(z.number().min(0).max(10_000_000));

// ------------------------------------------------------------------------------------------------- admin bodies
const staffBody = z.object({ _id: z.any().optional(), name: txt(80), phone: txt(20), active: flag.optional() });
const storeBody = z.object({
    name: txt(120).min(1), address: txt(300).optional(), owner_name: txt(80).optional(), owner_phone: txt(20).optional(),
    latitude: numLike.pipe(z.number().min(-90).max(90)).optional(), longitude: numLike.pipe(z.number().min(-180).max(180)).optional(),
    service_location_id: z.union([z.string().refine(isId, 'Invalid city'), z.literal(''), z.null()]).optional(),
    zone_id: z.union([z.string().refine(isId, 'Invalid zone'), z.literal(''), z.null()]).optional(),
    geofenceRadiusMeters: numLike.pipe(z.number().min(100).max(500_000)).optional(),
    staff: z.array(staffBody).max(50).optional(), status: z.enum(['active', 'inactive']).optional(), active: flag.optional(),
});
const pricingRow = z.object({
    id: txt(40).optional(), label: txt(80).min(1), durationHours: numLike.pipe(z.number().min(1).max(24 * 30)), price: nonNeg,
    includedKm: nonNeg.optional(), extraHourPrice: nonNeg.optional(), extraKmPrice: nonNeg.optional(), active: flag.optional(),
});
const vehicleBody = z.object({
    name: txt(120).min(1), short_description: txt(200).optional(), description: txt(2000).optional(), vehicleCategory: txt(40).optional(),
    image: txt(500).optional(), coverImage: txt(500).optional(), galleryImages: z.array(txt(500)).max(12).optional(), map_icon: txt(500).optional(),
    capacity: numLike.pipe(z.number().int().min(1).max(60)).optional(), luggageCapacity: nonNeg.optional(), amenities: z.array(txt(60)).max(30).optional(),
    serviceStoreIds: z.array(z.string().refine(isId, 'Invalid store')).max(200).optional(),
    blueprint: z.object({ templateKey: z.string().max(60).optional(), lowerDeck: z.array(z.any()).max(40).optional(), upperDeck: z.array(z.any()).max(40).optional() }).passthrough().nullable().optional(),
    pricing: z.array(pricingRow).max(20).optional(),
    advancePayment: z.object({ enabled: flag.optional(), paymentMode: z.enum(['full', 'percentage', 'fixed']).optional(), amount: nonNeg.optional(), label: txt(80).optional(), notes: txt(300).optional() }).optional(),
    cancellationPolicy: z.object({ freeBeforeHours: nonNeg.optional(), feePercent: numLike.pipe(z.number().min(0).max(100)).optional() }).optional(),
    status: z.enum(['active', 'inactive']).optional(), active: flag.optional(),
});
const packageTypeBody = z.object({ name: txt(120).min(1), short_description: txt(200).optional(), description: txt(1000).optional(), transport_type: txt(20).optional(), status: z.enum(['active', 'inactive']).optional(), active: flag.optional() });

const statusFrom = (b) => (b.status ? b.status : b.active === false ? 'inactive' : 'active');
const cleanStaff = (list = []) => {
    const seen = new Set();
    return list.map((p) => ({ ...(isId(String(p._id || '')) ? { _id: p._id } : {}), name: p.name.trim(), phone: last10(p.phone), active: p.active !== false })).filter((p) => {
        if (p.phone.length !== 10) throw ApiError.badRequest(`Enter a 10-digit phone number for ${p.name || 'each staff member'}.`);
        if (seen.has(p.phone)) throw ApiError.badRequest(`${p.phone} is listed twice.`);
        seen.add(p.phone); return true;
    });
};
const storeView = (s) => ({
    ...withId(s), latitude: s.latitude ?? s.location?.coordinates?.[1] ?? null, longitude: s.longitude ?? s.location?.coordinates?.[0] ?? null,
    staff: (s.staff || []).map((p) => ({ ...p, id: String(p._id) })), active: s.status === 'active' && s.active !== false,
});
const vehicleAdminView = (v) => ({
    ...withId(v), ...vehicleView(v, []), id: String(v._id), _id: String(v._id), serviceStoreIds: (v.serviceStoreIds || []).map(String), blueprint: v.blueprint || null, status: v.status, active: v.status === 'active' && v.active !== false,
    stores: undefined, createdAt: v.createdAt, updatedAt: v.updatedAt,
    pricing: (v.pricing || []).map((p) => ({ id: p.id, label: p.label, durationHours: p.durationHours, price: p.price, includedKm: p.includedKm || 0, extraHourPrice: p.extraHourPrice || 0, extraKmPrice: p.extraKmPrice || 0, active: p.active !== false })),
});
const packageTypeView = (p) => ({ ...withId(p), _id: String(p._id), status: p.status, active: p.status === 'active' && p.active !== false });
const cleanPricing = (rows = []) => {
    const ids = new Set();
    return rows.map((p) => {
        let id = (p.id || '').trim() || `pkg-${crypto.randomBytes(3).toString('hex')}`;
        while (ids.has(id)) id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
        ids.add(id);
        return { id, label: p.label.trim(), durationHours: p.durationHours, price: p.price, includedKm: p.includedKm ?? 0, extraHourPrice: p.extraHourPrice ?? 0, extraKmPrice: p.extraKmPrice ?? 0, active: p.active !== false };
    });
};

// ------------------------------------------------------------------------------------------------- admin
export const createRentalAdminMounts = ({ auth, service }) => {
    const chain = adminChain(auth);
    const read = needAny(RES, 'read'); const write = needAny(RES, 'write');
    const actorOf = (req) => ({ role: 'admin', name: req.admin?.name || 'Admin', id: req.admin?.id });
    const audit = (req, action, id, before, after) => recordAudit(req, action, { entity: 'taxi_rental', entityId: id, before, after }).catch(() => {});

    // ---- service stores
    const stores = express.Router();
    stores.use(...chain);
    // The admin list shows the zone and the city by name: the page reads them as { _id, name } (a plain id would show "-").
    const named = (ref) => (ref && ref._id ? { _id: String(ref._id), id: String(ref._id), name: ref.name || ref.service_location_name || '' } : ref);
    const storeAdminView = (s) => ({ ...storeView(s), zone_id: named(s.zone_id) ?? '', service_location_id: named(s.service_location_id) ?? '' });
    stores.get('/', read, asyncHandler(async (_req, res) => results(res, (await TaxiServiceStore.find().populate('zone_id', 'name').populate('service_location_id', 'name service_location_name').sort({ name: 1 }).limit(500).lean()).map(storeAdminView))));
    const storeDoc = (b) => {
        const out = {};
        for (const k of ['name', 'address', 'owner_name', 'owner_phone', 'geofenceRadiusMeters']) if (b[k] !== undefined) out[k] = b[k];
        if (b.latitude !== undefined) out.latitude = b.latitude;
        if (b.longitude !== undefined) out.longitude = b.longitude;
        if (b.service_location_id !== undefined) out.service_location_id = b.service_location_id || null;
        if (b.zone_id !== undefined) out.zone_id = b.zone_id || null;
        if (b.staff !== undefined) out.staff = cleanStaff(b.staff);
        if (b.status !== undefined || b.active !== undefined) { out.status = statusFrom(b); out.active = out.status === 'active'; }
        return out;
    };
    const withLocation = (doc, base = {}) => {
        const lat = doc.latitude ?? base.latitude; const lng = doc.longitude ?? base.longitude;
        return Number.isFinite(lat) && Number.isFinite(lng) ? { ...doc, location: { type: 'Point', coordinates: [lng, lat] } } : doc;
    };
    stores.post('/', write, asyncHandler(async (req, res) => {
        const doc = withLocation(storeDoc(parse(storeBody, req.body)));
        const created = (await TaxiServiceStore.create(doc)).toObject();
        await audit(req, 'taxi.rental_store_create', String(created._id), null, { name: created.name });
        ok(res, storeView(created), 'Created', 201);
    }));
    stores.get('/:id', read, asyncHandler(async (req, res) => {
        const s = await TaxiServiceStore.findById(oid(req.params.id, 'store id')).lean();
        if (!s) throw ApiError.notFound('Store not found');
        ok(res, storeView(s));
    }));
    stores.patch('/:id', write, asyncHandler(async (req, res) => {
        const before = await TaxiServiceStore.findById(oid(req.params.id, 'store id')).lean();
        if (!before) throw ApiError.notFound('Store not found');
        const doc = withLocation(storeDoc(parse(storeBody.partial(), req.body)), before);
        const after = await TaxiServiceStore.findByIdAndUpdate(before._id, { $set: doc }, { new: true }).lean();
        await audit(req, 'taxi.rental_store_update', String(before._id), { name: before.name }, { name: after.name });
        ok(res, storeView(after));
    }));
    stores.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'store id');
        if (await TaxiRentalBooking.exists({ serviceStoreId: id, status: { $in: [S.PENDING, S.CONFIRMED, S.ASSIGNED, S.END_REQUESTED] } })) throw ApiError.conflict('This store has rentals in progress. Switch it off instead.', { code: 'IN_USE' });
        await TaxiRentalVehicleType.updateMany({ serviceStoreIds: id }, { $pull: { serviceStoreIds: id } });
        const gone = await TaxiServiceStore.findByIdAndDelete(id).lean();
        if (!gone) throw ApiError.notFound('Store not found');
        await audit(req, 'taxi.rental_store_delete', String(id), { name: gone.name }, null);
        ok(res, { id: String(id) }, 'Deleted');
    }));

    // ---- rental vehicles
    const vehicles = express.Router();
    vehicles.use(...chain);
    vehicles.get('/', read, asyncHandler(async (_req, res) => results(res, (await TaxiRentalVehicleType.find().sort({ name: 1 }).limit(500).lean()).map(vehicleAdminView))));
    const vehicleDoc = (b) => {
        const out = {};
        for (const k of ['name', 'short_description', 'description', 'vehicleCategory', 'image', 'coverImage', 'galleryImages', 'map_icon', 'capacity', 'luggageCapacity', 'amenities', 'blueprint']) if (b[k] !== undefined) out[k] = b[k];
        if (b.serviceStoreIds !== undefined) out.serviceStoreIds = [...new Set(b.serviceStoreIds)].map((id) => oid(id));
        if (b.pricing !== undefined) out.pricing = cleanPricing(b.pricing);
        if (b.advancePayment) for (const [k, v] of Object.entries(b.advancePayment)) if (v !== undefined) out[`advancePayment.${k}`] = v;
        if (b.cancellationPolicy) for (const [k, v] of Object.entries(b.cancellationPolicy)) if (v !== undefined) out[`cancellationPolicy.${k}`] = v;
        if (b.status !== undefined || b.active !== undefined) { out.status = statusFrom(b); out.active = out.status === 'active'; }
        return out;
    };
    vehicles.post('/', write, asyncHandler(async (req, res) => {
        const d = vehicleDoc(parse(vehicleBody, req.body));
        const nested = Object.fromEntries(Object.entries(d).filter(([k]) => k.includes('.')));
        const flat = Object.fromEntries(Object.entries(d).filter(([k]) => !k.includes('.')));
        const created = new TaxiRentalVehicleType(flat);
        for (const [k, v] of Object.entries(nested)) created.set(k, v);
        await created.save();
        await audit(req, 'taxi.rental_vehicle_create', String(created._id), null, { name: created.name });
        ok(res, vehicleAdminView(created.toObject()), 'Created', 201);
    }));
    vehicles.get('/:id', read, asyncHandler(async (req, res) => {
        const v = await TaxiRentalVehicleType.findById(oid(req.params.id, 'vehicle id')).lean();
        if (!v) throw ApiError.notFound('Vehicle not found');
        ok(res, vehicleAdminView(v));
    }));
    vehicles.patch('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'vehicle id');
        const before = await TaxiRentalVehicleType.findById(id).lean();
        if (!before) throw ApiError.notFound('Vehicle not found');
        const after = await TaxiRentalVehicleType.findByIdAndUpdate(id, { $set: vehicleDoc(parse(vehicleBody.partial(), req.body)) }, { new: true, runValidators: true }).lean();
        await audit(req, 'taxi.rental_vehicle_update', String(id), { name: before.name }, { name: after.name });
        ok(res, vehicleAdminView(after));
    }));
    vehicles.delete('/:id', write, asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'vehicle id');
        if (await TaxiRentalBooking.exists({ vehicleTypeId: id, status: { $in: [S.PENDING, S.CONFIRMED, S.ASSIGNED, S.END_REQUESTED] } })) throw ApiError.conflict('This vehicle has rentals in progress. Switch it off instead.', { code: 'IN_USE' });
        const gone = await TaxiRentalVehicleType.findByIdAndDelete(id).lean();
        if (!gone) throw ApiError.notFound('Vehicle not found');
        await audit(req, 'taxi.rental_vehicle_delete', String(id), { name: gone.name }, null);
        ok(res, { id: String(id) }, 'Deleted');
    }));

    // ---- package types (the admin's list of package names)
    const packages = express.Router();
    packages.use(...chain);
    packages.get('/', read, asyncHandler(async (_req, res) => { const rows = (await TaxiRentalPackageType.find().sort({ name: 1 }).limit(500).lean()).map(packageTypeView); ok(res, { results: rows, rental_packages: { results: rows }, total: rows.length }); }));
    packages.get('/:id', read, asyncHandler(async (req, res) => { const p = await TaxiRentalPackageType.findById(oid(req.params.id, 'package id')).lean(); if (!p) throw ApiError.notFound('Package type not found'); ok(res, packageTypeView(p)); }));
    packages.post('/', write, asyncHandler(async (req, res) => {
        const b = parse(packageTypeBody, req.body);
        const created = (await TaxiRentalPackageType.create({ ...b, status: statusFrom(b), active: statusFrom(b) === 'active' })).toObject();
        ok(res, packageTypeView(created), 'Created', 201);
    }));
    packages.patch('/:id', write, asyncHandler(async (req, res) => {
        const b = parse(packageTypeBody.partial(), req.body);
        const set = { ...b, ...(b.status !== undefined || b.active !== undefined ? { status: statusFrom(b), active: statusFrom(b) === 'active' } : {}) };
        const p = await TaxiRentalPackageType.findByIdAndUpdate(oid(req.params.id, 'package id'), { $set: set }, { new: true }).lean();
        if (!p) throw ApiError.notFound('Package type not found');
        ok(res, packageTypeView(p));
    }));
    packages.delete('/:id', write, asyncHandler(async (req, res) => { const p = await TaxiRentalPackageType.findByIdAndDelete(oid(req.params.id, 'package id')).lean(); if (!p) throw ApiError.notFound('Package type not found'); ok(res, { id: String(p._id) }, 'Deleted'); }));

    // ---- bookings
    const bookings = express.Router();
    bookings.use(...chain);
    bookings.get('/', read, asyncHandler(async (req, res) => {
        const page = Math.max(1, parseInt(qs(req.query, 'page'), 10) || 1); const limit = Math.min(200, Math.max(1, parseInt(qs(req.query, 'limit'), 10) || 100));
        const out = await service.listForAdmin({ status: qs(req.query, 'status'), q: qs(req.query, 'search') || qs(req.query, 'q'), page, limit });
        results(res, out.rows, { total: out.total, page, limit });
    }));
    bookings.get('/:id', read, asyncHandler(async (req, res) => ok(res, await service.getForAdmin(req.params.id))));
    const moveBody = z.object({
        status: z.enum(['confirmed', 'cancelled']).optional(), adminNote: txt(500).optional(), cancelReason: txt(300).optional(),
    });
    bookings.patch('/:id', write, asyncHandler(async (req, res) => {
        const b = parse(moveBody, req.body);
        const actor = actorOf(req);
        let out = null;
        if (b.status === 'confirmed') out = await service.confirm({ id: req.params.id, actor });
        else if (b.status === 'cancelled') out = await service.cancelByStaff({ id: req.params.id, actor, reason: b.cancelReason });
        else if (req.body?.status) throw ApiError.badRequest('The hand-over and the return are recorded by the store with the meter reading (or use the hand over / take back actions here).', { code: 'USE_STORE_ACTIONS' });
        if (b.adminNote !== undefined) await TaxiRentalBooking.updateOne({ _id: oid(req.params.id, 'booking id') }, { $set: { adminNote: b.adminNote, reviewedAt: new Date() } });
        await audit(req, 'taxi.rental_booking_update', req.params.id, null, { status: b.status || null });
        ok(res, await service.getForAdmin(req.params.id), out?.changed === false ? 'Nothing to change' : 'Saved');
    }));
    const form = multipartBody({ maxFiles: 8, maxFileBytes: 8 * 1024 * 1024 });
    const photosOf = (req) => (req.files || []).filter((f) => f.field === 'photos' || f.field === 'photo').map((f) => f.buffer);
    bookings.post('/:id/handover', write, form, asyncHandler(async (req, res) => {
        const b = req.body || {};
        const out = await service.handover({ id: req.params.id, actor: actorOf(req), registration: b.registration, meterReading: b.meterReading, fuelLevel: b.fuelLevel, notes: b.notes, photos: photosOf(req) });
        await audit(req, 'taxi.rental_handover', req.params.id, null, { registration: b.registration });
        ok(res, out.booking, out.changed ? 'Handed over' : 'Already handed over');
    }));
    bookings.post('/:id/return', write, form, asyncHandler(async (req, res) => {
        const b = req.body || {};
        const out = await service.takeReturn({ id: req.params.id, actor: actorOf(req), meterReading: b.meterReading, fuelLevel: b.fuelLevel, notes: b.notes, photos: photosOf(req), collectedAmount: b.collectedAmount, collectMethod: b.collectMethod });
        await audit(req, 'taxi.rental_return', req.params.id, null, { charge: out.charge?.total });
        ok(res, out.booking, out.changed ? 'Completed' : 'Already completed', 200, { charge: out.charge, due: out.due });
    }));

    // ---- tracking and quote requests
    const tracking = express.Router();
    tracking.use(...chain);
    tracking.get('/', read, asyncHandler(async (_req, res) => ok(res, await service.trackingDashboard())));

    const quotes = express.Router();
    quotes.use(...chain);
    const quoteView = (q) => ({ ...withId(q), id: String(q._id) });
    quotes.get('/', read, asyncHandler(async (_req, res) => results(res, (await TaxiRentalQuote.find().sort({ createdAt: -1 }).limit(300).lean()).map(quoteView))));
    quotes.patch('/:id', write, asyncHandler(async (req, res) => {
        const b = parse(z.object({ status: z.enum(['pending', 'reviewing', 'quoted', 'rejected', 'closed']).optional(), adminQuotedAmount: nonNeg.optional(), adminNote: txt(500).optional() }), req.body);
        const q = await TaxiRentalQuote.findByIdAndUpdate(oid(req.params.id, 'quote id'), { $set: { ...b, reviewedAt: new Date() } }, { new: true }).lean();
        if (!q) throw ApiError.notFound('Quote request not found');
        ok(res, quoteView(q));
    }));

    return [
        // more specific paths first: they sit under /admin/types, which the catalogue also serves
        { path: '/v1/taxi/admin/types/rental-vehicles', handlers: [vehicles] },
        { path: '/v1/taxi/admin/types/rental-packages', handlers: [packages] },
        { path: '/v1/taxi/admin/service-stores', handlers: [stores] },
        { path: '/v1/taxi/admin/rental-booking-requests', handlers: [bookings] },
        { path: '/v1/taxi/admin/rental-tracking', handlers: [tracking] },
        { path: '/v1/taxi/admin/rental-quote-requests', handlers: [quotes] },
    ];
};

// ------------------------------------------------------------------------------------------------- customer + staff
export const createRentalPublicMounts = ({ auth, limiters = {}, service }) => {
    const limit = limiters.apiRateLimiter || ((_q, _s, n) => n());
    const sensitive = limiters.sensitiveActionRateLimiter || limit;
    const r = express.Router();
    const user = requireRoles(ROLES.USER);
    const me = (req) => req.user.userId;
    const form = multipartBody({ maxFiles: 1, maxFileBytes: 8 * 1024 * 1024 });

    r.get('/vehicles', limit, asyncHandler(async (req, res) => results(res, await service.catalog({ lat: qs(req.query, 'lat') || null, lng: qs(req.query, 'lng') || null }))));

    const authed = express.Router();
    authed.use(auth.authenticate, user, limit);
    authed.post('/kyc', sensitive, form, asyncHandler(async (req, res) => {
        const file = (req.files || [])[0];
        const out = await service.saveKyc({ userId: me(req), kind: String(req.body?.kind || ''), buffer: file?.buffer });
        ok(res, out, 'Uploaded', 201);
    }));
    const bookBody = z.object({
        vehicleTypeId: txt(30), packageId: txt(40), serviceStoreId: txt(30), pickupDateTime: txt(40), returnDateTime: txt(40), paymentMethod: txt(20).optional(),
        clientRequestId: txt(100).optional(), kyc: z.object({ drivingLicenseKey: txt(400), aadhaarKey: txt(400) }),
    });
    authed.post('/bookings', sensitive, asyncHandler(async (req, res) => {
        const out = await service.book({ userId: me(req), body: parse(bookBody, req.body), idempotencyKey: req.get('Idempotency-Key') || '' });
        // the checkout of an online advance rides inside the data (the apps read only `data`)
        ok(res, out.checkout ? { ...out.booking, checkout: out.checkout } : out.booking, out.replayed ? 'Already booked' : 'Booked', out.replayed ? 200 : 201);
    }));
    authed.get('/bookings', asyncHandler(async (req, res) => results(res, await service.listMine(me(req)))));
    authed.get('/bookings/active', asyncHandler(async (req, res) => ok(res, { booking: await service.activeMine(me(req)) })));
    authed.get('/bookings/:id', asyncHandler(async (req, res) => ok(res, await service.getMine(req.params.id, me(req)))));
    authed.post('/bookings/:id/cancel', sensitive, asyncHandler(async (req, res) => {
        const out = await service.cancelMine({ id: req.params.id, userId: me(req), reason: req.body?.reason });
        ok(res, out.booking, out.changed ? 'Cancelled' : 'Already cancelled', 200, { refund: out.refund ?? 0, fee: out.fee ?? 0 });
    }));
    authed.post('/bookings/:id/pay', sensitive, asyncHandler(async (req, res) => { const out = await service.createPaymentOrder({ id: req.params.id, userId: me(req) }); ok(res, { ...out.booking, checkout: out.checkout }, 'Payment ready'); }));
    authed.post('/bookings/:id/verify-payment', sensitive, asyncHandler(async (req, res) => { const out = await service.verifyPayment({ id: req.params.id, userId: me(req), body: req.body || {} }); ok(res, out.booking, out.duplicate ? 'Already paid' : 'Advance paid'); }));
    authed.post('/bookings/:id/end', sensitive, asyncHandler(async (req, res) => {
        const out = await service.endMine({ id: req.params.id, userId: me(req) });
        ok(res, { ...out.booking, estimate: out.estimate }, 'Return the vehicle to the store'); // the estimate rides inside the data: the apps read only `data`
    }));
    authed.post('/bookings/:id/location', asyncHandler(async (req, res) => {
        const b = parse(z.object({ coordinates: z.array(z.coerce.number()).length(2).optional(), lng: z.coerce.number().optional(), lat: z.coerce.number().optional(), heading: z.coerce.number().optional(), speed: z.coerce.number().optional() }), req.body);
        ok(res, await service.updateLocation({ id: req.params.id, userId: me(req), coordinates: b.coordinates || [b.lng, b.lat], heading: b.heading, speed: b.speed }));
    }));
    authed.get('/quote-requests', asyncHandler(async (req, res) => results(res, await service.listMyQuotes({ userId: me(req) }))));
    authed.post('/quote-requests', sensitive, asyncHandler(async (req, res) => ok(res, await service.createQuote({ userId: me(req), body: req.body || {} }), 'Request sent', 201)));
    r.use(authed);
    return [{ path: '/v1/taxi/rental', handlers: [r] }];
};

/**
 * The people at a store. They sign in to the delivery app like any partner (a Food / QC rider account or a taxi driver account) and a
 * store lists their phone number as staff; nothing else about their account changes.
 */
export const createRentalStaffMounts = ({ auth, limiters = {}, service }) => {
    const limit = limiters.apiRateLimiter || ((_q, _s, n) => n());
    const r = express.Router();
    r.use(auth.authenticate, requireRoles(ROLES.DELIVERY_PARTNER, ROLES.DRIVER), limit);

    const phoneOf = async (req) => {
        const id = req.user.userId;
        for (const model of ['FoodDeliveryPartner', 'QCDeliveryPartner', 'TaxiDriver']) {
            const M = mongoose.models[model];
            if (!M) continue;
            const doc = await M.findById(id).select('phone name').lean();
            if (doc?.phone) return { phone: last10(doc.phone), name: doc.name || '' };
        }
        return null;
    };
    /** The stores where this person is active staff. */
    const myStores = async (req) => {
        const who = await phoneOf(req);
        if (!who) return { who: null, stores: [] };
        const stores = await TaxiServiceStore.find({ status: 'active', staff: { $elemMatch: { phone: who.phone, active: true } } }).lean();
        return { who, stores };
    };
    const ctxOf = async (req) => {
        const { who, stores } = await myStores(req);
        if (!stores.length) throw ApiError.forbidden('You are not set up as rental staff. Ask the admin to add your phone number to a store.');
        return { who, stores, actor: { role: 'staff', name: who.name, phone: who.phone } };
    };
    const storeOf = (stores, req) => {
        const wanted = qs(req.query, 'storeId') || req.body?.storeId;
        if (wanted) { const s = stores.find((x) => String(x._id) === String(wanted)); if (!s) throw ApiError.forbidden('That store is not yours.'); return s; }
        return stores[0];
    };
    const form = multipartBody({ maxFiles: 8, maxFileBytes: 8 * 1024 * 1024 });
    const photosOf = (req) => (req.files || []).filter((f) => f.field === 'photos' || f.field === 'photo').map((f) => f.buffer);

    r.get('/me', asyncHandler(async (req, res) => {
        const { who, stores } = await myStores(req);
        ok(res, { isStaff: stores.length > 0, name: who?.name || '', stores: stores.map((s) => ({ id: String(s._id), name: s.name, address: s.address || '' })) });
    }));
    r.get('/bookings', asyncHandler(async (req, res) => { const c = await ctxOf(req); results(res, await service.listForStore({ storeId: storeOf(c.stores, req)._id, status: qs(req.query, 'status') })); }));
    r.get('/bookings/:id', asyncHandler(async (req, res) => { const c = await ctxOf(req); ok(res, await service.getForStore({ id: req.params.id, storeId: storeOf(c.stores, req)._id })); }));
    r.post('/bookings/:id/confirm', asyncHandler(async (req, res) => { const c = await ctxOf(req); const out = await service.confirm({ id: req.params.id, actor: c.actor, storeId: storeOf(c.stores, req)._id }); ok(res, out.booking, out.changed ? 'Confirmed' : 'Already confirmed'); }));
    r.post('/bookings/:id/cancel', asyncHandler(async (req, res) => { const c = await ctxOf(req); const out = await service.cancelByStaff({ id: req.params.id, actor: c.actor, storeId: storeOf(c.stores, req)._id, reason: req.body?.reason }); ok(res, out.booking, out.changed ? 'Cancelled' : 'Already cancelled'); }));
    r.get('/bookings/:id/return-preview', asyncHandler(async (req, res) => { const c = await ctxOf(req); ok(res, await service.previewReturn({ id: req.params.id, storeId: storeOf(c.stores, req)._id, meterReading: qs(req.query, 'meterReading') })); }));
    r.post('/bookings/:id/handover', form, asyncHandler(async (req, res) => {
        const c = await ctxOf(req); const b = req.body || {};
        const out = await service.handover({ id: req.params.id, actor: c.actor, storeId: storeOf(c.stores, req)._id, registration: b.registration, meterReading: b.meterReading, fuelLevel: b.fuelLevel, notes: b.notes, photos: photosOf(req) });
        ok(res, out.booking, out.changed ? 'Handed over' : 'Already handed over');
    }));
    r.post('/bookings/:id/return', form, asyncHandler(async (req, res) => {
        const c = await ctxOf(req); const b = req.body || {};
        const out = await service.takeReturn({ id: req.params.id, actor: c.actor, storeId: storeOf(c.stores, req)._id, meterReading: b.meterReading, fuelLevel: b.fuelLevel, notes: b.notes, photos: photosOf(req), collectedAmount: b.collectedAmount, collectMethod: b.collectMethod });
        ok(res, out.booking, out.changed ? 'Completed' : 'Already completed', 200, { charge: out.charge, due: out.due });
    }));
    return [{ path: '/v1/taxi/rental/staff', handlers: [r] }];
};
