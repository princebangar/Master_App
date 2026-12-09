import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { detectZoneId, zoneContains } from '../../../../core/zones/geo.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCZone, QCServiceRadiusSettings } from '../admin/pricingConfig.models.js';
import { validateServiceRadius } from '../restaurants/serviceRadius.js';
import { images as defaultImages } from './images.js';
import { parseWith, PHONE } from './partner.validators.js';
import { normalizeTimings, summariseTimings } from './partnerAccount.service.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';

/**
 * The partner's store: where it sells from and how it serves. (Food calls the same thing an outlet; the two mean the same.)
 *
 *   GET /v1/qc/restaurant/store    the store and what is still missing before customers can order from it
 *   PUT /v1/qc/restaurant/store    save any part of it (only what is sent changes)
 *
 * A store is one record (`qc_sellers`): there is no separate store collection, so what the owner saves here is what orders, dispatch and the
 * customer listing read. Differences from a Food outlet: no veg / non-veg and no cuisines (a shop sells products, not a menu card), and the
 * delivery time takes the place of the preparation time.
 *
 * Review: when the OWNER saves a store that is already live (approved, with everything customers need), the change is not applied. It is kept as
 * `storeReview` (pending) and the store keeps trading on what is on file until an admin approves it (`applyChanges`) or turns it down.
 * Setting a store up for the first time, a pending store and an admin's own edit apply at once. A rejected store the owner fixes goes back to pending.
 * The store id always comes from the TOKEN.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const text = (max, min = 0) => z.string().trim().min(min).max(max);
const num = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());
const blank = (v) => (v === '' || v === null ? undefined : v);
const csv = (maxItems, maxLen = 60) => z.union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : String(v).split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(maxLen)).max(maxItems));
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm').transform((s) => s.padStart(5, '0'));
const DAY = z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
const minutes = (min, max) => z.preprocess(blank, num.pipe(z.number().int().min(min).max(max)).optional());

const storeSchema = z.object({
    name: text(100, 2),
    description: text(500),
    openingTime: HHMM, closingTime: HHMM,
    openDays: csv(7).pipe(z.array(DAY)),
    addressLine1: text(200), addressLine2: text(200), area: text(100), landmark: text(150),
    city: text(100), state: text(100), pincode: text(10), formattedAddress: text(300),
    latitude: z.preprocess(blank, num.pipe(z.number().min(-90).max(90)).optional()),
    longitude: z.preprocess(blank, num.pipe(z.number().min(-180).max(180)).optional()),
    zoneId: z.string().trim(),
    estimatedDeliveryTimeMinutes: minutes(5, 240),
    deliveryRadiusKm: z.preprocess(blank, num.optional()),
    contactNumber: PHONE,
}).partial().strip();

const ADDRESS = ['addressLine1', 'addressLine2', 'area', 'landmark', 'city', 'state', 'pincode'];

/** What a store needs before customers can order from it, as the app shows it. */
const CHECKLIST = [
    { label: 'Store name', done: (o) => !!o.name },
    { label: 'Location on the map', done: (o) => o.latitude != null && o.longitude != null },
    { label: 'Address', done: (o) => !!(o.addressLine1 || o.formattedAddress) },
    { label: 'City', done: (o) => !!o.city },
    { label: 'Delivery zone', done: (o) => !!o.zoneId },
    { label: 'Opening and closing time', done: (o) => !!o.openingTime && !!o.closingTime },
    { label: 'Open days', done: (o) => (o.openDays || []).length > 0 },
    { label: 'Delivery time', done: (o) => o.estimatedDeliveryTimeMinutes != null },
    { label: 'Store contact number', done: (o) => !!o.contactNumber },
];
export const checklistOf = (o) => {
    const missing = CHECKLIST.filter((c) => !c.done(o || {})).map((c) => c.label);
    return { complete: missing.length === 0, missing };
};

/** The record as the app's store form sees it. */
export const viewOf = (r, zoneName = '') => {
    const mins = r.estimatedDeliveryTimeMinutes ?? (Number.parseInt(String(r.estimatedDeliveryTime || ''), 10) || null);
    return {
        id: String(r._id), name: r.restaurantName || '', logo: r.profileImage || '', images: r.galleryImages || [], description: r.description || '',
        openingTime: r.openingTime || '', closingTime: r.closingTime || '', openDays: r.openDays || [],
        addressLine1: r.addressLine1 || r.location?.addressLine1 || '', addressLine2: r.addressLine2 || r.location?.addressLine2 || '', area: r.area || r.location?.area || '',
        landmark: r.landmark || r.location?.landmark || '', city: r.city || r.location?.city || '', state: r.state || r.location?.state || '', pincode: r.pincode || r.location?.pincode || '',
        formattedAddress: r.location?.formattedAddress || '',
        latitude: r.location?.coordinates?.[1] ?? null, longitude: r.location?.coordinates?.[0] ?? null,
        zoneId: r.zoneId ? String(r.zoneId) : '', zoneName, storeType: r.storeType || 'grocery',
        estimatedDeliveryTimeMinutes: mins, deliveryRadiusKm: r.serviceRadiusKm ?? null,
        contactNumber: r.primaryContactNumber || '', updatedAt: r.updatedAt,
    };
};

