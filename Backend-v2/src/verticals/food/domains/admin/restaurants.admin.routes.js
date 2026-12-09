import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope, zoneAllowed } from '../../../../core/identity/adminGuard.js';
import { hashPassword, passwordProblem } from '../../../../core/identity/password.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodBrand } from '../restaurants/brand.model.js';
import { FoodZone, FoodServiceRadiusSettings } from './pricingConfig.models.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { FoodRestaurantCommission } from './restaurantCommission.model.js';
import { saveBogoOffer, getBogoOffer } from '../offers/bogo.service.js';
import { saveFreebieOffer, getFreebieOffer } from '../offers/freebie.service.js';
import { zoneContains, detectZoneId } from '../../../../core/zones/geo.js';
import { validateServiceRadius, validateServiceRadiusSettings, normalizeServiceRadiusSettings } from '../restaurants/serviceRadius.js';
import { privateLink, keyFromReference } from '../../../../core/files/storage.js';
import { DOC_FIELDS, DOC_LABELS, DOC_IMAGES } from '../restaurants/documents.js';
import { DOC_GROUPS, isGroup, rejectedGroups, reasonSummary, checksView, approveAll } from '../../../../core/partners/documentChecks.js';
import { rejectedExtras, extrasReasonSummary, judgeExtra, approveExtras, extraDocumentsView } from '../../../../core/partners/partnerDocuments.js';
import { createPartnerOutletDetails } from '../partner/partnerOutlet.service.js';
import { tellOwner } from './lib/ownerNotice.js';
import { tellAccount } from '../../../../core/notifications/accountNotice.js';
import { rewardRestaurantReferral } from '../partner/restaurantReferral.js';
import { ok, parse, oid, isId, qs, qBool, pageOf, metaOf, searchRe, pick, csvCell } from './lib/kit.js';

const SECRET_FIELDS = '-portalPassword -fcmTokens -fcmTokenMobile';
const mask = (v) => (v ? `${'•'.repeat(Math.max(0, String(v).length - 4))}${String(v).slice(-4)}` : v);
const text = (max = 200) => z.string().trim().max(max);
const num = z.number().finite();

const editable = {
    restaurantName: text().min(2), ownerName: text().min(2), ownerEmail: text(254).email().or(z.literal('')),
    ownerPhone: text(20).regex(/^[0-9+\-\s()]{6,20}$/, 'Invalid phone number'), primaryContactNumber: text(20),
    pureVegRestaurant: z.boolean(), addressLine1: text(), addressLine2: text(), area: text(), city: text(), state: text(), pincode: text(12), landmark: text(),
    cuisines: z.array(text(60)).max(30), openingTime: text(10), closingTime: text(10), openDays: z.array(text(12)).max(7),
    estimatedDeliveryTime: text(30), estimatedDeliveryTimeMinutes: z.number().int().min(1).max(1000), panNumber: text(20), nameOnPan: text(), gstRegistered: z.boolean(), gstNumber: text(20), gstLegalName: text(), gstAddress: text(),
    fssaiNumber: text(30), fssaiExpiry: z.coerce.date(), description: text(500), bankName: text(120), accountNumber: text(30), ifscCode: text(15), accountHolderName: text(), accountType: text(20), upiId: text(80),
    profileImage: text(500), coverImage: text(500), coverImages: z.array(text(500)).max(20), menuImages: z.array(text(500)).max(30), galleryImages: z.array(text(500)).max(30),
    panImage: text(500), gstImage: text(500), fssaiImage: text(500), businessModel: text(60), priceIncludesGst: z.boolean(), offer: text(200), featuredDish: text(100),
    isAcceptingOrders: z.boolean(),
    // The brand this outlet belongs to (null takes it out of its brand) and its name within the brand.
    brandId: z.string().refine(isId, 'Invalid brand id').nullable(), outletName: text(100),
};
const EDITABLE_KEYS = Object.keys(editable);
const patchSchema = z.object(Object.fromEntries(EDITABLE_KEYS.map((k) => [k, editable[k].optional()]))).extend({
    zoneId: z.string().refine(isId, 'Invalid zone id').nullable().optional(),
    diningSettings: z.object({ isEnabled: z.boolean().optional(), maxGuests: z.number().int().min(1).max(100).optional(), diningType: text(40).optional() }).optional(),
});
const createSchema = patchSchema.extend({
    restaurantName: editable.restaurantName, ownerName: editable.ownerName, ownerPhone: editable.ownerPhone,
    password: z.string().max(200).optional(),
    location: z.object({ latitude: num.min(-90).max(90), longitude: num.min(-180).max(180) }).passthrough().optional(),
});
const locationSchema = z.object({
    zoneId: z.string().refine(isId, 'Invalid zone id').nullable().optional(),
    latitude: z.coerce.number().finite().min(-90).max(90).optional(), longitude: z.coerce.number().finite().min(-180).max(180).optional(),
    lat: z.coerce.number().finite().min(-90).max(90).optional(), lng: z.coerce.number().finite().min(-180).max(180).optional(),
    formattedAddress: text(500).optional(), address: text(500).optional(), addressLine1: text().optional(), addressLine2: text().optional(),
    area: text().optional(), city: text().optional(), state: text().optional(), pincode: text(12).optional(), landmark: text().optional(),
});

/**
 * The panel and the apps send the same record in slightly different shapes, and a form leaves blanks: an uploaded image
 * arrives as `{ url, publicId }`, an empty one as `null`, an unset date or zone as "", a map position as text, and the
 * old panel still says `name`. This turns all of that into what the schema asks for, and touches nothing else: wrong
 * types on real fields (a string where a boolean belongs) are still refused.
 */
const IMAGE_KEYS = ['profileImage', 'coverImage', 'panImage', 'gstImage', 'fssaiImage'];
const IMAGE_LIST_KEYS = ['coverImages', 'menuImages', 'galleryImages'];
const ADDRESS_KEYS = ['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark'];
const urlOf = (v) => (typeof v === 'string' ? v.trim() : v && typeof v === 'object' ? String(v.url || v.secure_url || '').trim() : '');
const finiteOrUndefined = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v));
const tidyBody = (input) => {
    const b = { ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}) };
    // names the old panel used
    if (b.name !== undefined && b.restaurantName === undefined) b.restaurantName = b.name;
    if (b.brandId === '') b.brandId = null; // the form's "no brand" choice
    if (b.outletName === null) b.outletName = '';
    if (b.estimatedDeliveryTimeMinutes !== undefined) {
        const n = finiteOrUndefined(b.estimatedDeliveryTimeMinutes);
        if (n === undefined) delete b.estimatedDeliveryTimeMinutes; else { b.estimatedDeliveryTimeMinutes = Math.round(n); if (b.estimatedDeliveryTime === undefined) b.estimatedDeliveryTime = `${Math.round(n)} mins`; }
    }
    // `isActive` and `email` are not fields of a restaurant: on/off is `isAcceptingOrders`, set only on purpose
    delete b.name; delete b.isActive; delete b.email;
    for (const k of IMAGE_KEYS) if (k in b) {
        const u = urlOf(b[k]);
        // A document link the server signed for this admin goes back to the private key it came from.
        const key = DOC_IMAGES.has(k) && u ? keyFromReference(u) : null;
        if (key && key.startsWith('private/')) b[k] = key; else if (u) b[k] = u; else delete b[k];
    }
    for (const k of IMAGE_LIST_KEYS) if (k in b) b[k] = Array.isArray(b[k]) ? b[k].map(urlOf).filter(Boolean) : [];
    if (b.fssaiExpiry === '' || b.fssaiExpiry === null) delete b.fssaiExpiry;
    if (b.zoneId === '') delete b.zoneId;
    for (const k of EDITABLE_KEYS) {
        if (b[k] === null && k !== 'brandId') delete b[k]; // a blank is "not given", never a value (brandId null = take it out of its brand)
        else if (typeof b[k] === 'number' && editable[k] instanceof z.ZodString) b[k] = String(b[k]); // a pincode typed as digits
    }
    if (b.location && typeof b.location === 'object') {
        const L = { ...b.location };
        const lat = finiteOrUndefined(L.latitude ?? L.lat); const lng = finiteOrUndefined(L.longitude ?? L.lng);
        if (lat === undefined && lng === undefined) delete b.location;
        else b.location = { ...L, ...(lat !== undefined ? { latitude: lat } : {}), ...(lng !== undefined ? { longitude: lng } : {}) };
    }
    return b;
};

