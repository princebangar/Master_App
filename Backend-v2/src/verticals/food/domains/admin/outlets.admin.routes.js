import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope, zoneAllowed } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { detectZoneId } from '../../../../core/zones/geo.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodBrand } from '../restaurants/brand.model.js';
import { FoodZone } from './pricingConfig.models.js';
import { outletFields, buildOutletDocument, nextOutletCode, outletView } from '../restaurants/outletForm.js';
import { ok, parse, oid, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Outlets (admin): every restaurant that sits under a brand, one row each. The brand is what the form calls "Restaurant ID".
 *
 *   GET    /outlets                       list. ?brandId= ?online=online|offline ?active=active|inactive ?status= ?search= ?page= ?limit=
 *   GET    /outlets/:id                   one outlet, all form fields
 *   POST   /outlets                       create under a brand; the admin made it, so it is approved at once
 *   PATCH  /outlets/:id                   edit any form field
 *   PATCH  /outlets/:id/availability      { isAcceptingOrders }  online / offline (needs an approved, active outlet)
 *   PATCH  /outlets/:id/active            { isActive }           the admin's master switch; inactive forces offline
 *
 * Two switches on purpose: Active/Inactive is the admin's ("this outlet is shut"), Online/Offline is the owner's ("we are open now").
 */
const createSchema = z.object({ brandId: z.string().regex(/^[a-f\d]{24}$/i, 'Choose the restaurant'), ...outletFields }).strip();
const patchSchema = z.object(Object.fromEntries(Object.entries(outletFields).map(([k, v]) => [k, v.optional()]))).strip();

export const createOutletsAdminRouter = () => {
    const r = express.Router();
    const scoped = (req, f = {}) => { const z_ = zoneScope(req); return z_ ? { ...f, zoneId: { $in: z_ } } : f; };

    const loadDoc = async (req, id) => {
        const o = await FoodRestaurant.findOne(scoped(req, { _id: oid(id, 'outlet id'), brandId: { $ne: null }, deletedAt: null }));
        if (!o) throw ApiError.notFound('Outlet not found');
        return o;
    };
    const present = async (id) => {
        const o = await FoodRestaurant.findById(id).populate('brandId', 'name').populate('zoneId', 'name').lean();
        return outletView(o);
    };
    /** The zone for a pin: the chosen one when the pin is inside it, else the one that covers the pin. */
    const resolveZone = async (req, f) => {
        const zones = await FoodZone.find({ isActive: true }).lean();
        const covering = detectZoneId(zones, [f.longitude, f.latitude]);
        const zoneId = f.zoneId || covering;
        if (!zoneId) throw ApiError.badRequest('No active zone covers this location. Pick a point inside a zone.', { code: 'OUT_OF_SERVICE' });
        if (f.zoneId && String(covering) !== String(f.zoneId)) throw ApiError.badRequest('The map pin is outside the zone you chose.', { code: 'PIN_OUTSIDE_ZONE' });
        if (!zoneAllowed(req, zoneId)) throw ApiError.forbidden('That zone is outside your access.');
        return zoneId;
    };
    const dup = (err) => {
        if (err?.code === 11000) throw ApiError.conflict('This restaurant already has an outlet with this name and owner phone.', { code: 'OUTLET_EXISTS' });
        throw err;
    };

    r.get('/outlets', need('restaurants'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query);
        const base = scoped(req, { brandId: { $ne: null }, deletedAt: null });
        const filter = { ...base };
        const and = [];
        const brandId = qs(req.query, 'brandId');
        if (brandId) filter.brandId = oid(brandId, 'brand id');
        const online = qs(req.query, 'online');
        if (online === 'online') Object.assign(filter, { isAcceptingOrders: { $ne: false }, isActive: { $ne: false } });
        else if (online === 'offline') and.push({ $or: [{ isAcceptingOrders: false }, { isActive: false }] });
        const active = qs(req.query, 'active');
        if (active === 'active') filter.isActive = { $ne: false };
        else if (active === 'inactive') filter.isActive = false;
        const status = qs(req.query, 'status');
        if (['pending', 'approved', 'rejected'].includes(status)) filter.status = status;
        const search = searchRe(qs(req.query, 'search'));
        if (search) and.push({ $or: [{ restaurantName: search }, { outletName: search }, { outletCode: search }, { ownerPhone: search }, { city: search }] });
        if (and.length) filter.$and = and;
        const live = { ...base, status: 'approved' };
        const [rows, total, online_, offline_, active_, inactive_, pending_] = await Promise.all([
            FoodRestaurant.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('brandId', 'name').populate('zoneId', 'name').lean(),
            FoodRestaurant.countDocuments(filter),
            FoodRestaurant.countDocuments({ ...live, isAcceptingOrders: { $ne: false }, isActive: { $ne: false } }),
            FoodRestaurant.countDocuments({ ...live, $or: [{ isAcceptingOrders: false }, { isActive: false }] }),
            FoodRestaurant.countDocuments({ ...base, isActive: { $ne: false } }),
            FoodRestaurant.countDocuments({ ...base, isActive: false }),
            FoodRestaurant.countDocuments({ ...base, status: 'pending' }),
        ]);
        ok(res, { outlets: rows.map((o) => outletView(o)), total, page, limit, meta: metaOf(total, page, limit), counts: { online: online_, offline: offline_, active: active_, inactive: inactive_, pending: pending_ } });
    }));

    r.get('/outlets/:id', need('restaurants'), asyncHandler(async (req, res) => {
        const o = await loadDoc(req, req.params.id);
        ok(res, { outlet: await present(o._id) });
    }));

    r.post('/outlets', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const f = parse(createSchema, req.body);
        const brand = await FoodBrand.findOne({ _id: oid(f.brandId, 'restaurant id'), deletedAt: null }).lean();
        if (!brand) throw ApiError.notFound('Restaurant not found');
        if (brand.status === 'inactive') throw ApiError.conflict('This restaurant is inactive. Activate it before adding outlets.', { code: 'BRAND_INACTIVE' });
        const zoneId = await resolveZone(req, f);
        const sibling = (await FoodRestaurant.findOne({ brandId: brand._id, deletedAt: null, status: 'approved' }).sort({ createdAt: 1 }).lean())
            || (await FoodRestaurant.findOne({ brandId: brand._id, deletedAt: null }).sort({ createdAt: 1 }).lean());
        const doc = buildOutletDocument({ form: f, brand, sibling, zoneId, outletCode: await nextOutletCode() });
        let saved;
        try { saved = await FoodRestaurant.create({ ...doc, status: 'approved' }); } catch (err) { dup(err); }
        await recordAudit(req, 'outlet.create', { entity: 'outlet', entityId: saved._id, after: { brandId: f.brandId, outletName: f.outletName, outletCode: saved.outletCode } });
        ok(res, { outlet: await present(saved._id) }, 'Outlet created', 201);
    }));

    r.patch('/outlets/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const o = await loadDoc(req, req.params.id);
        const f = parse(patchSchema, req.body);
        const brand = await FoodBrand.findById(o.brandId).select('name').lean();
        const lat = f.latitude ?? o.location?.latitude;
        const lng = f.longitude ?? o.location?.longitude;
        if (f.latitude !== undefined || f.longitude !== undefined || f.zoneId) {
            f.zoneId = await resolveZone(req, { ...f, latitude: lat, longitude: lng });
        }
        const address = ['addressLine1', 'addressLine2', 'area', 'landmark', 'city', 'state', 'pincode'];
        for (const k of address) if (f[k] !== undefined) o[k] = f[k];
        if (f.outletName) { o.outletName = f.outletName; o.restaurantName = `${brand?.name || ''} - ${f.outletName}`.trim(); }
        for (const k of ['ownerName', 'ownerEmail', 'ownerPhone', 'openingTime', 'closingTime', 'openDays', 'cuisines']) if (f[k] !== undefined) o[k] = f[k];
        if (f.contactNumber !== undefined) o.primaryContactNumber = f.contactNumber;
        if (f.isVeg !== undefined) o.pureVegRestaurant = f.isVeg;
        if (f.mainImage !== undefined) o.coverImage = f.mainImage;
        if (f.images !== undefined) o.galleryImages = f.images;
        if (f.deliveryRadiusKm !== undefined) { o.serviceRadiusKm = f.deliveryRadiusKm; o.serviceRadiusUpdatedBy = 'admin'; o.serviceRadiusUpdatedAt = new Date(); }
        if (f.estimatedDeliveryTimeMinutes !== undefined) { o.estimatedDeliveryTimeMinutes = f.estimatedDeliveryTimeMinutes; o.estimatedDeliveryTime = `${f.estimatedDeliveryTimeMinutes} mins`; }
        if (f.zoneId) o.zoneId = f.zoneId;
        if (f.latitude !== undefined || f.longitude !== undefined || f.formattedAddress !== undefined || address.some((k) => f[k] !== undefined)) {
            o.location = {
                ...(o.location?.toObject?.() || {}), type: 'Point', coordinates: [lng, lat], latitude: lat, longitude: lng,
                ...(f.formattedAddress !== undefined ? { formattedAddress: f.formattedAddress } : {}),
                ...Object.fromEntries(address.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])),
            };
        }
        try { await o.save(); } catch (err) { dup(err); }
        await recordAudit(req, 'outlet.update', { entity: 'outlet', entityId: o._id, after: Object.keys(f) });
        ok(res, { outlet: await present(o._id) }, 'Outlet updated');
    }));

    r.patch('/outlets/:id/availability', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { isAcceptingOrders } = parse(z.object({ isAcceptingOrders: z.boolean() }), req.body);
        const o = await loadDoc(req, req.params.id);
        if (o.status !== 'approved') throw ApiError.conflict('This outlet is not approved yet.', { code: 'OUTLET_NOT_APPROVED' });
        if (isAcceptingOrders && o.isActive === false) throw ApiError.conflict('This outlet is inactive. Activate it first.', { code: 'OUTLET_INACTIVE' });
        await FoodRestaurant.updateOne({ _id: o._id }, { $set: { isAcceptingOrders } });
        await recordAudit(req, 'outlet.availability', { entity: 'outlet', entityId: o._id, after: { isAcceptingOrders } });
        ok(res, { outlet: await present(o._id) }, isAcceptingOrders ? 'Outlet is online' : 'Outlet is offline');
    }));

    r.patch('/outlets/:id/active', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { isActive } = parse(z.object({ isActive: z.boolean() }), req.body);
        const o = await loadDoc(req, req.params.id);
        await FoodRestaurant.updateOne({ _id: o._id }, { $set: isActive ? { isActive: true } : { isActive: false, isAcceptingOrders: false } });
        await recordAudit(req, 'outlet.active', { entity: 'outlet', entityId: o._id, after: { isActive } });
        ok(res, { outlet: await present(o._id) }, isActive ? 'Outlet activated' : 'Outlet deactivated');
    }));

    return r;
};