export const createPartnerStore = ({ Restaurant = QCSeller, Zone = QCZone, images = defaultImages, now = () => new Date() } = {}) => {
    const restaurant = async (rid) => {
        const r = await Restaurant.findOne({ _id: oid(rid), deletedAt: null }).lean();
        if (!r) throw ApiError.notFound('Store not found');
        return r;
    };
    const zoneNameOf = async (zoneId) => {
        if (!zoneId) return '';
        const z = await Zone.findById(zoneId).select('name zoneName').lean();
        return z?.name || z?.zoneName || '';
    };
    const pendingChanges = (r) => (r.storeReview?.status === 'pending' ? r.storeReview.changes || {} : {});
    const reviewView = (r) => {
        const rv = r.storeReview;
        if (!rv || !['pending', 'rejected'].includes(rv.status)) return null;
        return { status: rv.status, submittedAt: rv.submittedAt || null, rejectionReason: rv.rejectionReason || '', fields: Object.keys(rv.changes || {}) };
    };

    /** The store as its owner sees it: what is on file with their waiting change on top, and whether it is complete as it is LIVE. */
    const get = async (rid) => {
        const r = await restaurant(rid);
        const live = viewOf(r);
        const shown = { ...live, ...pendingChanges(r) };
        return { store: { ...shown, zoneName: await zoneNameOf(shown.zoneId) }, ...checklistOf(live), review: reviewView(r) };
    };

    /** The zone for a pin: the one chosen if it contains the pin, else the one that does. A pin outside every zone is refused. */
    const pickZone = async (zoneId, lat, lng) => {
        const zones = await Zone.find({ isActive: true }).lean();
        if (zoneId) {
            if (!mongoose.Types.ObjectId.isValid(zoneId)) throw ApiError.badRequest('Choose a valid delivery zone');
            const z = zones.find((x) => String(x._id) === String(zoneId));
            if (!z) throw ApiError.badRequest('That delivery zone is not available');
            if (lat !== undefined && !zoneContains(z, lat, lng)) throw ApiError.badRequest('This location is outside the selected zone. Pick a location inside it, or choose the zone that covers it.');
            return String(z._id);
        }
        const found = detectZoneId(zones, [lng, lat]);
        if (!found) throw ApiError.badRequest('No approved zone covers this location. Add your zone under Zones and wait for the admin to approve it.', { code: 'OUT_OF_SERVICE' });
        return String(found);
    };

    /** A change in the form's terms -> the fields of the store record. */
    const toRecord = (patch, r) => {
        const $set = {};
        const map = { name: 'restaurantName', description: 'description', logo: 'profileImage', images: 'galleryImages', openingTime: 'openingTime', closingTime: 'closingTime', openDays: 'openDays', contactNumber: 'primaryContactNumber', deliveryRadiusKm: 'serviceRadiusKm' };
        for (const [k, field] of Object.entries(map)) if (patch[k] !== undefined) $set[field] = patch[k];
        if (patch.zoneId !== undefined) $set.zoneId = oid(patch.zoneId);
        if (patch.estimatedDeliveryTimeMinutes != null) { $set.estimatedDeliveryTimeMinutes = patch.estimatedDeliveryTimeMinutes; $set.estimatedDeliveryTime = `${patch.estimatedDeliveryTimeMinutes} mins`; }
        if (patch.deliveryRadiusKm !== undefined) { $set.serviceRadiusUpdatedBy = 'restaurant'; $set.serviceRadiusUpdatedAt = now(); }
        const pin = patch.latitude !== undefined && patch.longitude !== undefined;
        const hasPin = pin || r.location?.coordinates?.length === 2;
        if (pin) Object.assign($set, { 'location.type': 'Point', 'location.coordinates': [patch.longitude, patch.latitude], 'location.latitude': patch.latitude, 'location.longitude': patch.longitude });
        for (const k of ADDRESS) if (patch[k] !== undefined) { $set[k] = patch[k]; if (hasPin) $set[`location.${k}`] = patch[k]; }
        if (patch.formattedAddress !== undefined && hasPin) $set['location.formattedAddress'] = patch.formattedAddress;
        // The week's opening hours live on the store record; the single-window fields are their summary.
        if (patch.outletTimings) Object.assign($set, { outletTimings: patch.outletTimings }, summariseTimings(patch.outletTimings));
        return $set;
    };

    /** Write a store change for real. Returns the saved record. */
    const apply = async (rid, patch) => {
        const r = await restaurant(rid);
        const $set = toRecord(patch, r);
        try {
            const saved = await Restaurant.findOneAndUpdate({ _id: oid(rid), deletedAt: null }, { $set }, { new: true }).lean();
            if (!saved) throw ApiError.notFound('Store not found');
            return saved;
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('You already have a store with this name.', { code: 'STORE_EXISTS' });
            throw err;
        }
    };

    const save = async (rid, body, files = [], { review = false } = {}) => {
        const f = parseWith(storeSchema, body);
        const r = await restaurant(rid);
        const live = viewOf(r);
        // An owner's edit of a live store waits for the admin; everything else applies at once.
        const staging = review && r.status === 'approved' && checklistOf(live).complete;
        const pending = staging ? pendingChanges(r) : {};
        const base = { ...live, ...pending };
        const set = {};

        for (const k of ['name', 'description', 'openingTime', 'closingTime', 'openDays', ...ADDRESS, 'formattedAddress', 'estimatedDeliveryTimeMinutes', 'contactNumber']) if (f[k] !== undefined) set[k] = f[k];
        const openT = set.openingTime ?? base.openingTime;
        const closeT = set.closingTime ?? base.closingTime;
        if (openT && closeT && openT === closeT) throw ApiError.badRequest('Opening time and closing time cannot be the same');
        if (f.deliveryRadiusKm !== undefined) {
            const v = validateServiceRadius(f.deliveryRadiusKm, await QCServiceRadiusSettings.findOne({ key: 'default' }).lean());
            if (!v.ok) throw ApiError.badRequest(v.reason);
            set.deliveryRadiusKm = v.radiusKm;
        }

        // The pin and the zone move together.
        if ((f.latitude === undefined) !== (f.longitude === undefined)) throw ApiError.badRequest('Send both latitude and longitude');
        if (f.latitude !== undefined) {
            set.latitude = f.latitude; set.longitude = f.longitude;
            set.zoneId = await pickZone(f.zoneId || undefined, f.latitude, f.longitude);
        } else if (f.zoneId) {
            set.zoneId = await pickZone(f.zoneId, base.latitude ?? undefined, base.longitude ?? undefined);
        }

        // Pictures: a file sent with the request, or a link this server gave out earlier. Anything else is refused.
        if (body?.logo !== undefined || files.some((x) => x.field === 'logo')) set.logo = await images.one({ files, field: 'logo', ref: body?.logo, folder: 'restaurant-outlet', current: [base.logo].filter(Boolean) });
        if (body?.images !== undefined || files.some((x) => x.field === 'images')) set.images = await images.many({ files, field: 'images', refs: body?.images, folder: 'restaurant-outlet', current: base.images || [], max: 10 });
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');

        if (staging) {
            // Only what truly differs from what is live waits; a field put back to its live value drops out of the waiting change.
            const next = { ...pending, ...set };
            for (const k of Object.keys(next)) if (JSON.stringify(next[k] ?? null) === JSON.stringify(live[k] ?? null)) delete next[k];
            await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, Object.keys(next).length
                ? { $set: { storeReview: { status: 'pending', changes: next, submittedAt: now() } } }
                : { $unset: { storeReview: 1 } });
            if (Object.keys(next).length && r.storeReview?.status !== 'pending') await tellAdmins('store-changes', { name: r.restaurantName, zoneId: r.zoneId, entityId: rid });
            return get(rid);
        }
        const saved = await apply(rid, set);
        // A rejected store the owner has fixed goes back to the admin.
        if (review && r.status === 'rejected') await Restaurant.updateOne({ _id: oid(rid), status: 'rejected', deletedAt: null }, { $set: { status: 'pending', applicationSubmittedAt: now() }, $unset: { rejectedAt: 1, rejectionReason: 1 } });
        return { store: { ...viewOf(saved), zoneName: await zoneNameOf(saved.zoneId) }, ...checklistOf(viewOf(saved)), review: null };
    };

    // ------------------------------------------------------------------ the one store as the app's "outlets" screens read it
    const row = (r) => ({
        id: String(r._id), name: r.restaurantName, outletName: '', storeType: r.storeType || 'grocery', status: r.status, isAcceptingOrders: r.isAcceptingOrders !== false,
        city: r.city || r.location?.city || '', area: r.area || r.location?.area || '', profileImage: r.profileImage || '', image: r.galleryImages?.[0] || r.profileImage || r.coverImage || '',
        estimatedDeliveryTimeMinutes: r.estimatedDeliveryTimeMinutes ?? null,
        reviewStatus: r.storeReview?.status === 'pending' || r.storeReview?.status === 'rejected' ? r.storeReview.status : null,
        reviewRejectionReason: r.storeReview?.status === 'rejected' ? r.storeReview.rejectionReason || '' : '', rejectionReason: r.status === 'rejected' ? r.rejectionReason || '' : '',
        current: true, canSwitch: true,
    });
    /** GET /outlets: the seller's one store (so the app's outlet screens work unchanged). */
    const listOwn = async (rid) => ({ current: String(rid), outlets: [row(await restaurant(rid))] });
    /** GET /outlets/summary: today / 30-day orders and revenue of the store. */
    const summary = async (rid, Order) => {
        const r = await restaurant(rid);
        const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
        const since = new Date(Date.now() - 30 * 86_400_000);
        const rows = await Order.find({ restaurantId: r._id, orderStatus: { $ne: 'pending_payment' }, createdAt: { $gte: since } }).select('orderStatus createdAt pricing.total').lean();
        const r2 = (n) => Math.round((n || 0) * 100) / 100;
        const sum = (list) => r2(list.reduce((a, o) => a + (Number(o.pricing?.total) || 0), 0));
        const today = rows.filter((o) => o.createdAt >= startOfToday);
        const delivered = rows.filter((o) => o.orderStatus === 'delivered');
        const waiting = rows.filter((o) => ['created', 'confirmed', 'preparing'].includes(o.orderStatus)).length;
        const store = { ...row(r), ordersToday: today.length, revenueToday: sum(today.filter((o) => o.orderStatus === 'delivered')), orders30: rows.length, revenue30: sum(delivered), waiting };
        return { current: String(rid), outlets: [store], totals: { outlets: 1, open: store.status === 'approved' && store.isAcceptingOrders ? 1 : 0, ordersToday: store.ordersToday, revenueToday: store.revenueToday, orders30: store.orders30, revenue30: store.revenue30, waiting } };
    };
    /** The admin approves a waiting change: it goes on file for real. */
    const applyChanges = (rid, changes) => apply(rid, changes);

    /** For the admin: the store as it is live, as it would be with the waiting change, and which fields the change touches. */
    const preview = async (rid) => {
        const r = await restaurant(rid);
        const live = viewOf(r);
        const changes = pendingChanges(r);
        const after = { ...live, ...changes };
        const [bz, az] = await Promise.all([zoneNameOf(live.zoneId), zoneNameOf(after.zoneId)]);
        const was = r.outletTimings || null;
        return { before: { ...live, zoneName: bz, outletTimings: was }, after: { ...after, zoneName: az, outletTimings: changes.outletTimings || was }, keys: Object.keys(changes) };
    };

    /**
     * PUT /outlet-timings. The week's hours of a LIVE store wait for the admin like the rest of the store (kept in `storeReview.changes.outletTimings`; the
     * live hours keep applying until then). A store that is not live yet, or an admin's own save, applies at once.
     */
    const saveTimings = async (rid, body, { review = false } = {}) => {
        const timings = normalizeTimings(body);
        const r = await restaurant(rid);
        if (review && r.status === 'approved' && checklistOf(viewOf(r)).complete) {
            const pending = pendingChanges(r);
            await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, { $set: { storeReview: { status: 'pending', changes: { ...pending, outletTimings: timings }, submittedAt: now() } } });
            if (r.storeReview?.status !== 'pending') await tellAdmins('store-changes', { name: r.restaurantName, zoneId: r.zoneId, entityId: rid });
            return { outletTimings: timings, isAcceptingOrders: r.isAcceptingOrders !== false, review: { status: 'pending', fields: Object.keys({ ...pending, outletTimings: 1 }) } };
        }
        await Restaurant.updateOne({ _id: oid(rid), deletedAt: null }, { $set: { outletTimings: timings, ...summariseTimings(timings) } });
        return { outletTimings: timings, review: null };
    };

    /** The hours the owner should see: the ones waiting for approval when there are some, with where that review stands. */
    const pendingTimings = async (rid) => {
        const r = await restaurant(rid);
        return { timings: pendingChanges(r).outletTimings || null, review: reviewView(r) };
    };

    return { get, save, applyChanges, preview, listOwn, summary, saveTimings, pendingTimings };
};
