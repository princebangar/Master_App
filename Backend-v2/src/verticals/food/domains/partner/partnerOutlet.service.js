import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { detectZoneId, zoneContains } from '../../../../core/zones/geo.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodOutlet } from '../restaurants/outlet.model.js';
import { FoodZone, FoodServiceRadiusSettings } from '../admin/pricingConfig.models.js';
import { validateServiceRadius } from '../restaurants/serviceRadius.js';
import { images as defaultImages } from './images.js';
import { parseWith, PHONE } from './partner.validators.js';
import { normalizeTimings, summariseTimings } from './partnerAccount.service.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';

/**
 * The restaurant partner's outlet: where it cooks and how it serves. One primary outlet per restaurant for now.
 *
 *   GET /v1/food/restaurant/outlet    the outlet (or null) and what is still missing before customers can order from it
 *   PUT /v1/food/restaurant/outlet    save any part of it (only what is sent changes)
 *
 * Orders, menu, wallet, dispatch and the customer listing still read the restaurant record, so every save also projects
 * the operational fields (address, pin, zone, cuisines, hours, food type, menu photos, radius) onto it.
 * The restaurant id always comes from the TOKEN.
 *
 * Review: when the OWNER saves an outlet that is already live (approved, with everything customers need), the change is not applied.
 * It is kept as `outletReview` (pending) and the outlet keeps trading on what is on file until an admin approves it (`applyChanges`)
 * or rejects it. Setting an outlet up for the first time, a pending outlet and the admin's own saves apply straight away.
 * A rejected outlet that the owner edits goes back to pending, for the admin to look at again.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const text = (max, min = 0) => z.string().trim().min(min).max(max);
const bool = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true');
const num = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());
const blank = (v) => (v === '' || v === null ? undefined : v);
const csv = (maxItems, maxLen = 60) => z.union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : String(v).split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(maxLen)).max(maxItems));
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm').transform((s) => s.padStart(5, '0'));
const DAY = z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
const EMAIL = z.string().trim().toLowerCase().email().max(254);
const minutes = (min, max) => z.preprocess(blank, num.pipe(z.number().int().min(min).max(max)).optional());

const outletSchema = z.object({
    name: text(100, 2),
    description: text(500),
    openingTime: HHMM, closingTime: HHMM,
    openDays: csv(7).pipe(z.array(DAY)),
    addressLine1: text(200), addressLine2: text(200), area: text(100), landmark: text(150),
    city: text(100), state: text(100), pincode: text(10), formattedAddress: text(300),
    latitude: z.preprocess(blank, num.pipe(z.number().min(-90).max(90)).optional()),
    longitude: z.preprocess(blank, num.pipe(z.number().min(-180).max(180)).optional()),
    zoneId: z.string().trim(),
    isVeg: bool,
    cuisines: csv(20),
    estimatedDeliveryTimeMinutes: minutes(5, 240),
    preparationTimeMinutes: minutes(1, 180),
    deliveryRadiusKm: z.preprocess(blank, num.optional()),
    contactNumber: PHONE,
    email: z.union([z.literal(''), EMAIL]),
    fulfilment: z.object({ delivery: bool.optional(), pickup: bool.optional() }),
}).partial().strip();

/** What an outlet needs before customers can order from it, as the app shows it. */
const CHECKLIST = [
    { key: 'name', label: 'Outlet name', done: (o) => !!o.name },
    { key: 'location', label: 'Location on the map', done: (o) => Array.isArray(o.location?.coordinates) && o.location.coordinates.length === 2 },
    { key: 'address', label: 'Address', done: (o) => !!(o.addressLine1 || o.formattedAddress) },
    { key: 'city', label: 'City', done: (o) => !!o.city },
    { key: 'zone', label: 'Delivery zone', done: (o) => !!o.zoneId },
    { key: 'timings', label: 'Opening and closing time', done: (o) => !!o.openingTime && !!o.closingTime },
    { key: 'deliveryTime', label: 'Delivery time', done: (o) => Number(o.estimatedDeliveryTimeMinutes) > 0 },
    { key: 'openDays', label: 'Open days', done: (o) => (o.openDays || []).length > 0 },
    { key: 'cuisines', label: 'Cuisine type', done: (o) => (o.cuisines || []).length > 0 },
    { key: 'isVeg', label: 'Veg or non-veg', done: (o) => typeof o.isVeg === 'boolean' },
    { key: 'contactNumber', label: 'Outlet contact number', done: (o) => !!o.contactNumber },
];
const checklistOf = (o) => {
    const missing = CHECKLIST.filter((c) => !c.done(o || {})).map((c) => c.label);
    return { complete: missing.length === 0, missing };
};