/** Who brought each applicant (their referral code), so the admin sees it before approving: approval pays the referrer. */
const withReferrers = async (rows) => {
    const ids = [...new Set(rows.map((x) => String(x.referredBy || '')).filter(Boolean))];
    if (!ids.length) return rows;
    const refs = await FoodRestaurant.find({ _id: { $in: ids } }).select('restaurantName ownerName referralCode').lean();
    const by = new Map(refs.map((x) => [String(x._id), { id: String(x._id), name: x.restaurantName || '', ownerName: x.ownerName || '', code: x.referralCode || '' }]));
    return rows.map((x) => (x.referredBy && by.has(String(x.referredBy)) ? { ...x, referrer: by.get(String(x.referredBy)) } : x));
};

const present = (r, { full = false } = {}) => {
    const o = { ...r, id: String(r._id), name: r.restaurantName };
    if (o.accountNumber && !full) o.accountNumber = mask(o.accountNumber);
    delete o.portalPassword; delete o.fcmTokens; delete o.fcmTokenMobile;
    // An owner's identity papers are stored privately: the admin gets a short-lived link, never the storage key.
    for (const k of DOC_IMAGES) if (typeof o[k] === 'string' && o[k]) o[k] = privateLink(o[k]);
    if (Array.isArray(o.extraDocuments)) o.extraDocuments = extraDocumentsView(o.extraDocuments, privateLink); // the documents the admin added to the sign-up list
    if (o.zoneId && typeof o.zoneId === 'object' && (o.zoneId.name || o.zoneId.zoneName)) o.zone = o.zoneId.name || o.zoneId.zoneName; // the panel filters by the zone's name
    return o;
};

// ------------------------------------------------------------------------------------------------ bulk import / export
/** The columns of the import sheet, in order. The export writes these first, so an export is also a template. */
const IMPORT_COLUMNS = [
    'restaurantName', 'ownerName', 'ownerPhone', 'ownerEmail', 'primaryContactNumber', 'addressLine1', 'area', 'city', 'state', 'pincode',
    'latitude', 'longitude', 'zone', 'cuisines', 'pureVegRestaurant', 'openingTime', 'closingTime', 'estimatedDeliveryTimeMinutes',
    'panNumber', 'nameOnPan', 'gstRegistered', 'gstNumber', 'fssaiNumber', 'fssaiExpiry', 'password',
];
const IMPORT_EXAMPLE = {
    restaurantName: 'Spice Garden', ownerName: 'Ravi Sharma', ownerPhone: '9876543210', ownerEmail: 'ravi@example.com', primaryContactNumber: '9876543210',
    addressLine1: '12 MG Road', area: 'Vijay Nagar', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010', latitude: '22.7533', longitude: '75.8937',
    zone: 'Indore', cuisines: 'North Indian; Chinese', pureVegRestaurant: 'yes', openingTime: '10:00', closingTime: '23:00', estimatedDeliveryTimeMinutes: '35',
    panNumber: 'ABCDE1234F', nameOnPan: 'Ravi Sharma', gstRegistered: 'no', gstNumber: '', fssaiNumber: '12345678901234', fssaiExpiry: '2030-12-31', password: '',
};
const IMPORT_TEXT = ['restaurantName', 'ownerName', 'ownerPhone', 'ownerEmail', 'primaryContactNumber', 'addressLine1', 'area', 'city', 'state', 'pincode',
    'openingTime', 'closingTime', 'panNumber', 'nameOnPan', 'gstNumber', 'fssaiNumber', 'fssaiExpiry'];
const IMPORT_MAX_ROWS = 500;
const importBody = z.object({
    rows: z.array(z.record(z.any())).min(1, 'The file has no rows').max(IMPORT_MAX_ROWS, `At most ${IMPORT_MAX_ROWS} restaurants per file`),
    dryRun: z.boolean().optional().default(false),
});
const cellOf = (row, key) => { const v = row?.[key]; return v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim(); };
const yesNo = (row, key) => {
    const v = cellOf(row, key).toLowerCase();
    if (!v) return undefined;
    if (['1', 'y', 'yes', 'true'].includes(v)) return true;
    if (['0', 'n', 'no', 'false'].includes(v)) return false;
    throw ApiError.badRequest(`${key}: write yes or no`);
};
/** One sheet row in the shape the Add form posts. A blank cell is "not given". */
const rowToBody = (row, zoneByName) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw ApiError.badRequest('This row is not valid');
    const b = {};
    for (const k of IMPORT_TEXT) { const v = cellOf(row, k); if (v) b[k] = v; }
    const veg = yesNo(row, 'pureVegRestaurant'); if (veg !== undefined) b.pureVegRestaurant = veg;
    const gst = yesNo(row, 'gstRegistered'); if (gst !== undefined) b.gstRegistered = gst;
    const cuisines = cellOf(row, 'cuisines'); if (cuisines) b.cuisines = cuisines.split(/[;,|]/).map((c) => c.trim()).filter(Boolean);
    const mins = cellOf(row, 'estimatedDeliveryTimeMinutes');
    if (mins) { const n = Number(mins); if (!Number.isFinite(n) || n < 1 || n > 1000) throw ApiError.badRequest('estimatedDeliveryTimeMinutes: enter minutes between 1 and 1000'); b.estimatedDeliveryTimeMinutes = n; }
    const lat = cellOf(row, 'latitude'); const lng = cellOf(row, 'longitude');
    if (!lat || !lng) throw ApiError.badRequest('latitude and longitude are required: without a position the restaurant cannot be served');
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) throw ApiError.badRequest('latitude and longitude must be numbers');
    b.location = { latitude: Number(lat), longitude: Number(lng) };
    const zone = cellOf(row, 'zone');
    if (zone) {
        const id = zoneByName.get(zone.toLowerCase());
        if (!id) throw ApiError.badRequest(`zone: "${zone.slice(0, 60)}" is not an active zone`);
        b.zoneId = id;
    }
    const password = cellOf(row, 'password'); if (password) b.password = password;
    return b;
};
/** The pair the database keeps unique: the name (lower-cased, spaces collapsed) and the last ten digits of the phone. */
const nameAndPhone = (name, phone) => ({
    restaurantNameNormalized: String(name || '').trim().toLowerCase().replace(/\s+/g, ' '),
    ownerPhoneLast10: String(phone || '').replace(/\D/g, '').slice(-10),
});
const EXPORT_MAX = 5000;
const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const exportCells = (x, zoneName) => [
    x.restaurantName, x.ownerName, x.ownerPhone, x.ownerEmail, x.primaryContactNumber, x.addressLine1, x.area, x.city, x.state, x.pincode,
    x.location?.latitude ?? x.location?.coordinates?.[1], x.location?.longitude ?? x.location?.coordinates?.[0], zoneName, (x.cuisines || []).join('; '),
    x.pureVegRestaurant ? 'yes' : 'no', x.openingTime, x.closingTime, x.estimatedDeliveryTimeMinutes,
    x.panNumber, x.nameOnPan, x.gstRegistered ? 'yes' : 'no', x.gstNumber, x.fssaiNumber, isoDay(x.fssaiExpiry), '',
];

/**
 * Restaurants, from the admin's side: list/search, create, edit, approve/reject, on/off, location, portal password,
 * commission, service radius, free delivery, BOGO and freebie offers. A sub-admin limited to some zones sees and
 * touches only restaurants in those zones. Approve/reject are single conditional updates: a double click or two
 * admins acting together change the status once, and the second gets the current state back without a second audit row.
 */
