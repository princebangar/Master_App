import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { otp as defaultOtp, phoneProofs as defaultProofs } from '../../../../core/otp/otp.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { privateLink } from '../../../../core/files/storage.js';
import { detectZoneId } from '../../../../core/zones/geo.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { QCOrder } from '../orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCZone, QCServiceRadiusSettings } from '../admin/pricingConfig.models.js';
import { QCFeeSettings } from '../admin/feeSettings.model.js';
import { validateServiceRadius, normalizeServiceRadiusSettings, resolveEffectiveServiceRadius } from '../restaurants/serviceRadius.js';
import { AUTH_PURPOSE } from '../auth/foodAuth.service.js';
import { DOC_FIELDS, DOC_LABELS, DOC_IMAGES } from '../restaurants/documents.js';
import { images as defaultImages } from './images.js';
import { minimumPayoutPaise, BANK_CHANGE_HOLD_MS } from './partnerFinance.service.js';
import { readConfig } from '../admin/adminConfig.model.js';
import { toOwnerRestaurant, toApplicantSummary } from './partner.serializers.js';
import { findReferrer } from './restaurantReferral.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';
import {
    registerSchema, profilePatchSchema, diningSchema, outletTimingsSchema, documentsSchema, parseWith, PHONE,
} from './partner.validators.js';

/**
 * A restaurant partner's own account: sign-up, profile, hours, delivery radius, tax setting, documents, closing the account.
 * Every method takes the restaurant id from the TOKEN, never from the request, so a partner can only ever touch their own store.
 *
 * Sign-up (public, but gated): the phone must have been proven by a one-time code a moment ago (see core/otp PhoneProof), the
 * documents are stored privately, and the new store waits as `pending` until an admin approves it. A store the admin turned
 * away can send the form again (same phone and name) and goes back to `pending`.
 *
 * Fields a partner may change are an allow-list (partner.validators.js). Status, commission, rating and the login phone are
 * not on it. A change to the payout account is allowed but starts a 24-hour hold on withdrawals (see partnerFinance).
 * Compliance documents (PAN, GST, FSSAI) are not edited in place: a change is kept as a pending review and the outlet keeps
 * trading on the documents already approved.
 */
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TERMINAL = [ORDER_STATUS.DELIVERED, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_ADMIN];
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const mapDuplicate = (err) => {
    if (err?.code === 11000) return ApiError.conflict('A restaurant with this name and phone number is already registered.', { code: 'ALREADY_REGISTERED' });
    return err;
};

/** Earliest opening, latest closing and the open days, so the customer-facing readers of the single-window fields stay right. */
export const summariseTimings = (timings) => {
    const open = DAYS.filter((d) => timings[d]?.isOpen && timings[d].openingTime && timings[d].closingTime);
    if (!open.length) return { openingTime: '', closingTime: '', openDays: [] };
    const asMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    return {
        openingTime: open.map((d) => timings[d].openingTime).sort((a, b) => asMin(a) - asMin(b))[0],
        closingTime: open.map((d) => timings[d].closingTime).sort((a, b) => asMin(b) - asMin(a))[0],
        openDays: open,
    };
};

/** The week's opening hours as the owner sent them, checked and filled in for all seven days (a closing time before the opening time means past midnight). */
export const normalizeTimings = (body) => {
    const { outletTimings: input } = parseWith(outletTimingsSchema, body);
    const timings = {};
    for (const d of DAYS) {
        const t = input[d];
        if (!t || !t.isOpen) { timings[d] = { isOpen: false, openingTime: '', closingTime: '' }; continue; }
        if (!t.openingTime || !t.closingTime) throw ApiError.badRequest(`${d}: set an opening and a closing time`);
        if (t.openingTime === t.closingTime) throw ApiError.badRequest(`${d}: opening and closing time cannot be the same`);
        timings[d] = { isOpen: true, openingTime: t.openingTime, closingTime: t.closingTime };
    }
    return timings;
};