const serialize = (o, zoneName = '') => ({
    id: o._id ? String(o._id) : '', restaurantId: String(o.restaurantId), isPrimary: o.isPrimary !== false,
    name: o.name || '', logo: o.logo || '', images: o.images || [], description: o.description || '',
    openingTime: o.openingTime || '', closingTime: o.closingTime || '', openDays: o.openDays || [],
    addressLine1: o.addressLine1 || '', addressLine2: o.addressLine2 || '', area: o.area || '', landmark: o.landmark || '',
    city: o.city || '', state: o.state || '', pincode: o.pincode || '', formattedAddress: o.formattedAddress || '',
    latitude: o.location?.coordinates?.[1] ?? null, longitude: o.location?.coordinates?.[0] ?? null,
    zoneId: o.zoneId ? String(o.zoneId) : '', zoneName,
    isVeg: typeof o.isVeg === 'boolean' ? o.isVeg : null, menuImages: o.menuImages || [], cuisines: o.cuisines || [],
    estimatedDeliveryTimeMinutes: o.estimatedDeliveryTimeMinutes ?? null, preparationTimeMinutes: o.preparationTimeMinutes ?? null,
    deliveryRadiusKm: o.deliveryRadiusKm ?? null,
    contactNumber: o.contactNumber || '', email: o.email || '',
    fulfilment: { delivery: o.fulfilment?.delivery !== false, pickup: o.fulfilment?.pickup === true },
    updatedAt: o.updatedAt,
});

/**
 * A restaurant that signed up before outlets existed (or through the admin panel) already has its address, pin, zone, hours and
 * cuisines on its own record. Until its outlet is first saved, show that as the outlet (not stored), so a live restaurant is not
 * told to set up what it already has, and the form opens filled in.
 */
const virtualOutlet = (r) => {
    const onboarded = !!(r.location || r.addressLine1);
    const mins = Number.parseInt(String(r.estimatedDeliveryTime || ''), 10);
    return {
        restaurantId: r._id, isPrimary: true, name: r.outletName || r.restaurantName, logo: r.profileImage || '', images: r.galleryImages || [], description: r.description || '',
        openingTime: r.openingTime, closingTime: r.closingTime, openDays: r.openDays || [],
        addressLine1: r.addressLine1, addressLine2: r.addressLine2, area: r.area, landmark: r.landmark, city: r.city, state: r.state, pincode: r.pincode,
        formattedAddress: r.location?.formattedAddress, location: r.location?.coordinates?.length === 2 ? { type: 'Point', coordinates: r.location.coordinates, latitude: r.location.coordinates[1], longitude: r.location.coordinates[0] } : undefined, zoneId: r.zoneId,
        isVeg: onboarded ? r.pureVegRestaurant === true : undefined, menuImages: r.menuImages || [], cuisines: r.cuisines || [],
        estimatedDeliveryTimeMinutes: Number.isFinite(mins) ? mins : undefined, deliveryRadiusKm: r.serviceRadiusKm ?? undefined,
        contactNumber: r.primaryContactNumber, email: '', fulfilment: { delivery: true, pickup: false },
    };
};