export const createRestaurantsAdminRouter = () => {
    const r = express.Router();
    const outletDetails = createPartnerOutletDetails();

    // A removed restaurant (`deletedAt`) is out of every list and lookup; a zone-limited admin also stays inside their zones.
    const scopedFilter = (req, filter = {}) => {
        const scope = zoneScope(req);
        const live = { ...filter, deletedAt: null };
        return scope ? { ...live, zoneId: { $in: scope } } : live;
    };
    // A restaurant can only be served from inside its zone, so a zone and a position are always checked together.
    const zoneFor = async (req, zoneId) => {
        if (!zoneAllowed(req, zoneId)) throw ApiError.badRequest('Zone not found or outside your access');
        const zone = await FoodZone.findById(zoneId).lean();
        if (!zone) throw ApiError.badRequest('Zone not found or outside your access');
        return zone;
    };
    const requireInside = (zone, lat, lng) => {
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (!zoneContains(zone, lat, lng)) throw ApiError.badRequest(`This location is outside the ${zone.name || zone.zoneName || 'selected'} zone. Pick a location inside it, or choose the zone that covers it.`);
    };
    const load = async (req, select = SECRET_FIELDS) => {
        const doc = await FoodRestaurant.findOne(scopedFilter(req, { _id: oid(req.params.id, 'restaurant id') })).select(select).lean();
        if (!doc) throw ApiError.notFound('Restaurant not found');
        return doc;
    };
    const setStatus = async (req, res, status, extra = {}) => {
        const id = oid(req.params.id, 'restaurant id');
        const before = await load(req, 'status restaurantName zoneId documentChecks extraDocuments');
        if (before.status === status) return ok(res, { restaurant: { _id: id, id, status }, changed: false }, `Restaurant already ${status}`);
        if (status === 'approved') {
            // One turned-down document is enough to stop it: it goes live only when every document is accepted.
            const bad = [...rejectedGroups(before.documentChecks).map((g) => DOC_GROUPS[g].label), ...rejectedExtras(before.extraDocuments).map((d) => d.label)];
            if (bad.length) throw ApiError.conflict(`${bad.join(' and ')} ${bad.length > 1 ? 'are' : 'is'} marked not approved. Approve it only after the partner sends it again and you accept it.`, { code: 'DOCUMENT_REJECTED' });
        }
        const stamp = status === 'approved' ? { approvedAt: new Date(), rejectedAt: null, rejectionReason: '', documentChecks: approveAll(before.documentChecks, { by: req.admin.id }), ...(before.extraDocuments?.length ? { extraDocuments: approveExtras(before.extraDocuments, { by: req.admin.id }) } : {}) } : { rejectedAt: new Date(), rejectionReason: extra.reason };
        const updated = await FoodRestaurant.findOneAndUpdate(scopedFilter(req, { _id: id, status: { $ne: status } }), { $set: { status, ...stamp } }, { new: true }).select(SECRET_FIELDS).lean();
        if (!updated) return ok(res, { restaurant: { _id: id, id, status }, changed: false }, `Restaurant already ${status}`);
        await recordAudit(req, `restaurant.${status === 'approved' ? 'approve' : 'reject'}`, { entity: 'restaurant', entityId: id, before: { status: before.status }, after: { status, reason: extra.reason } });
        await tellOwner(id, 'outlet', { approved: status === 'approved', name: updated.restaurantName, ownerName: updated.ownerName, reason: extra.reason, entityId: id });
        if (status === 'approved') await rewardRestaurantReferral(id); // the friend who brought this restaurant is paid now (never throws)
        return ok(res, { restaurant: present(updated), changed: true }, `Restaurant ${status}`);
    };

    // ---------------------------------------------------------------------------------------------------- lists
    r.get('/restaurants', need('restaurants'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 1000 });
        const filter = {};
        const status = qs(req.query, 'status', 20);
        if (['pending', 'approved', 'rejected'].includes(status)) filter.status = status;
        const zone = qs(req.query, 'zoneId', 24);
        if (isId(zone)) filter.zoneId = new mongoose.Types.ObjectId(zone);
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ restaurantName: search }, { ownerName: search }, { ownerPhone: search }, { city: search }, { area: search }];
        const accepting = qBool(req.query, 'isAcceptingOrders');
        if (accepting !== undefined) filter.isAcceptingOrders = accepting;
        const brand = qs(req.query, 'brandId', 24);
        if (isId(brand)) filter.brandId = new mongoose.Types.ObjectId(brand);
        else if (brand === 'none') filter.brandId = null; // standalone restaurants only
        const scoped = scopedFilter(req, filter);
        // The whole picture, whatever the filter: how many are approved, waiting, rejected, and approved but switched off.
        const [rows, total, approved, pending, rejected, offline] = await Promise.all([
            FoodRestaurant.find(scoped).select(SECRET_FIELDS).populate('zoneId', 'name zoneName').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            FoodRestaurant.countDocuments(scoped),
            FoodRestaurant.countDocuments(scopedFilter(req, { status: 'approved' })),
            FoodRestaurant.countDocuments(scopedFilter(req, { status: 'pending' })),
            FoodRestaurant.countDocuments(scopedFilter(req, { status: 'rejected' })),
            FoodRestaurant.countDocuments(scopedFilter(req, { status: 'approved', isAcceptingOrders: false })),
        ]);
        const brandIds = [...new Set(rows.map((x) => String(x.brandId || '')).filter(Boolean))];
        const brandNames = new Map((brandIds.length ? await FoodBrand.find({ _id: { $in: brandIds } }).select('name').lean() : []).map((b) => [String(b._id), b.name]));
        ok(res, { restaurants: (await withReferrers(rows)).map((x) => ({ ...present(x), brandName: x.brandId ? (brandNames.get(String(x.brandId)) || '') : '' })), total, page, limit, meta: metaOf(total, page, limit), counts: { approved, pending, rejected, offline, all: approved + pending + rejected } });
    }));

    r.get('/restaurants/pending', need('restaurants'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 1000 });
        const filter = scopedFilter(req, { status: 'pending' });
        const [rows, total] = await Promise.all([
            FoodRestaurant.find(filter).select(SECRET_FIELDS).populate('zoneId', 'name zoneName').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            FoodRestaurant.countDocuments(filter),
        ]);
        ok(res, { restaurants: (await withReferrers(rows)).map((x) => present(x)), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    // ---------------------------------------------------------------------------------------------- export / template
    // These fixed paths come before /restaurants/:id, which would otherwise read them as an id.
    r.get('/restaurants/export', need('restaurants'), asyncHandler(async (req, res) => {
        const filter = {};
        const status = qs(req.query, 'status', 20);
        if (['pending', 'approved', 'rejected'].includes(status)) filter.status = status;
        const zone = qs(req.query, 'zoneId', 24);
        if (isId(zone)) filter.zoneId = new mongoose.Types.ObjectId(zone);
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ restaurantName: search }, { ownerName: search }, { ownerPhone: search }, { city: search }, { area: search }];
        const rows = await FoodRestaurant.find(scopedFilter(req, filter)).select(SECRET_FIELDS).populate('zoneId', 'name zoneName').sort({ createdAt: -1 }).limit(EXPORT_MAX).lean();
        const lines = [[...IMPORT_COLUMNS, 'status', 'isAcceptingOrders', 'id'].join(',')];
        for (const x of rows) {
            const zoneName = x.zoneId && typeof x.zoneId === 'object' ? (x.zoneId.name || x.zoneId.zoneName || '') : '';
            lines.push([...exportCells(x, zoneName), x.status, x.isAcceptingOrders === false ? 'no' : 'yes', String(x._id)].map(csvCell).join(','));
        }
        await recordAudit(req, 'restaurant.export', { entity: 'restaurant', meta: { rows: rows.length, status } });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="restaurants.csv"');
        res.setHeader('X-Export-Truncated', rows.length >= EXPORT_MAX ? 'true' : 'false');
        res.status(200).send(`﻿${lines.join('\n')}`); // the byte-order mark keeps Excel from mangling non-English names
    }));

    r.get('/restaurants/import-template', need('restaurants'), asyncHandler(async (_req, res) => {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="restaurants-import-template.csv"');
        res.status(200).send(`﻿${IMPORT_COLUMNS.join(',')}\n${IMPORT_COLUMNS.map((c) => csvCell(IMPORT_EXAMPLE[c])).join(',')}`);
    }));

    // ---------------------------------------------------------------------------------------------- document reviews
    const reviewValue = (field, v) => {
        if (DOC_IMAGES.has(field)) return v ? privateLink(v) : '';
        if (field === 'fssaiExpiry') return v ? isoDay(v) : '';
        return v ?? '';
    };
    r.get('/restaurants/document-reviews', need('restaurants'), asyncHandler(async (req, res) => {
        const asked = qs(req.query, 'status', 12);
        const wanted = ['pending', 'approved', 'rejected'].includes(asked) ? asked : 'pending';
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 500 });
        const filter = scopedFilter(req, { 'documentReview.status': wanted });
        const [rows, total] = await Promise.all([
            FoodRestaurant.find(filter).select(`restaurantName ownerName ownerPhone status documentReview ${DOC_FIELDS.join(' ')}`).sort({ 'documentReview.submittedAt': -1, 'documentReview.reviewedAt': -1 }).skip(skip).limit(limit).lean(),
            FoodRestaurant.countDocuments(filter),
        ]);
        const reviews = rows.map((x) => {
            const rv = x.documentReview || {};
            const fields = Object.keys(rv.changes || {}).filter((f) => DOC_FIELDS.includes(f));
            // What was on file: the snapshot taken at approval, else (still waiting, or rejected) what is on file now.
            const before = rv.previous || x;
            return {
                id: String(x._id), name: x.restaurantName || '', ownerName: x.ownerName || '', ownerPhone: x.ownerPhone || '', storeType: null, outletStatus: x.status || '',
                review: {
                    status: rv.status, requestedAt: rv.submittedAt || null, reviewedAt: rv.reviewedAt || null, rejectionReason: rv.rejectionReason || '',
                    changes: Object.fromEntries(fields.map((f) => [f, reviewValue(f, rv.changes[f])])),
                    previous: Object.fromEntries(fields.map((f) => [f, reviewValue(f, before[f])])),
                },
                labels: DOC_LABELS,
            };
        });
        ok(res, { reviews, total, page, limit, meta: metaOf(total, page, limit) });
    }));

    // ---------------------------------------------------------------------------------------------- outlet reviews
    // An owner's change to a live outlet (address, pin, hours, photos...) waits here. The outlet keeps trading on what is on file;
    // approving puts the change on file, rejecting throws it away with a reason the owner sees.
    const OUTLET_LABELS = {
        name: 'Outlet name', description: 'Description', logo: 'Logo', images: 'Outlet photos', menuImages: 'Menu photos', openingTime: 'Opening time', closingTime: 'Closing time',
        openDays: 'Open days', addressLine1: 'Address', addressLine2: 'Address line 2', area: 'Area', landmark: 'Landmark', city: 'City', state: 'State', pincode: 'Pincode',
        formattedAddress: 'Map address', location: 'Map pin', zoneId: 'Delivery zone', isVeg: 'Food type', cuisines: 'Cuisines', estimatedDeliveryTimeMinutes: 'Delivery time (min)',
        outletTimings: 'Opening hours', preparationTimeMinutes: 'Prep time (min)', deliveryRadiusKm: 'Delivery radius (km)', contactNumber: 'Outlet phone', email: 'Email', fulfilment: 'Order types',
    };
    const OUTLET_IMAGES = new Set(['logo', 'images', 'menuImages']);
    const outletFields = (preview) => preview.keys.filter((k) => OUTLET_LABELS[k]).map((k) => {
        const at = (o) => {
            if (k === 'location') return o.latitude == null ? '' : `${Number(o.latitude).toFixed(5)}, ${Number(o.longitude).toFixed(5)}`;
            if (k === 'zoneId') return o.zoneName || '';
            if (k === 'isVeg') return o.isVeg === true ? 'Veg only' : o.isVeg === false ? 'Veg and non-veg' : '';
            if (k === 'fulfilment') return [o.fulfilment?.delivery && 'Delivery', o.fulfilment?.pickup && 'Pickup'].filter(Boolean).join(', ');
            if (k === 'outletTimings') return o.outletTimings ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => `${d.slice(0, 3)} ${o.outletTimings[d]?.isOpen ? `${o.outletTimings[d].openingTime}-${o.outletTimings[d].closingTime}` : 'closed'}`).join(', ') : '';
            const v = o[k];
            if (OUTLET_IMAGES.has(k)) return (Array.isArray(v) ? v : v ? [v] : []).map((x) => (typeof x === 'string' ? x : x?.url || '')).filter(Boolean);
            return Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v);
        };
        return { key: k, label: OUTLET_LABELS[k], kind: OUTLET_IMAGES.has(k) ? 'images' : 'text', before: at(preview.before), after: at(preview.after) };
    });
    r.get('/restaurants/outlet-reviews', need('restaurants'), asyncHandler(async (req, res) => {
        const asked = qs(req.query, 'status', 12);
        const wanted = ['pending', 'approved', 'rejected'].includes(asked) ? asked : 'pending';
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 500 });
        const filter = scopedFilter(req, { 'outletReview.status': wanted, deletedAt: null });
        const [rows, total] = await Promise.all([
            FoodRestaurant.find(filter).select('restaurantName ownerName ownerPhone status outletReview').sort({ 'outletReview.submittedAt': -1, 'outletReview.reviewedAt': -1 }).skip(skip).limit(limit).lean(),
            FoodRestaurant.countDocuments(filter),
        ]);
        const reviews = await Promise.all(rows.map(async (x) => {
            const rv = x.outletReview || {};
            // Pending: what would change from what is live. Done: the fields that were in the request, as recorded.
            const fields = rv.status === 'pending' ? outletFields(await outletDetails.preview(x._id)) : Object.keys(rv.changes || {}).filter((k) => OUTLET_LABELS[k]).map((k) => ({ key: k, label: OUTLET_LABELS[k], kind: OUTLET_IMAGES.has(k) ? 'images' : 'text', before: '', after: '' }));
            return {
                id: String(x._id), name: x.restaurantName || '', ownerName: x.ownerName || '', ownerPhone: x.ownerPhone || '', outletStatus: x.status || '',
                review: { status: rv.status, requestedAt: rv.submittedAt || null, reviewedAt: rv.reviewedAt || null, rejectionReason: rv.rejectionReason || '', fields },
            };
        }));
        ok(res, { reviews, total, page, limit, meta: metaOf(total, page, limit) });
    }));

    r.get('/restaurants/:id', need('restaurants'), asyncHandler(async (req, res) => {
        const doc = await load(req);
        const [items, orders] = await Promise.all([FoodItem.countDocuments({ restaurantId: doc._id }), FoodOrder.countDocuments({ restaurantId: doc._id })]);
        ok(res, { restaurant: { ...present(doc, { full: true }), menuItemCount: items, orderCount: orders } });
    }));

    r.get('/restaurants/:id/insights', need('restaurants'), asyncHandler(async (req, res) => {
        const doc = await load(req, '_id restaurantName');
        const rows = await FoodOrder.aggregate([
            { $match: { restaurantId: doc._id } },
            { $group: { _id: '$orderStatus', count: { $sum: 1 }, revenue: { $sum: '$pricing.total' } } },
        ]);
        const byStatus = Object.fromEntries(rows.map((x) => [x._id, x.count]));
        const delivered = rows.find((x) => x._id === 'delivered');
        ok(res, { restaurantId: doc._id, orders: { total: rows.reduce((a, x) => a + x.count, 0), byStatus }, revenue: Math.round((delivered?.revenue || 0) * 100) / 100 });
    }));

    // ---------------------------------------------------------------------------------------------------- create / edit
    // Validates one new restaurant and turns it into the document to store. Shared by the Add form and the bulk import.
    /**
     * Brand rules for a create or an edit: the brand must exist (and be active when an outlet joins it), an outlet named inside a brand is
     * called "<brand> - <outlet>" for customers unless the admin typed a name, and taking an outlet out of its brand clears its outlet name.
     */
    const applyBrand = async (t, before = {}) => {
        if (t.brandId === undefined && t.outletName === undefined) return;
        if (t.brandId === null) { t.outletName = ''; return; }
        const brandId = t.brandId !== undefined ? t.brandId : before.brandId;
        if (!brandId) { delete t.outletName; return; } // an outlet name means nothing without a brand
        const brand = await FoodBrand.findOne({ _id: brandId, deletedAt: null }).lean();
        if (!brand) throw ApiError.badRequest('Brand not found');
        if (t.brandId !== undefined && String(t.brandId) !== String(before.brandId || '') && brand.status !== 'active') throw ApiError.conflict('This brand is inactive. Activate it before adding outlets.', { code: 'BRAND_INACTIVE' });
        const outlet = t.outletName !== undefined ? t.outletName : before.outletName;
        if (outlet && t.restaurantName === undefined) t.restaurantName = `${brand.name} - ${outlet}`;
        // an update does not run the model's normaliser: keep the duplicate-name key in step with the new name
        if (t.restaurantName !== undefined) t.restaurantNameNormalized = String(t.restaurantName).trim().toLowerCase().replace(/\s+/g, ' ');
        if (t.brandId !== undefined) t.brandId = new mongoose.Types.ObjectId(String(t.brandId));
    };
    const prepareCreate = async (req, raw) => {
        const body = parse(createSchema, tidyBody(raw));
        if (body.zoneId && !zoneAllowed(req, body.zoneId)) throw ApiError.forbidden('That zone is outside your access');
        if (body.zoneId && !(await FoodZone.exists({ _id: body.zoneId }))) throw ApiError.badRequest('Zone not found');
        if (body.zoneId && body.location) requireInside(await FoodZone.findById(body.zoneId).lean(), body.location.latitude, body.location.longitude);
        const doc = pick(body, [...EDITABLE_KEYS, 'zoneId', 'diningSettings']);
        if (!doc.accountHolderName && doc.ownerName) doc.accountHolderName = doc.ownerName; // the partner form does not ask for it
        await applyBrand(doc);
        if (!body.zoneId && body.location) {
            // No zone chosen: the one that covers the position, if this admin may use it.
            const found = detectZoneId(await FoodZone.find({ isActive: true }).lean(), [body.location.longitude, body.location.latitude]);
            if (found && zoneAllowed(req, found)) doc.zoneId = found;
        }
        if (body.location) {
            const L = body.location;
            // The point, and the address typed beside it: kept on the location and on the restaurant, as the edit screen does.
            const written = Object.fromEntries([...ADDRESS_KEYS, 'formattedAddress', 'address'].filter((k) => L[k] !== undefined && L[k] !== null && String(L[k]).trim() !== '').map((k) => [k, String(L[k]).trim().slice(0, 500)]));
            doc.location = { type: 'Point', coordinates: [L.longitude, L.latitude], latitude: L.latitude, longitude: L.longitude, ...written };
            for (const k of ADDRESS_KEYS) if (doc[k] === undefined && written[k]) doc[k] = written[k];
        }
        if (body.password) {
            const problem = passwordProblem(body.password);
            if (problem) throw ApiError.badRequest(problem);
            doc.portalPassword = await hashPassword(body.password);
            doc.portalPasswordSetAt = new Date();
        }
        return doc;
    };
    const insertRestaurant = async (req, doc, meta = {}) => {
        // A restaurant an admin creates has already been vetted by that admin.
        let created;
        try { created = await FoodRestaurant.create({ ...doc, status: 'approved', approvedAt: new Date() }); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A restaurant with this name and phone already exists');
            throw err;
        }
        await recordAudit(req, 'restaurant.create', { entity: 'restaurant', entityId: created._id, after: { name: created.restaurantName, phone: created.ownerPhone }, ...(Object.keys(meta).length ? { meta } : {}) });
        return created;
    };
    r.post('/restaurants', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const created = await insertRestaurant(req, await prepareCreate(req, req.body));
        ok(res, { restaurant: present(created.toObject()) }, 'Restaurant created', 201);
    }));

    // ---------------------------------------------------------------------------------------------- bulk import
    r.post('/restaurants/bulk-import', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { rows, dryRun } = parse(importBody, req.body);
        const zones = await FoodZone.find({ isActive: true }).select('name zoneName').lean();
        const zoneByName = new Map(zones.flatMap((z) => [z.name, z.zoneName].filter(Boolean).map((n) => [n.trim().toLowerCase(), String(z._id)])));
        const seen = new Set();
        const results = [];
        for (let i = 0; i < rows.length; i += 1) {
            const line = i + 2; // row 1 of the sheet is the header
            const raw = rows[i];
            try {
                const body = rowToBody(raw, zoneByName);
                const key = JSON.stringify(Object.values(nameAndPhone(body.restaurantName, body.ownerPhone)));
                if (seen.has(key)) throw ApiError.conflict('This restaurant appears twice in the file');
                seen.add(key);
                const doc = await prepareCreate(req, body);
                if (dryRun) {
                    if (await FoodRestaurant.exists(nameAndPhone(doc.restaurantName, doc.ownerPhone))) throw ApiError.conflict('A restaurant with this name and phone already exists');
                    results.push({ row: line, name: doc.restaurantName, ok: true });
                } else {
                    const created = await insertRestaurant(req, doc, { bulkImport: true });
                    results.push({ row: line, name: created.restaurantName, ok: true, id: String(created._id) });
                }
            } catch (err) {
                if (!(err instanceof ApiError)) throw err;
                results.push({ row: line, name: String(raw?.restaurantName || raw?.name || '').slice(0, 100), ok: false, error: err.message });
            }
        }
        const created = results.filter((x) => x.ok).length;
        if (!dryRun) await recordAudit(req, 'restaurant.bulk_import', { entity: 'restaurant', meta: { rows: rows.length, created, failed: rows.length - created } });
        ok(res, { dryRun, total: rows.length, created, failed: rows.length - created, results }, dryRun ? 'Checked' : `Imported ${created} of ${rows.length}`);
    }));

    r.patch('/restaurants/:id/approve', need('restaurants', 'write'), asyncHandler((req, res) => setStatus(req, res, 'approved')));
    r.patch('/restaurants/:id/reject', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { reason } = parse(z.object({ reason: text(500).min(3, 'Give a reason') }), req.body);
        return setStatus(req, res, 'rejected', { reason });
    }));

    // A pending document change goes on file (approve) or is thrown away with a reason the owner sees (reject). The restaurant's
    // own status is never touched: it keeps trading. Each is one conditional update on the exact request that was read, so a
    // double click, two admins, or an owner re-submitting in between cannot put unreviewed values on file.
    const pendingReview = async (req) => {
        const doc = await load(req, `restaurantName documentReview ${DOC_FIELDS.join(' ')}`);
        const rv = doc.documentReview;
        if (rv?.status !== 'pending') throw ApiError.conflict('There is no document change waiting for review.', { code: 'NO_PENDING_REVIEW' });
        return { doc, rv, guard: { _id: doc._id, 'documentReview.status': 'pending', 'documentReview.submittedAt': rv.submittedAt ?? null } };
    };
    const stale = () => ApiError.conflict('The owner changed this request while you were reviewing it. Reload and review it again.', { code: 'CONFLICT' });
    r.post('/restaurants/:id/document-review/approve', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { doc, rv, guard } = await pendingReview(req);
        const fields = Object.keys(rv.changes || {}).filter((f) => DOC_FIELDS.includes(f));
        if (!fields.length) throw ApiError.badRequest('This request has no changes to approve.');
        const now = new Date();
        const set = { 'documentReview.status': 'approved', 'documentReview.reviewedAt': now, 'documentReview.reviewedBy': req.admin.id, 'documentReview.rejectionReason': '', 'documentReview.previous': pick(doc, fields) };
        for (const f of fields) set[f] = f === 'fssaiExpiry' && rv.changes[f] ? new Date(rv.changes[f]) : rv.changes[f];
        const done = await FoodRestaurant.updateOne(guard, { $set: set });
        if (!done.modifiedCount) throw stale();
        await recordAudit(req, 'restaurant.document_approve', { entity: 'restaurant', entityId: doc._id, before: { fields: pick(doc, fields) }, after: { fields: rv.changes } });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        await tellOwner(doc._id, 'documents', { approved: true, name: 'Your document changes', entityId: doc._id });
        ok(res, { restaurant: present(fresh), changed: true }, 'Documents approved');
    }));
    // ---------------------------------------------------------------------------------------------- one document at a time (an application not approved yet)
    // The admin approves or turns down the PAN card, the GST certificate and the FSSAI licence separately. A turned-down one sends the application
    // back to the partner (status `rejected`) with that document's own reason, and the partner then fixes only that document. The application as a
    // whole cannot be approved while any document is turned down.
    r.post('/restaurants/:id/document-checks/:group/:verdict', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { group, verdict } = req.params;
        if (!isGroup(group)) throw ApiError.badRequest('Unknown document');
        if (!['approve', 'reject'].includes(verdict)) throw ApiError.notFound('Not found');
        const reason = verdict === 'reject' ? parse(z.object({ reason: text(300).min(3, 'Say what is wrong, so the partner knows what to fix') }), req.body).reason : '';
        const doc = await load(req, 'restaurantName status zoneId documentChecks extraDocuments');
        if (doc.status === 'approved') throw ApiError.conflict('This restaurant is already approved. Changes to its documents are reviewed under Document Reviews.', { code: 'ALREADY_APPROVED' });
        const now = new Date();
        const checks = { ...(doc.documentChecks || {}), [group]: { status: verdict === 'approve' ? 'approved' : 'rejected', reason, reviewedAt: now, reviewedBy: req.admin.id } };
        const set = { documentChecks: checks };
        if (rejectedGroups(checks).length || rejectedExtras(doc.extraDocuments).length) Object.assign(set, { status: 'rejected', rejectedAt: now, rejectionReason: [reasonSummary(checks), extrasReasonSummary(doc.extraDocuments)].filter(Boolean).join('; ') });
        else if (doc.status === 'rejected') Object.assign(set, { status: 'pending', rejectionReason: '', rejectedAt: null }); // nothing left to fix: back in the admin's queue
        const done = await FoodRestaurant.updateOne({ _id: doc._id, deletedAt: null, status: { $ne: 'approved' } }, { $set: set });
        if (!done.modifiedCount) throw ApiError.conflict('This restaurant changed while you were reviewing it. Reload and try again.', { code: 'CONFLICT' });
        await recordAudit(req, `restaurant.document_check_${verdict}`, { entity: 'restaurant', entityId: doc._id, after: { group, reason } });
        if (verdict === 'reject') await tellOwner(doc._id, 'documents', { approved: false, name: DOC_GROUPS[group].label, reason, entityId: doc._id });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        ok(res, { restaurant: present(fresh), documentChecks: checksView(fresh.documentChecks), changed: true }, verdict === 'approve' ? 'Document approved' : 'Document sent back to the partner');
    }));
    // The documents the admin added to the sign-up list (Settings > Sign-up documents), one at a time, the same way as PAN/GST/FSSAI.
    r.post('/restaurants/:id/extra-documents/:key/:verdict', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { key, verdict } = req.params;
        if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) throw ApiError.badRequest('Unknown document');
        if (!['approve', 'reject'].includes(verdict)) throw ApiError.notFound('Not found');
        const reason = verdict === 'reject' ? parse(z.object({ reason: text(300).min(3, 'Say what is wrong, so the partner knows what to fix') }), req.body).reason : '';
        const doc = await load(req, 'restaurantName status zoneId documentChecks extraDocuments updatedAt');
        if (doc.status === 'approved') throw ApiError.conflict('This restaurant is already approved.', { code: 'ALREADY_APPROVED' });
        const now = new Date();
        const extras = judgeExtra(doc.extraDocuments, key, verdict, reason, { at: now, by: req.admin.id });
        const set = { extraDocuments: extras };
        if (rejectedGroups(doc.documentChecks).length || rejectedExtras(extras).length) Object.assign(set, { status: 'rejected', rejectedAt: now, rejectionReason: [reasonSummary(doc.documentChecks), extrasReasonSummary(extras)].filter(Boolean).join('; ') });
        else if (doc.status === 'rejected') Object.assign(set, { status: 'pending', rejectionReason: '', rejectedAt: null }); // nothing left to fix: back in the admin's queue
        const done = await FoodRestaurant.updateOne({ _id: doc._id, deletedAt: null, status: { $ne: 'approved' }, updatedAt: doc.updatedAt }, { $set: set });
        if (!done.modifiedCount) throw ApiError.conflict('This restaurant changed while you were reviewing it. Reload and try again.', { code: 'CONFLICT' });
        await recordAudit(req, `restaurant.extra_document_${verdict}`, { entity: 'restaurant', entityId: doc._id, after: { key, reason } });
        if (verdict === 'reject') await tellOwner(doc._id, 'documents', { approved: false, name: extras.find((d) => d.key === key).label, reason, entityId: doc._id });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        ok(res, { restaurant: present(fresh), changed: true }, verdict === 'approve' ? 'Document approved' : 'Document sent back to the partner');
    }));

    r.post('/restaurants/:id/document-review/reject', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { reason } = parse(z.object({ reason: text(500).min(3, 'Give a reason, so the owner knows what to fix') }), req.body);
        const { doc, guard } = await pendingReview(req);
        const done = await FoodRestaurant.updateOne(guard, { $set: { 'documentReview.status': 'rejected', 'documentReview.reviewedAt': new Date(), 'documentReview.reviewedBy': req.admin.id, 'documentReview.rejectionReason': reason } });
        if (!done.modifiedCount) throw stale();
        await recordAudit(req, 'restaurant.document_reject', { entity: 'restaurant', entityId: doc._id, after: { reason } });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        await tellOwner(doc._id, 'documents', { approved: false, name: 'Your document changes', reason, entityId: doc._id });
        ok(res, { restaurant: present(fresh), changed: true }, 'Document change rejected');
    }));

    const pendingOutletReview = async (req) => {
        const doc = await load(req, 'restaurantName outletReview');
        const rv = doc.outletReview;
        if (rv?.status !== 'pending') throw ApiError.conflict('There is no outlet change waiting for review.', { code: 'NO_PENDING_REVIEW' });
        return { doc, rv, guard: { _id: doc._id, 'outletReview.status': 'pending', 'outletReview.submittedAt': rv.submittedAt ?? null } };
    };
    r.post('/restaurants/:id/outlet-review/approve', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { doc, rv, guard } = await pendingOutletReview(req);
        if (!Object.keys(rv.changes || {}).length) throw ApiError.badRequest('This request has no changes to approve.');
        const before = await outletDetails.preview(doc._id);
        // Claim it first (one winner when two admins click), then put it on file; if that fails the request goes back to waiting.
        const claimed = await FoodRestaurant.updateOne(guard, { $set: { 'outletReview.status': 'approved', 'outletReview.reviewedAt': new Date(), 'outletReview.reviewedBy': req.admin.id, 'outletReview.rejectionReason': '', 'outletReview.previous': before.before } });
        if (!claimed.modifiedCount) throw stale();
        try {
            await outletDetails.applyChanges(doc._id, { ...rv.changes });
        } catch (err) {
            await FoodRestaurant.updateOne({ _id: doc._id, 'outletReview.status': 'approved' }, { $set: { 'outletReview.status': 'pending' } });
            throw err;
        }
        await recordAudit(req, 'restaurant.outlet_approve', { entity: 'restaurant', entityId: doc._id, after: { fields: Object.keys(rv.changes) } });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        await tellOwner(doc._id, 'outlet-changes', { approved: true, name: doc.restaurantName, entityId: doc._id });
        ok(res, { restaurant: present(fresh), changed: true }, 'Outlet changes approved');
    }));
    r.post('/restaurants/:id/outlet-review/reject', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { reason } = parse(z.object({ reason: text(500).min(3, 'Give a reason, so the owner knows what to fix') }), req.body);
        const { doc, guard } = await pendingOutletReview(req);
        const done = await FoodRestaurant.updateOne(guard, { $set: { 'outletReview.status': 'rejected', 'outletReview.reviewedAt': new Date(), 'outletReview.reviewedBy': req.admin.id, 'outletReview.rejectionReason': reason } });
        if (!done.modifiedCount) throw stale();
        await recordAudit(req, 'restaurant.outlet_reject', { entity: 'restaurant', entityId: doc._id, after: { reason } });
        const fresh = await FoodRestaurant.findById(doc._id).select(SECRET_FIELDS).lean();
        await tellOwner(doc._id, 'outlet-changes', { approved: false, name: doc.restaurantName, reason, entityId: doc._id });
        ok(res, { restaurant: present(fresh), changed: true }, 'Outlet changes rejected');
    }));

    r.patch('/restaurants/:id/status', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { status } = parse(z.object({ status: z.boolean() }), req.body);
        const before = await load(req, 'isAcceptingOrders');
        const updated = await FoodRestaurant.findByIdAndUpdate(before._id, { $set: { isAcceptingOrders: status } }, { new: true }).select(SECRET_FIELDS).lean();
        if (before.isAcceptingOrders !== status) await recordAudit(req, 'restaurant.set_accepting', { entity: 'restaurant', entityId: before._id, before: { isAcceptingOrders: before.isAcceptingOrders }, after: { isAcceptingOrders: status } });
        if (before.isAcceptingOrders !== status) await tellAccount('RESTAURANT', before._id, status
            ? { title: 'Restaurant Partner: orders switched on', message: `Hi ${updated.ownerName || 'there'}, the admin switched ${updated.restaurantName} back on. You can receive orders again.`, link: '/', kind: 'accepting_on', key: `on:${Date.now()}`, data: { partner: 'restaurant' } }
            : { title: 'Restaurant Partner: orders switched off', message: `Hi ${updated.ownerName || 'there'}, the admin switched ${updated.restaurantName} off, so you will not receive new orders. Contact support to know why.`, link: '/', kind: 'accepting_off', key: `off:${Date.now()}`, data: { partner: 'restaurant' } });
        ok(res, { restaurant: present(updated) }, 'Status updated');
    }));

    // The restaurant's outlet (where it cooks and how it serves), the same record the owner edits in the partner app.
    r.get('/restaurants/:id/outlet', need('restaurants'), asyncHandler(async (req, res) => {
        const doc = await load(req, '_id');
        ok(res, await outletDetails.get(doc._id));
    }));
    r.put('/restaurants/:id/outlet', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const doc = await load(req, '_id');
        if (req.body?.zoneId && !zoneAllowed(req, req.body.zoneId)) throw ApiError.badRequest('Zone not found or outside your access');
        const out = await outletDetails.save(doc._id, req.body, []);
        await recordAudit(req, 'restaurant.outlet_save', { entity: 'restaurant', entityId: doc._id, after: { keys: Object.keys(req.body || {}).slice(0, 40), zoneId: out.outlet.zoneId } });
        ok(res, out, 'Outlet saved');
    }));

    r.patch('/restaurants/:id/location', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const b = parse(locationSchema, { ...(req.body || {}), zoneId: req.body?.zoneId === '' ? undefined : req.body?.zoneId });
        const lat = b.latitude ?? b.lat; const lng = b.longitude ?? b.lng;
        const before = await load(req, 'location zoneId');
        const set = {};
        // The zone to hold the position to: the one just chosen, else the restaurant's current one when the position moves.
        const zone = b.zoneId ? await zoneFor(req, b.zoneId) : (lat !== undefined && lng !== undefined && before.zoneId ? await FoodZone.findById(before.zoneId).lean() : null);
        if (zone) requireInside(zone, lat ?? before.location?.latitude, lng ?? before.location?.longitude);
        if (b.zoneId) set.zoneId = b.zoneId;
        if (lat !== undefined && lng !== undefined) Object.assign(set, { 'location.type': 'Point', 'location.coordinates': [lng, lat], 'location.latitude': lat, 'location.longitude': lng });
        else if (lat !== undefined || lng !== undefined) throw ApiError.badRequest('Send both latitude and longitude');
        for (const k of ['formattedAddress', 'address', 'addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark']) if (b[k] !== undefined) { set[`location.${k}`] = b[k]; if (k !== 'formattedAddress' && k !== 'address') set[k] = b[k]; }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const updated = await FoodRestaurant.findByIdAndUpdate(before._id, { $set: set }, { new: true }).select(SECRET_FIELDS).lean();
        await recordAudit(req, 'restaurant.set_location', { entity: 'restaurant', entityId: before._id, before: { coordinates: before.location?.coordinates, zoneId: before.zoneId }, after: { coordinates: updated.location?.coordinates, zoneId: updated.zoneId } });
        await outletDetails.pull(before._id).catch(() => {}); // keep the saved outlet in step
        ok(res, { restaurant: present(updated) }, 'Location updated');
    }));

    r.put('/restaurants/:id/portal-password', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
        const problem = passwordProblem(password);
        if (problem) throw ApiError.badRequest(problem);
        const before = await load(req, '_id');
        await FoodRestaurant.updateOne({ _id: before._id }, { $set: { portalPassword: await hashPassword(password), portalPasswordSetAt: new Date() } });
        await recordAudit(req, 'restaurant.set_portal_password', { entity: 'restaurant', entityId: before._id });
        ok(res, null, 'Portal password updated');
    }));

    r.patch('/restaurants/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const body = parse(patchSchema, tidyBody(req.body));
        const before = await load(req);
        if (body.zoneId) {
            const zone = await zoneFor(req, body.zoneId);
            requireInside(zone, before.location?.latitude ?? before.location?.coordinates?.[1], before.location?.longitude ?? before.location?.coordinates?.[0]);
        }
        const set = pick(body, [...EDITABLE_KEYS, 'zoneId', 'diningSettings']);
        await applyBrand(set, before);
        // An update does not run the model's normaliser: keep the login key (owner phone) and the duplicate-name key in step,
        // or an owner whose phone an admin changed could not sign in with the new number.
        if (set.ownerPhone !== undefined) {
            const digits = String(set.ownerPhone).replace(/\D/g, '').slice(-15);
            set.ownerPhoneDigits = digits || undefined; set.ownerPhoneLast10 = digits ? digits.slice(-10) : undefined;
        }
        if (set.restaurantName !== undefined && set.restaurantNameNormalized === undefined) set.restaurantNameNormalized = String(set.restaurantName).trim().toLowerCase().replace(/\s+/g, ' ');
        if (set.diningSettings) { for (const [k, v] of Object.entries(set.diningSettings)) set[`diningSettings.${k}`] = v; delete set.diningSettings; }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        let updated;
        try { updated = await FoodRestaurant.findByIdAndUpdate(before._id, { $set: set }, { new: true, runValidators: true }).select(SECRET_FIELDS).lean(); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A restaurant with this name and phone already exists');
            throw err;
        }
        await recordAudit(req, 'restaurant.update', { entity: 'restaurant', entityId: before._id, before: pick(before, Object.keys(set)), after: set });
        await outletDetails.pull(before._id).catch(() => {}); // keep the saved outlet in step
        ok(res, { restaurant: present(updated) }, 'Restaurant updated');
    }));

    // Removing a restaurant keeps the record (orders, money and reviews point at it) and takes it out of sight, the way an
    // owner closing their own account does. Refused while an order is still being made or delivered. The name+phone key is
    // freed so the same shop can register again.
    const FINISHED = ['delivered', 'cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin', 'pending_payment'];
    r.delete('/restaurants/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'restaurant id');
        const before = await load(req, 'restaurantName status');
        const live = await FoodOrder.countDocuments({ restaurantId: id, orderStatus: { $nin: FINISHED } });
        if (live) throw ApiError.conflict(`${before.restaurantName} has ${live} order${live === 1 ? '' : 's'} in progress. Finish or cancel ${live === 1 ? 'it' : 'them'} first.`);
        const now = new Date();
        const done = await FoodRestaurant.updateOne(
            { _id: id, deletedAt: null },
            { $set: { deletedAt: now, isAcceptingOrders: false, status: 'rejected', rejectedAt: now, rejectionReason: 'Removed by admin', commissionPercent: null }, $unset: { portalPassword: '', restaurantNameNormalized: '', ownerPhoneLast10: '', ownerPhoneDigits: '' } },
        );
        if (!done.modifiedCount) return ok(res, { id: String(id), changed: false }, 'Restaurant already removed');
        await FoodRestaurantCommission.deleteOne({ restaurantId: id });
        await recordAudit(req, 'restaurant.delete', { entity: 'restaurant', entityId: id, before: { name: before.restaurantName, status: before.status } });
        ok(res, { id: String(id), changed: true }, 'Restaurant removed');
    }));

    // ---------------------------------------------------------------------------------------------------- commission
    const commissionBody = z.object({
        restaurantId: z.string().refine(isId, 'Invalid restaurant id').optional(),
        defaultCommission: z.object({ type: z.enum(['percentage']).default('percentage'), value: z.coerce.number().finite().min(0).max(100) }),
        notes: text(500).optional(),
    });
    const withRestaurant = async (rows) => {
        const ids = rows.map((x) => x.restaurantId);
        const rs = await FoodRestaurant.find({ _id: { $in: ids } }).select('restaurantName ownerName ownerPhone profileImage zoneId').lean();
        const by = new Map(rs.map((x) => [String(x._id), x]));
        return rows.map((x) => ({ ...x, restaurant: by.get(String(x.restaurantId)) ? { ...by.get(String(x.restaurantId)), id: String(x.restaurantId), name: by.get(String(x.restaurantId)).restaurantName } : null }));
    };
    const syncRestaurant = (c) => FoodRestaurant.updateOne({ _id: c.restaurantId }, { $set: { commissionPercent: c.isActive ? c.defaultCommission.value : null } });

    r.get('/restaurant-commissions/bootstrap', need('restaurants'), asyncHandler(async (req, res) => {
        const [commissions, restaurants] = await Promise.all([
            FoodRestaurantCommission.find().sort({ createdAt: -1 }).limit(2000).lean(),
            FoodRestaurant.find(scopedFilter(req, { status: 'approved' })).select('restaurantName ownerName ownerPhone profileImage zoneId').sort({ restaurantName: 1 }).limit(2000).lean(),
        ]);
        ok(res, { commissions: await withRestaurant(commissions), restaurants: restaurants.map((x) => ({ ...x, id: String(x._id), name: x.restaurantName })) });
    }));
    r.get('/restaurant-commissions', need('restaurants'), asyncHandler(async (req, res) => {
        const rows = await FoodRestaurantCommission.find().sort({ createdAt: -1 }).limit(2000).lean();
        ok(res, { commissions: await withRestaurant(rows) });
    }));
    r.get('/restaurant-commissions/:id', need('restaurants'), asyncHandler(async (req, res) => {
        const c = await FoodRestaurantCommission.findById(oid(req.params.id)).lean();
        if (!c) throw ApiError.notFound('Commission not found');
        ok(res, { commission: (await withRestaurant([c]))[0] });
    }));
    r.post('/restaurant-commissions', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const b = parse(commissionBody, req.body);
        if (!b.restaurantId) throw ApiError.badRequest('Restaurant is required');
        if (!(await FoodRestaurant.exists(scopedFilter(req, { _id: b.restaurantId })))) throw ApiError.notFound('Restaurant not found');
        let c;
        try { c = await FoodRestaurantCommission.create({ restaurantId: b.restaurantId, defaultCommission: b.defaultCommission, notes: b.notes || '', createdBy: req.admin.id }); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('This restaurant already has a commission. Edit it instead.');
            throw err;
        }
        await syncRestaurant(c);
        await recordAudit(req, 'restaurant.commission_create', { entity: 'restaurant', entityId: b.restaurantId, after: b.defaultCommission });
        ok(res, { commission: (await withRestaurant([c.toObject()]))[0] }, 'Commission created', 201);
    }));
    r.patch('/restaurant-commissions/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const b = parse(commissionBody.partial(), req.body);
        const before = await FoodRestaurantCommission.findById(oid(req.params.id)).lean();
        if (!before) throw ApiError.notFound('Commission not found');
        const set = {};
        if (b.defaultCommission) set.defaultCommission = b.defaultCommission;
        if (b.notes !== undefined) set.notes = b.notes;
        const c = await FoodRestaurantCommission.findByIdAndUpdate(before._id, { $set: set }, { new: true }).lean();
        await syncRestaurant(c);
        await recordAudit(req, 'restaurant.commission_update', { entity: 'restaurant', entityId: c.restaurantId, before: before.defaultCommission, after: c.defaultCommission });
        ok(res, { commission: (await withRestaurant([c]))[0] }, 'Commission updated');
    }));
    r.patch('/restaurant-commissions/:id/toggle', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const c = await FoodRestaurantCommission.findOneAndUpdate({ _id: oid(req.params.id) }, [{ $set: { isActive: { $not: ['$isActive'] } } }], { new: true }).lean();
        if (!c) throw ApiError.notFound('Commission not found');
        await syncRestaurant(c);
        await recordAudit(req, 'restaurant.commission_toggle', { entity: 'restaurant', entityId: c.restaurantId, after: { isActive: c.isActive } });
        ok(res, { commission: (await withRestaurant([c]))[0] }, c.isActive ? 'Commission enabled' : 'Commission disabled');
    }));
    r.delete('/restaurant-commissions/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const c = await FoodRestaurantCommission.findByIdAndDelete(oid(req.params.id)).lean();
        if (!c) throw ApiError.notFound('Commission not found');
        await FoodRestaurant.updateOne({ _id: c.restaurantId }, { $set: { commissionPercent: null } });
        await recordAudit(req, 'restaurant.commission_delete', { entity: 'restaurant', entityId: c.restaurantId, before: c.defaultCommission });
        ok(res, null, 'Commission deleted');
    }));

    // ---------------------------------------------------------------------------------------------------- service radius
    r.get('/service-radius/settings', need('restaurants'), asyncHandler(async (_req, res) => {
        const doc = await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean();
        ok(res, { settings: normalizeServiceRadiusSettings(doc) });
    }));
    r.put('/service-radius/settings', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const v = validateServiceRadiusSettings(req.body || {});
        if (!v.ok) throw ApiError.badRequest(v.reason);
        const before = await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean();
        await FoodServiceRadiusSettings.findOneAndUpdate({ key: 'default' }, { $set: { maxRadiusKm: v.settings.maxRadiusKm } }, { upsert: true });
        await recordAudit(req, 'settings.service_radius_ceiling', { entity: 'settings', entityId: 'service-radius', before: { maxRadiusKm: before?.maxRadiusKm }, after: v.settings });
        ok(res, { settings: v.settings }, 'Saved');
    }));
    r.get('/restaurants/:id/service-radius', need('restaurants'), asyncHandler(async (req, res) => {
        const d = await load(req, 'serviceRadiusKm');
        ok(res, { serviceRadiusKm: d.serviceRadiusKm ?? null, settings: normalizeServiceRadiusSettings(await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean()) });
    }));
    r.put('/restaurants/:id/service-radius', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const d = await load(req, 'serviceRadiusKm');
        const v = validateServiceRadius(req.body?.serviceRadiusKm, await FoodServiceRadiusSettings.findOne({ key: 'default' }).lean());
        if (!v.ok) throw ApiError.badRequest(v.reason);
        await FoodRestaurant.updateOne({ _id: d._id }, { $set: { serviceRadiusKm: v.radiusKm, serviceRadiusUpdatedBy: 'admin', serviceRadiusUpdatedAt: new Date() } });
        await recordAudit(req, 'restaurant.set_service_radius', { entity: 'restaurant', entityId: d._id, before: { serviceRadiusKm: d.serviceRadiusKm }, after: { serviceRadiusKm: v.radiusKm } });
        await outletDetails.pull(d._id).catch(() => {}); // keep the saved outlet in step
        ok(res, { serviceRadiusKm: v.radiusKm }, 'Saved');
    }));

    // ---------------------------------------------------------------------------------------------------- free delivery
    const freeDeliverySchema = z.object({ mode: z.enum(['inherit', 'off', 'custom']), maxDistanceKm: z.coerce.number().finite().min(0).max(100).optional(), minOrderAmount: z.coerce.number().finite().min(0).max(100000).optional() });
    r.get('/restaurants/:id/free-delivery', need('restaurants'), asyncHandler(async (req, res) => {
        const d = await load(req, 'freeDeliveryRule');
        ok(res, { freeDeliveryRule: d.freeDeliveryRule || { mode: 'inherit', maxDistanceKm: 3, minOrderAmount: 300 } });
    }));
    r.put('/restaurants/:id/free-delivery', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const b = parse(freeDeliverySchema, req.body?.freeDeliveryRule || req.body);
        const d = await load(req, 'freeDeliveryRule');
        const set = { 'freeDeliveryRule.mode': b.mode };
        if (b.maxDistanceKm !== undefined) set['freeDeliveryRule.maxDistanceKm'] = b.maxDistanceKm;
        if (b.minOrderAmount !== undefined) set['freeDeliveryRule.minOrderAmount'] = b.minOrderAmount;
        const u = await FoodRestaurant.findByIdAndUpdate(d._id, { $set: set }, { new: true }).select('freeDeliveryRule').lean();
        await recordAudit(req, 'restaurant.set_free_delivery', { entity: 'restaurant', entityId: d._id, before: d.freeDeliveryRule, after: u.freeDeliveryRule });
        ok(res, { freeDeliveryRule: u.freeDeliveryRule }, 'Saved');
    }));

    // ---------------------------------------------------------------------------------------------------- BOGO / freebie (admin edits the restaurant's rows)
    const bogoRow = z.object({
        itemId: z.string().refine(isId, 'Invalid item id'), buyQty: z.number().int().min(1).max(50).default(1), getQty: z.number().int().min(1).max(50).default(1),
        maxFreeUnitsPerOrder: z.number().int().min(1).max(500).nullable().optional(), startDate: z.coerce.date().nullable().optional(), endDate: z.coerce.date().nullable().optional(),
    });
    const freebieRow = z.object({
        minOrderValue: z.number().finite().min(0).max(100000), rewardType: z.enum(['item', 'addon', 'manual']).default('item'),
        rewardItemId: z.string().refine(isId).nullable().optional(), rewardAddonId: z.string().refine(isId).nullable().optional(), rewardName: text(120).optional(),
    });
    r.get('/restaurants/:id/bogo-offer', need('restaurants'), asyncHandler(async (req, res) => {
        const d = await load(req, '_id');
        ok(res, { bogoOffer: (await getBogoOffer(d._id)) || { restaurantId: d._id, isActive: true, offers: [] } });
    }));
    r.put('/restaurants/:id/bogo-offer', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ offers: z.array(bogoRow).max(100).optional(), isActive: z.boolean().optional() }), req.body);
        const d = await load(req, '_id');
        if (b.offers?.length) {
            const owned = await FoodItem.countDocuments({ _id: { $in: b.offers.map((o) => o.itemId) }, restaurantId: d._id });
            if (owned !== new Set(b.offers.map((o) => o.itemId)).size) throw ApiError.badRequest('Every BOGO item must be a dish of this restaurant');
        }
        const saved = await saveBogoOffer(d._id, { ...b, updatedByRole: 'ADMIN' });
        await recordAudit(req, 'restaurant.set_bogo', { entity: 'restaurant', entityId: d._id, after: { rows: saved.offers?.length, isActive: saved.isActive } });
        ok(res, { bogoOffer: saved }, 'Saved');
    }));
    r.get('/restaurants/:id/freebie-offer', need('restaurants'), asyncHandler(async (req, res) => {
        const d = await load(req, '_id');
        ok(res, { freebieOffer: (await getFreebieOffer(d._id)) || { restaurantId: d._id, isActive: true, tiers: [] } });
    }));
    r.put('/restaurants/:id/freebie-offer', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ tiers: z.array(freebieRow).max(50).optional(), isActive: z.boolean().optional() }), req.body);
        const d = await load(req, '_id');
        const saved = await saveFreebieOffer(d._id, { ...b, updatedByRole: 'ADMIN' });
        await recordAudit(req, 'restaurant.set_freebie', { entity: 'restaurant', entityId: d._id, after: { tiers: saved.tiers?.length, isActive: saved.isActive } });
        ok(res, { freebieOffer: saved }, 'Saved');
    }));

    return r;
};