export const createPartnerAccount = ({
    otp = defaultOtp, proofs = defaultProofs, sessions = defaultSessions, images = defaultImages,
    Restaurant = QCSeller, now = () => new Date(),
} = {}) => {
    const load = async (id) => {
        const r = await Restaurant.findOne({ _id: oid(id), deletedAt: null });
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };

    // ------------------------------------------------------------------ sign-up
    const pickZone = async (zoneId, lat, lng) => {
        const zones = await QCZone.find({ isActive: true }).lean();
        if (zoneId) {
            if (!mongoose.Types.ObjectId.isValid(zoneId)) throw ApiError.badRequest('Choose a delivery zone');
            const z = zones.find((x) => String(x._id) === String(zoneId));
            if (!z) throw ApiError.badRequest('That delivery zone is not available');
            return z._id;
        }
        const detected = detectZoneId(zones, [lng, lat]);
        if (!detected) throw ApiError.badRequest('We do not deliver from that location yet.', { code: 'OUT_OF_SERVICE' });
        return detected;
    };

    const register = async (body, files = []) => {
        const f = parseWith(registerSchema, body);
        const phone = f.ownerPhone;
        if (!(await proofs.consume(AUTH_PURPOSE.restaurantRegister, phone))) {
            throw ApiError.forbidden('Verify your phone number with the code first.', { code: 'PHONE_NOT_VERIFIED' });
        }
        try {
            // A referral code that does not exist is refused (a typo would cost the friend their reward); the owner's own phone is not refused: that just pays nothing.
            let referredBy;
            if (f.referralCode) {
                const ref = await findReferrer(f.referralCode, { Restaurant });
                if (!ref) throw ApiError.badRequest('That referral code is not valid. Check it, or leave it empty.', { code: 'INVALID_REFERRAL' });
                referredBy = ref._id;
            }
            const zoneId = await pickZone(f.zoneId, f.latitude, f.longitude);
            const [panImage, gstImage, fssaiImage] = await Promise.all(['panImage', 'gstImage', 'fssaiImage'].map((field) =>
                images.one({ files, field, ref: body[field], visibility: 'private', folder: 'restaurant-docs' })));
            if (!panImage) throw ApiError.badRequest('A photo of the PAN card is required');
            if (!fssaiImage) throw ApiError.badRequest('A photo of the FSSAI certificate is required');
            if (f.gstRegistered && !gstImage) throw ApiError.badRequest('A photo of the GST certificate is required');
            const profileImage = await images.one({ files, field: 'profileImage', ref: body.profileImage, folder: 'restaurant-profile' });
            const menuImages = await images.many({ files, field: 'menuImages', refs: body.menuImages, folder: 'restaurant-menu', max: 10 });

            const fields = {
                restaurantName: f.restaurantName, ownerName: f.ownerName, ownerEmail: f.ownerEmail, ownerPhone: phone,
                primaryContactNumber: f.primaryContactNumber || phone, pureVegRestaurant: f.pureVegRestaurant,
                addressLine1: f.addressLine1, addressLine2: f.addressLine2, area: f.area, city: f.city, state: f.state, pincode: f.pincode, landmark: f.landmark,
                cuisines: f.cuisines, estimatedDeliveryTime: f.estimatedDeliveryTime, openingTime: f.openingTime, closingTime: f.closingTime, openDays: f.openDays || [],
                zoneId,
                location: {
                    type: 'Point', coordinates: [f.longitude, f.latitude], latitude: f.latitude, longitude: f.longitude, formattedAddress: f.formattedAddress,
                    addressLine1: f.addressLine1, addressLine2: f.addressLine2, area: f.area, city: f.city, state: f.state, pincode: f.pincode, landmark: f.landmark,
                },
                panNumber: f.panNumber, nameOnPan: f.nameOnPan, panImage,
                gstRegistered: f.gstRegistered, gstNumber: f.gstRegistered ? f.gstNumber : undefined, gstLegalName: f.gstRegistered ? f.gstLegalName : undefined,
                gstAddress: f.gstRegistered ? f.gstAddress : undefined, gstImage: f.gstRegistered ? gstImage : undefined,
                fssaiNumber: f.fssaiNumber, fssaiExpiry: new Date(f.fssaiExpiry), fssaiImage,
                accountNumber: f.accountNumber, ifscCode: f.ifscCode, accountHolderName: f.accountHolderName, accountType: f.accountType,
                profileImage: profileImage || undefined, menuImages, bankUpdatedAt: now(),
                status: 'pending', rejectionReason: '', rejectedAt: undefined, isAcceptingOrders: true, ...(referredBy ? { referredBy } : {}),
            };

            // One seller, one store: the number's single store (whatever its name) is the one that is reopened if it was turned down.
            const existing = await Restaurant.findOne({ ownerPhoneLast10: phone, deletedAt: null }).sort({ createdAt: -1 });
            let saved;
            if (existing) {
                if (existing.status !== 'rejected') throw ApiError.conflict(existing.status === 'pending' ? 'Your registration is already under review.' : 'This restaurant is already registered. Please sign in.', { code: 'ALREADY_REGISTERED' });
                existing.set({ ...fields, rejectedAt: null });
                saved = await existing.save();
            } else {
                saved = await Restaurant.create(fields);
            }
            await tellAdmins('store', { name: saved.restaurantName, zoneId: saved.zoneId, entityId: saved._id });
            return { restaurant: toApplicantSummary(saved.toObject()), status: 'pending' };
        } catch (err) {
            // The person did nothing wrong when the form was refused or the database hiccuped: let them submit again without a new code.
            await proofs.restore(AUTH_PURPOSE.restaurantRegister, phone).catch(() => {});
            throw mapDuplicate(err);
        }
    };

    // ------------------------------------------------------------------ profile
    const current = async (id) => ({ restaurant: toOwnerRestaurant((await load(id)).toObject()) });

    const updateProfile = async (id, body, files = []) => {
        const p = parseWith(profilePatchSchema, body);
        const r = await load(id);
        const set = {};
        for (const k of ['restaurantName', 'ownerName', 'ownerEmail', 'primaryContactNumber', 'pureVegRestaurant', 'cuisines', 'estimatedDeliveryTime', 'openingTime', 'closingTime', 'openDays',
            'addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark', 'accountHolderName', 'accountNumber', 'ifscCode', 'accountType', 'upiId']) {
            if (p[k] !== undefined) set[k] = p[k];
        }
        if (p.location) {
            const l = p.location;
            const lat = l.latitude ?? l.coordinates?.[1];
            const lng = l.longitude ?? l.coordinates?.[0];
            if ((lat === undefined) !== (lng === undefined)) throw ApiError.badRequest('Send both latitude and longitude');
            const loc = { ...(r.location?.toObject?.() || {}), ...Object.fromEntries(Object.entries(l).filter(([k]) => !['coordinates', 'latitude', 'longitude'].includes(k))) };
            if (lat !== undefined) {
                if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw ApiError.badRequest('That location is not valid');
                Object.assign(loc, { type: 'Point', coordinates: [lng, lat], latitude: lat, longitude: lng });
            }
            set.location = loc;
            for (const k of ['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark']) if (l[k] !== undefined) set[k] = l[k];
        }
        if (p.upiQrImage !== undefined) set.upiQrImage = await images.one({ files, field: 'upiQrImage', ref: p.upiQrImage, folder: 'restaurant-upi', current: [r.upiQrImage].filter(Boolean) });
        if (p.profileImage !== undefined) set.profileImage = await images.one({ files, field: 'profileImage', ref: p.profileImage, folder: 'restaurant-profile', current: [r.profileImage].filter(Boolean) });
        if (p.menuImages !== undefined) set.menuImages = await images.many({ files, field: 'menuImages', refs: p.menuImages, folder: 'restaurant-menu', current: r.menuImages || [], max: 10 });
        if (p.coverImages !== undefined) set.coverImages = await images.many({ files, field: 'coverImages', refs: p.coverImages, folder: 'restaurant-cover', current: r.coverImages || [], max: 10 });

        if (['accountNumber', 'ifscCode', 'accountHolderName', 'upiId', 'upiQrImage'].some((k) => set[k] !== undefined && String(set[k]) !== String(r[k] ?? ''))) set.bankUpdatedAt = now();
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        r.set(set);
        try { await r.save(); } catch (err) { throw mapDuplicate(err); }
        return { restaurant: toOwnerRestaurant(r.toObject()) };
    };

    /** POST /profile/profile-image (field `file`): sets it and answers with the stored image. */
    const setProfileImage = async (id, file) => {
        const r = await load(id);
        const value = await images.one({ files: [{ ...file, field: 'file' }], field: 'file', visibility: 'public', folder: 'restaurant-profile' });
        r.profileImage = value;
        await r.save();
        return { profileImage: { url: value, publicId: '' }, restaurant: toOwnerRestaurant(r.toObject()) };
    };

    /** POST /profile/menu-image: stores one image and answers with its link; the app attaches it with PATCH /profile. */
    const storeLooseImage = async (file, folder) => {
        const value = await images.one({ files: [{ ...file, field: 'file' }], field: 'file', visibility: 'public', folder });
        return { url: value, publicId: '' };
    };

    /** POST /profile/cover-images and /menu-images: stores the files and ADDS them to the list (at most 10 in all). */
    const addImages = async (id, files, field, folder) => {
        const r = await load(id);
        const added = await images.many({ files: files.map((f) => ({ ...f, field })), field, folder, max: 10 });
        const merged = [...new Set([...(r[field] || []), ...added])];
        if (merged.length > 10) throw ApiError.badRequest('At most 10 images are allowed here');
        r[field] = merged;
        await r.save();
        return { [field]: merged.map((url) => ({ url, publicId: '' })), restaurant: toOwnerRestaurant(r.toObject()) };
    };

    // ------------------------------------------------------------------ media (cover photo + premises gallery)
    // Unlike /profile/cover-images, nothing here touches `status`: swapping a photo must not take a live restaurant
    // offline for re-approval (old restaurantMedia.service.js behaviour).
    const MAX_GALLERY = 10;
    const mediaView = (r) => ({
        coverImage: r.coverImage || (r.coverImages || [])[0] || '',
        galleryImages: (r.galleryImages || []).filter(Boolean),
        maxGalleryImages: MAX_GALLERY,
    });
    const getMedia = async (id) => mediaView((await load(id)).toObject());

    /** POST /media/cover-image (one file, any field name): replaces the main cover photo. */
    const setCoverImage = async (id, files = []) => {
        await load(id);
        const file = files[0];
        if (!file) throw ApiError.badRequest('Cover image file is required');
        const url = await images.one({ files: [{ ...file, field: 'file' }], field: 'file', visibility: 'public', folder: 'restaurant-cover' });
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { coverImage: url } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return { coverImage: url, ...mediaView(r) };
    };

    /** POST /media/gallery (up to 10 files): appends; photos past the limit are reported as `skipped`, not silently lost. */
    const addGalleryImages = async (id, files = []) => {
        const cur = (await load(id)).toObject();
        if (!files.length) throw ApiError.badRequest('At least one image file is required');
        const existing = (cur.galleryImages || []).filter(Boolean);
        const room = MAX_GALLERY - existing.length;
        if (room <= 0) throw ApiError.conflict(`Gallery limit reached (${MAX_GALLERY}). Delete one before uploading.`, { code: 'GALLERY_FULL' });
        const take = files.slice(0, room);
        const uploaded = await images.many({ files: take.map((f) => ({ ...f, field: 'files' })), field: 'files', folder: 'restaurant-gallery', max: MAX_GALLERY });
        // One conditional update: two uploads racing cannot push the gallery past the limit.
        const r = await Restaurant.findOneAndUpdate(
            { _id: oid(id), deletedAt: null, $expr: { $lte: [{ $size: { $ifNull: ['$galleryImages', []] } }, MAX_GALLERY - uploaded.length] } },
            { $push: { galleryImages: { $each: uploaded } } },
            { new: true },
        ).lean();
        if (!r) throw ApiError.conflict(`Gallery limit reached (${MAX_GALLERY}). Delete one before uploading.`, { code: 'GALLERY_FULL' });
        return { ...mediaView(r), uploaded, skipped: files.length - take.length };
    };

    /** DELETE /media/gallery { imageUrl }: the url travels in the body because image links contain slashes. */
    const removeGalleryImage = async (id, imageUrl) => {
        const url = typeof imageUrl === 'string' ? imageUrl.trim() : '';
        if (!url) throw ApiError.badRequest('imageUrl is required');
        await load(id);
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null, galleryImages: url }, { $pull: { galleryImages: url } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Image not found in this gallery');
        return { ...mediaView(r), deleted: url };
    };

    const setAcceptingOrders = async (id, value) => {
        if (typeof value !== 'boolean') throw ApiError.badRequest('isAcceptingOrders must be true or false');
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { isAcceptingOrders: value, ...(value ? { pausedUntil: null } : {}) } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return { restaurant: toOwnerRestaurant(r), isAcceptingOrders: r.isAcceptingOrders };
    };

    /** PATCH /pause { minutes }: no new orders for that long (5 to 240), then it opens again by itself. { minutes: 0 } ends the break now. */
    const setPause = async (id, body) => {
        const m = Number(body?.minutes);
        if (!Number.isInteger(m) || m < 0 || (m > 0 && (m < 5 || m > 240))) throw ApiError.badRequest('minutes must be 0 (resume) or a whole number from 5 to 240', { code: 'VALIDATION' });
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { pausedUntil: m ? new Date(now().getTime() + m * 60_000) : null } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Store not found');
        return { restaurant: toOwnerRestaurant(r), pausedUntil: m ? r.pausedUntil : null };
    };

    /** PATCH /rush-mode { active, extraMinutes? }: tell customers the store is busy (their time grows by extraMinutes) until it is switched off. */
    const setRushMode = async (id, body) => {
        const active = body?.active;
        if (typeof active !== 'boolean') throw ApiError.badRequest('active must be true or false', { code: 'VALIDATION' });
        const set = { 'rushMode.active': active };
        if (body?.extraMinutes !== undefined && body?.extraMinutes !== null && body?.extraMinutes !== '') {
            const m = Number(body.extraMinutes);
            if (!Number.isInteger(m) || m < 5 || m > 60) throw ApiError.badRequest('extraMinutes must be a whole number from 5 to 60', { code: 'VALIDATION' });
            set['rushMode.extraMinutes'] = m;
        }
        if (active) set['rushMode.since'] = new Date();
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: set }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Store not found');
        return { restaurant: toOwnerRestaurant(r), isRushMode: r.rushMode?.active === true, rushExtraMinutes: r.rushMode?.extraMinutes ?? 15 };
    };

    /** PATCH /preferences { themeMode }: the partner app's look (light, dark or follow the phone), saved on the store. */
    const setPreferences = async (id, body) => {
        const themeMode = body?.themeMode;
        if (!['light', 'dark', 'system'].includes(themeMode)) throw ApiError.badRequest('themeMode must be light, dark or system', { code: 'VALIDATION' });
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { themeMode } }, { new: true }).select('_id').lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return { themeMode };
    };

    const updateDining = async (id, body) => {
        const d = parseWith(diningSchema, body?.diningSettings ?? body);
        if (!Object.keys(d).length) throw ApiError.badRequest('Nothing to update');
        const r = await load(id);
        r.diningSettings = { ...(r.diningSettings?.toObject?.() || {}), ...d };
        await r.save();
        return { restaurant: toOwnerRestaurant(r.toObject()) };
    };

    // ------------------------------------------------------------------ outlet timings
    const getTimings = async (id) => {
        const r = await load(id);
        const stored = r.outletTimings || null;
        const outletTimings = stored || Object.fromEntries(DAYS.map((d) => [d, {
            isOpen: r.openDays?.length ? r.openDays.includes(d) : true,
            openingTime: r.openingTime || '09:00', closingTime: r.closingTime || '22:00',
        }]));
        return { outletTimings, isAcceptingOrders: r.isAcceptingOrders !== false };
    };

    const saveTimings = async (id, body) => {
        const timings = normalizeTimings(body);
        const r = await load(id);
        r.outletTimings = timings;
        r.markModified('outletTimings');
        Object.assign(r, summariseTimings(timings));
        await r.save();
        return { outletTimings: timings };
    };

    // ------------------------------------------------------------------ delivery radius, tax, commission
    const radiusView = async (r) => {
        const settings = normalizeServiceRadiusSettings(await QCServiceRadiusSettings.findOne({ key: 'default' }).lean());
        return { serviceRadiusKm: r.serviceRadiusKm ?? null, ...resolveEffectiveServiceRadius({ restaurantRadiusKm: r.serviceRadiusKm, settings }) };
    };
    const getRadius = async (id) => radiusView(await load(id));
    const setRadius = async (id, body) => {
        const settings = await QCServiceRadiusSettings.findOne({ key: 'default' }).lean();
        const v = validateServiceRadius(body?.serviceRadiusKm, settings);
        if (!v.ok) throw ApiError.badRequest(v.reason);
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { serviceRadiusKm: v.radiusKm, serviceRadiusUpdatedBy: 'restaurant', serviceRadiusUpdatedAt: now() } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return radiusView(r);
    };

    const gstRate = async () => Number((await QCFeeSettings.findOne().sort({ updatedAt: -1 }).lean())?.gstRate) || 0;
    const getTax = async (id) => ({ priceIncludesGst: Boolean((await load(id)).priceIncludesGst), gstRate: await gstRate() });
    const setTax = async (id, body) => {
        if (typeof body?.priceIncludesGst !== 'boolean') throw ApiError.badRequest('priceIncludesGst must be true or false');
        const r = await Restaurant.findOneAndUpdate({ _id: oid(id), deletedAt: null }, { $set: { priceIncludesGst: body.priceIncludesGst } }, { new: true }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return { priceIncludesGst: r.priceIncludesGst, gstRate: await gstRate() };
    };

    /**
     * GET /rules: what the platform charges and how deliveries and payouts work for this store, in one place. Read only: the commission, the
     * free-delivery rule and the minimum withdrawal are the admin's; the owner sets the radius and the GST setting (their own endpoints). The
     * example is plain arithmetic on a sample order value, not a promise.
     */
    const rules = async (id) => {
        const r = await load(id);
        const pct = Number(r.commissionPercent) || 0;
        const sample = 500;
        const commission = Math.round(((sample * pct) / 100) * 100) / 100;
        const fd = r.freeDeliveryRule || {};
        const [radius, tax, minPaise, wd] = await Promise.all([radiusView(r), getTax(id), minimumPayoutPaise(), readConfig('restaurant_withdrawal', { isEnabled: true })]);
        return {
            commission: { percent: pct, label: pct ? `${pct}%` : 'No commission', setBy: 'admin', example: { orderValue: sample, platformKeeps: commission, youEarn: Math.round((sample - commission) * 100) / 100 } },
            delivery: {
                radius,
                freeDelivery: { mode: fd.mode || 'inherit', maxDistanceKm: fd.mode === 'custom' ? fd.maxDistanceKm ?? null : null, minOrderAmount: fd.mode === 'custom' ? fd.minOrderAmount ?? null : null, setBy: 'admin' },
            },
            tax,
            payouts: { minimumWithdrawal: minPaise / 100, withdrawalsEnabled: wd.isEnabled !== false, bankChangeHoldHours: BANK_CHANGE_HOLD_MS / 3600_000, bankDetailsAdded: Boolean(r.accountNumber && r.ifscCode && r.accountHolderName) },
        };
    };

    const getCommission = async (id) => {
        const pct = Number((await load(id)).commissionPercent) || 0;
        return { commissionType: 'percentage', commissionValue: pct, commissionLabel: pct ? `${pct}%` : 'No commission' };
    };

    // ------------------------------------------------------------------ compliance documents
    const docValue = (field, v) => {
        if (DOC_IMAGES.has(field)) return v ? privateLink(v) : '';
        if (field === 'fssaiExpiry') return v ? new Date(v).toISOString().slice(0, 10) : '';
        if (field === 'gstRegistered') return Boolean(v);
        return v ?? '';
    };
    const documentsView = (r) => {
        const values = Object.fromEntries(DOC_FIELDS.map((f) => [f, docValue(f, r[f])]));
        const rv = r.documentReview;
        const shown = (changes) => Object.fromEntries(Object.entries(changes || {}).map(([k, v]) => [k, docValue(k, v)]));
        // A turned-down request keeps what the owner sent (`changes`) and the admin's reason, so the owner can fix just what was wrong and send it again.
        const review = rv?.status === 'pending'
            ? { status: 'pending', submittedAt: rv.submittedAt, changes: shown(rv.changes) }
            : rv?.status === 'rejected'
                ? { status: 'rejected', reason: rv.rejectionReason || '', reviewedAt: rv.reviewedAt || null, submittedAt: rv.submittedAt || null, changes: shown(rv.changes) }
                : { status: rv?.status || 'none', reason: '', reviewedAt: rv?.reviewedAt || null };
        return { fields: DOC_FIELDS, labels: DOC_LABELS, values, review };
    };
    const getDocuments = async (id) => documentsView((await load(id)).toObject());

    const updateDocuments = async (id, rawBody, files = []) => {
        // The form sends every field; a blank one means "unchanged", not "erase it".
        const body = Object.fromEntries(Object.entries(rawBody && typeof rawBody === 'object' ? rawBody : {}).filter(([, v]) => v !== '' && v !== null));
        const d = parseWith(documentsSchema, body);
        const r = await load(id);
        const changes = {};
        for (const f of DOC_FIELDS) {
            if (DOC_IMAGES.has(f)) {
                if (body[f] === undefined && !files.some((x) => x.field === f)) continue;
                const v = await images.one({ files, field: f, ref: body[f], visibility: 'private', folder: 'restaurant-docs', current: [r[f]].filter(Boolean) });
                if (v && v !== r[f]) changes[f] = v;
            } else if (d[f] !== undefined) {
                const before = f === 'fssaiExpiry' ? docValue(f, r[f]) : r[f];
                const next = f === 'fssaiExpiry' ? new Date(d[f]).toISOString().slice(0, 10) : d[f];
                if (next !== before && !(next === '' && !before)) changes[f] = f === 'fssaiExpiry' ? new Date(d[f]) : d[f];
            }
        }
        const effectiveGst = changes.gstRegistered ?? r.gstRegistered;
        if (effectiveGst && !(changes.gstNumber || r.gstNumber)) throw ApiError.badRequest('GST number is required when GST registered');
        if (!Object.keys(changes).length) throw ApiError.badRequest('Nothing changed');
        // A waiting request and a turned-down one are both added to: fixing one wrong photo does not drop the other fields the owner already sent.
        const wasWaiting = r.documentReview?.status === 'pending';
        r.documentReview = { status: 'pending', changes: { ...(['pending', 'rejected'].includes(r.documentReview?.status) ? r.documentReview.changes : {}), ...changes }, submittedAt: now() };
        r.markModified('documentReview');
        await r.save();
        if (!wasWaiting) await tellAdmins('documents', { name: r.restaurantName, zoneId: r.zoneId, entityId: id });
        return documentsView(r.toObject());
    };

    // ------------------------------------------------------------------ login phone
    const requestPhoneChange = async (id, body) => {
        const parsed = PHONE.safeParse(body?.phone);
        if (!parsed.success) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        const phone = parsed.data;
        const r = await load(id);
        if (r.ownerPhoneLast10 === phone) throw ApiError.badRequest('That is already your login number');
        if (await Restaurant.exists({ ownerPhoneLast10: phone, _id: { $ne: r._id }, deletedAt: null })) throw ApiError.conflict('That number is already used by another restaurant.');
        return otp.request(`restaurant-phone-change:${r._id}`, phone); // the code belongs to this restaurant
    };

    const verifyPhoneChange = async (id, body) => {
        const parsed = PHONE.safeParse(body?.phone);
        if (!parsed.success) throw ApiError.badRequest('Enter a valid 10-digit phone number');
        const phone = parsed.data;
        const r = await load(id);
        await otp.verify(`restaurant-phone-change:${r._id}`, phone, body?.otp);
        if (await Restaurant.exists({ ownerPhoneLast10: phone, _id: { $ne: r._id }, deletedAt: null })) throw ApiError.conflict('That number is already used by another restaurant.');
        r.ownerPhone = phone;
        try { await r.save(); } catch (err) { throw mapDuplicate(err); }
        await sessions.revokeAll(r._id, 'RESTAURANT'); // everywhere signed in with the old number is signed out
        return { restaurant: toOwnerRestaurant(r.toObject()), phone };
    };

    // ------------------------------------------------------------------ closing the account
    const deleteAccount = async (id) => {
        const r = await load(id);
        if (await QCOrder.exists({ restaurantId: r._id, orderStatus: { $nin: [...TERMINAL] } })) {
            throw ApiError.conflict('Finish or reject your open orders before closing the account.', { code: 'OPEN_ORDERS' });
        }
        const balance = await getBalancePaise('RESTAURANT', r._id);
        const waiting = await PayoutRequest.exists({ ownerType: 'RESTAURANT', ownerId: r._id, status: { $in: ['pending', 'approved'] } });
        if (balance > 0 || waiting) throw ApiError.conflict('Withdraw your balance (and wait for pending withdrawals) before closing the account.', { code: 'BALANCE_REMAINS' });
        const done = await Restaurant.updateOne({ _id: r._id, deletedAt: null }, { $set: { deletedAt: now(), isAcceptingOrders: false, status: 'rejected', rejectionReason: 'Account closed by the owner' }, $unset: { portalPassword: '' } });
        if (!done.modifiedCount) throw ApiError.notFound('Restaurant not found');
        await sessions.revokeAll(r._id, 'RESTAURANT');
        return { deleted: true };
    };

    return {
        register, current, updateProfile, setProfileImage, storeLooseImage, addImages, setAcceptingOrders, setPause, setRushMode, setPreferences, updateDining,
        getMedia, setCoverImage, addGalleryImages, removeGalleryImage,
        getTimings, saveTimings, getRadius, setRadius, getTax, setTax, getCommission, rules, getDocuments, updateDocuments,
        requestPhoneChange, verifyPhoneChange, deleteAccount,
    };
};