export const createPartnerOutletDetails = ({ Outlet = FoodOutlet, Restaurant = FoodRestaurant, Zone = FoodZone, images = defaultImages } = {}) => {
    const restaurant = async (rid) => {
        const r = await Restaurant.findOne({ _id: oid(rid), deletedAt: null }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };
    const primary = (rid) => Outlet.findOne({ restaurantId: oid(rid), isPrimary: true }).lean();
    const zoneNameOf = async (zoneId) => {
        if (!zoneId) return '';
        const z = await Zone.findById(zoneId).select('name zoneName').lean();
        return z?.name || z?.zoneName || '';
    };

    const pendingChanges = (r) => (r.outletReview?.status === 'pending' ? r.outletReview.changes || {} : {});
    const reviewView = (r) => {
        const rv = r.outletReview;
        if (!rv || !['pending', 'rejected'].includes(rv.status)) return null;
        return { status: rv.status, submittedAt: rv.submittedAt || null, rejectionReason: rv.rejectionReason || '', fields: Object.keys(rv.changes || {}) };
    };

    /** The outlet as the owner sees it: what is on file with their waiting change on top, and whether it is complete as it is LIVE. */
    const get = async (rid) => {
        const r = await restaurant(rid);
        const saved = await primary(rid);
        const live = saved || virtualOutlet(r);
        const shown = { ...live, ...pendingChanges(r) };
        return { outlet: serialize(shown, await zoneNameOf(shown.zoneId)), saved: !!saved, ...checklistOf(live), review: reviewView(r) };
    };

    /** The zone for a pin: the one chosen if it contains the pin, else the one that does. A pin outside every zone is refused. */
    const pickZone = async (zoneId, lat, lng) => {
        const zones = await Zone.find({ isActive: true }).lean();
        if (zoneId) {
            if (!mongoose.Types.ObjectId.isValid(zoneId)) throw ApiError.badRequest('Choose a valid delivery zone');
            const z = zones.find((x) => String(x._id) === String(zoneId));
            if (!z) throw ApiError.badRequest('That delivery zone is not available');
            if (lat !== undefined && !zoneContains(z, lat, lng)) throw ApiError.badRequest('This location is outside the selected zone. Pick a location inside it, or choose the zone that covers it.');
            return z._id;
        }
        const found = detectZoneId(zones, [lng, lat]);
        if (!found) throw ApiError.badRequest('No approved zone covers this location. Add your zone under Zones and wait for the admin to approve it.', { code: 'OUT_OF_SERVICE' });
        return oid(found);
    };

    /** Write an outlet change for real: the outlet record, then the same fields onto the restaurant record that orders and listings read. */
    const apply = async (rid, fullSet, r, current) => {
        // The week's opening hours live on the restaurant record only (not on the outlet record); the rest is the outlet's.
        const { outletTimings, ...set } = fullSet;
        // The first save of a restaurant that already had these details on its own record keeps them: only what is sent changes.
        if (!current) {
            for (const [k, v] of Object.entries(virtualOutlet(r))) {
                if (k === 'restaurantId' || k === 'isPrimary') continue;
                if (set[k] === undefined && v !== undefined && v !== null && v !== '') set[k] = v;
            }
            set.name = set.name || r.restaurantName;
        }
        let saved = current || null;
        try {
            if (Object.keys(set).length) {
                saved = await Outlet.findOneAndUpdate(
                    { restaurantId: oid(rid), isPrimary: true },
                    { $set: set },
                    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
                ).lean();
            }
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('Your outlet was just saved from another device. Reload and try again.', { code: 'CONFLICT' });
            throw err;
        }

        // Project onto the restaurant record that orders, dispatch and the customer listing read.
        const proj = {};
        for (const k of ['addressLine1', 'addressLine2', 'area', 'landmark', 'city', 'state', 'pincode', 'cuisines', 'openingTime', 'closingTime', 'openDays']) if (set[k] !== undefined) proj[k] = set[k];
        if (set.isVeg !== undefined) proj.pureVegRestaurant = set.isVeg;
        if (set.estimatedDeliveryTimeMinutes !== undefined) { proj.estimatedDeliveryTime = `${set.estimatedDeliveryTimeMinutes} mins`; proj.estimatedDeliveryTimeMinutes = set.estimatedDeliveryTimeMinutes; }
        if (set.menuImages !== undefined) proj.menuImages = set.menuImages;
        if (set.images !== undefined) proj.galleryImages = set.images;
        if (set.deliveryRadiusKm !== undefined) proj.serviceRadiusKm = set.deliveryRadiusKm;
        if (set.zoneId !== undefined) proj.zoneId = set.zoneId;
        if (set.location) {
            proj.location = {
                ...set.location,
                formattedAddress: saved.formattedAddress, addressLine1: saved.addressLine1, addressLine2: saved.addressLine2, area: saved.area,
                city: saved.city, state: saved.state, pincode: saved.pincode, landmark: saved.landmark,
            };
        } else if (r.location && ['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark'].some((k) => proj[k] !== undefined)) {
            proj.location = { ...r.location, ...Object.fromEntries(['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark'].filter((k) => proj[k] !== undefined).map((k) => [k, proj[k]])) };
        }
        if (outletTimings) Object.assign(proj, { outletTimings }, summariseTimings(outletTimings));
        if (Object.keys(proj).length) await Restaurant.updateOne({ _id: oid(rid) }, { $set: proj });
        return saved;
    };

    const save = async (rid, body, files = [], { review = false } = {}) => {
        const f = parseWith(outletSchema, body);
        const r = await restaurant(rid);
        const current = await primary(rid);
        const live = current || virtualOutlet(r);
        // An owner's edit of a live outlet waits for the admin; everything else applies at once.
        const staging = review && r.status === 'approved' && checklistOf(live).complete;
        const pending = staging ? pendingChanges(r) : {};
        const set = {};

        for (const k of ['name', 'description', 'openingTime', 'closingTime', 'openDays', 'addressLine1', 'addressLine2', 'area', 'landmark', 'city', 'state', 'pincode',
            'formattedAddress', 'isVeg', 'cuisines', 'estimatedDeliveryTimeMinutes', 'preparationTimeMinutes', 'contactNumber', 'email']) {
            if (f[k] !== undefined) set[k] = f[k];
        }
        const openT = set.openingTime ?? pending.openingTime ?? current?.openingTime;
        const closeT = set.closingTime ?? pending.closingTime ?? current?.closingTime;
        if (openT && closeT && openT === closeT) throw ApiError.badRequest('Opening time and closing time cannot be the same');
        if (f.fulfilment) {
            const was = pending.fulfilment || current?.fulfilment;
            const merged = { delivery: f.fulfilment.delivery ?? (was?.delivery !== false), pickup: f.fulfilment.pickup ?? (was?.pickup === true) };
            if (!merged.delivery && !merged.pickup) throw ApiError.badRequest('Choose delivery, pickup or both');
            set.fulfilment = merged;
        }
        if (f.deliveryRadiusKm !== undefined) {
            const v = validateServiceRadius(f.deliveryRadiusKm, await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean());
            if (!v.ok) throw ApiError.badRequest(v.reason);
            set.deliveryRadiusKm = v.radiusKm;
        }

        // The pin and the zone move together.
        if ((f.latitude === undefined) !== (f.longitude === undefined)) throw ApiError.badRequest('Send both latitude and longitude');
        const movedPin = f.latitude !== undefined;
        if (movedPin) {
            set.location = { type: 'Point', coordinates: [f.longitude, f.latitude], latitude: f.latitude, longitude: f.longitude };
            set.zoneId = await pickZone(f.zoneId || undefined, f.latitude, f.longitude);
        } else if (f.zoneId) {
            const c = (pending.location || current?.location)?.coordinates;
            set.zoneId = await pickZone(f.zoneId, c ? c[1] : undefined, c ? c[0] : undefined);
        }

        // Pictures: a file sent with the request, or a link this server gave out earlier. Anything else is refused.
        const baseline = { ...live, ...pending }; // what is on record now (and any waiting change): an image already there is unchanged, even an older outside link
        const keep = (k) => baseline[k];
        if (body?.logo !== undefined || files.some((x) => x.field === 'logo')) set.logo = await images.one({ files, field: 'logo', ref: body?.logo, folder: 'restaurant-outlet', current: [keep('logo')].filter(Boolean) });
        if (body?.images !== undefined || files.some((x) => x.field === 'images')) set.images = await images.many({ files, field: 'images', refs: body?.images, folder: 'restaurant-outlet', current: keep('images') || [], max: 10 });
        if (body?.menuImages !== undefined || files.some((x) => x.field === 'menuImages')) set.menuImages = await images.many({ files, field: 'menuImages', refs: body?.menuImages, folder: 'restaurant-menu', current: keep('menuImages') || [], max: 10 });

        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');

        if (staging) {
            // The admin is shown only what really changed, not every field the form sent back.
            const baseline = { ...live, ...pending };
            const same = (a, b) => {
                const norm = (v) => (Array.isArray(v) ? JSON.stringify([...v].map(String).sort()) : v && typeof v === 'object' ? JSON.stringify(v?.coordinates ?? v) : String(v ?? ''));
                return norm(a) === norm(b);
            };
            for (const k of Object.keys(set)) if (k !== 'location' ? same(set[k], baseline[k]) : same(set.location?.coordinates, baseline.location?.coordinates)) delete set[k];
            if (set.zoneId && same(set.zoneId, baseline.zoneId)) delete set.zoneId;
            if (!Object.keys(set).length) return get(rid);
            await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, { $set: { outletReview: { status: 'pending', changes: { ...pending, ...set }, submittedAt: new Date() } } });
            if (r.outletReview?.status !== 'pending') await tellAdmins('outlet-changes', { name: r.restaurantName, zoneId: r.zoneId, entityId: rid });
            return get(rid);
        }
        const saved = await apply(rid, set, r, current);
        // A rejected outlet the owner has fixed goes back to the admin.
        if (review && r.status === 'rejected') await Restaurant.updateOne({ _id: oid(rid), status: 'rejected', deletedAt: null }, { $set: { status: 'pending', rejectionReason: '' }, $unset: { rejectedAt: '' } });

        return { outlet: serialize(saved, await zoneNameOf(saved.zoneId)), ...checklistOf(saved), review: null };
    };

    /**
     * Admin or older screens edit the restaurant record directly (address, pin, zone, cuisines, hours, food type, menu photos, radius). If the
     * restaurant already has a saved outlet, bring those shared fields across so the two never disagree. Outlet-only fields (name, logo,
     * photos, description, email, preparation time, order types) are left alone.
     */
    const SHARED = ['addressLine1', 'addressLine2', 'area', 'landmark', 'city', 'state', 'pincode', 'formattedAddress', 'location', 'zoneId', 'cuisines', 'openingTime', 'closingTime', 'openDays', 'isVeg', 'menuImages', 'estimatedDeliveryTimeMinutes', 'deliveryRadiusKm', 'contactNumber'];
    const pull = async (rid) => {
        const saved = await primary(rid);
        if (!saved) return false;
        const r = await Restaurant.findOne({ _id: oid(rid), deletedAt: null }).lean();
        if (!r) return false;
        const v = virtualOutlet(r);
        const set = Object.fromEntries(SHARED.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]));
        if (Object.keys(set).length) await Outlet.updateOne({ _id: saved._id }, { $set: set });
        return true;
    };

    /** The admin approves a waiting change: it goes on file for real and the review closes. Returns the saved outlet. */
    const applyChanges = async (rid, changes) => {
        const r = await restaurant(rid);
        const current = await primary(rid);
        return apply(rid, changes, r, current);
    };

    /** For the admin: the outlet as it is live, as it would be with the waiting change, and which of its fields the change touches. */
    const preview = async (rid) => {
        const r = await restaurant(rid);
        const saved = await primary(rid);
        const live = saved || virtualOutlet(r);
        const changes = pendingChanges(r);
        const after = { ...live, ...changes };
        const was = r.outletTimings || null;
        return { before: { ...serialize(live, await zoneNameOf(live.zoneId)), outletTimings: was }, after: { ...serialize(after, await zoneNameOf(after.zoneId)), outletTimings: changes.outletTimings || was }, keys: Object.keys(changes) };
    };

    /**
     * PUT /outlet-timings. The opening hours of a LIVE outlet are part of what customers rely on, so an owner's change waits for the admin like the rest of
     * the outlet (kept in the outlet's waiting change as `outletTimings`; the live hours keep applying until then). An outlet that is not live yet, or an
     * admin's own save, applies at once.
     */
    const saveTimings = async (rid, body, { review = false } = {}) => {
        const timings = normalizeTimings(body);
        const r = await restaurant(rid);
        const live = (await primary(rid)) || virtualOutlet(r);
        if (review && r.status === 'approved' && checklistOf(live).complete) {
            const pending = pendingChanges(r);
            await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, { $set: { outletReview: { status: 'pending', changes: { ...pending, outletTimings: timings }, submittedAt: new Date() } } });
            if (r.outletReview?.status !== 'pending') await tellAdmins('outlet-changes', { name: r.restaurantName, zoneId: r.zoneId, entityId: rid });
            return { outletTimings: timings, isAcceptingOrders: r.isAcceptingOrders !== false, review: { status: 'pending', fields: Object.keys({ ...pending, outletTimings: 1 }) } };
        }
        await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, { $set: { outletTimings: timings, ...summariseTimings(timings) } });
        await pull(rid).catch(() => {}); // keep a saved outlet in step
        return { outletTimings: timings, review: null };
    };

    /** The hours the owner should see: the ones waiting for approval when there are some, with where that review stands. */
    const pendingTimings = async (rid) => {
        const r = await restaurant(rid);
        return { timings: pendingChanges(r).outletTimings || null, review: reviewView(r) };
    };

    return { get, save, pull, applyChanges, preview, saveTimings, pendingTimings };
};
