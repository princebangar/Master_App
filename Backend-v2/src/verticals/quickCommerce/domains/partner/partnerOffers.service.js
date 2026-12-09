import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { QCOffer } from '../offers/offers.models.js';
import { QCItem } from '../menu/food.model.js';
import { QCAddon } from '../menu/addon.model.js';
import { normalizeBogoOffersInput } from '../offers/bogo.js';
import { getBogoOffer, saveBogoOffer } from '../offers/bogo.service.js';
import { normalizeFreebieTiersInput } from '../offers/freebie.js';
import { getFreebieOffer, saveFreebieOffer } from '../offers/freebie.service.js';
import { offerSchema, parseWith, isObjectId } from './partner.validators.js';

/**
 * A restaurant's own promotions: coupons ("my deals"), the buy-one-get-one list and the spend-and-get-free ladder.
 *
 * COUPONS. A coupon made here is tied to this restaurant (`restaurantScope: selected`) and marked as restaurant-funded
 * (`createdByRole: RESTAURANT`), so settlement charges the discount to the restaurant, not the platform. The code is unique
 * across the whole platform, so a restaurant cannot take a code an admin already runs: that answers 409. A restaurant can
 * only read, pause or delete its own coupons; platform coupons never appear here and a guessed id answers 404.
 * A coupon that has been used keeps its history: it can be paused but not deleted (customers' usage records point at it).
 *
 * BOGO and the free-item ladder reuse the offers domain's rules. Every dish or add-on named must belong to this restaurant.
 */
const MAX_COUPONS = 50;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const date = (v, label) => {
    if (v === undefined || v === null || v === '') return undefined;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`${label} is not a valid date`);
    return d;
};
const orNull = (v) => (v === '' || v === undefined ? null : v);

const serializeOffer = (o) => ({
    id: o._id, _id: o._id, couponCode: o.couponCode, discountType: o.discountType, discountValue: o.discountValue, customerScope: o.customerScope,
    restaurantScope: o.restaurantScope, restaurantId: o.restaurantId, minOrderValue: o.minOrderValue, maxDiscount: o.maxDiscount,
    usageLimit: o.usageLimit, perUserLimit: o.perUserLimit, usedCount: o.usedCount, startDate: o.startDate, endDate: o.endDate, status: o.status,
    showInCart: o.showInCart !== false, createdAt: o.createdAt, updatedAt: o.updatedAt,
});

export const createPartnerOffers = ({ now = () => new Date() } = {}) => {
    const mine = (rid) => ({ restaurantId: oid(rid), createdByRole: 'RESTAURANT' });

    const listCoupons = async (rid) => {
        const rows = await QCOffer.find(mine(rid)).sort({ createdAt: -1 }).limit(200).lean();
        return { offers: rows.map(serializeOffer) };
    };

    const createCoupon = async (rid, body) => {
        const o = parseWith(offerSchema, body);
        const startDate = date(o.startDate, 'The start date');
        const endDate = date(o.endDate, 'The end date');
        if (startDate && endDate && endDate <= startDate) throw ApiError.badRequest('The end date must be after the start date');
        if (endDate && endDate <= now()) throw ApiError.badRequest('The end date has already passed');
        if (o.discountType === 'flat-price' && o.minOrderValue && o.discountValue > o.minOrderValue) throw ApiError.badRequest('A flat discount cannot be more than the minimum order value');
        if ((await QCOffer.countDocuments({ ...mine(rid), status: { $ne: 'inactive' } })) >= MAX_COUPONS) throw ApiError.badRequest('You have reached the coupon limit. Delete or pause some first.');
        try {
            const doc = await QCOffer.create({
                couponCode: o.couponCode, discountType: o.discountType, discountValue: o.discountValue, customerScope: o.customerScope, minOrderValue: o.minOrderValue,
                maxDiscount: orNull(o.maxDiscount), usageLimit: orNull(o.usageLimit), perUserLimit: orNull(o.perUserLimit), startDate, endDate,
                showInCart: o.showInCart !== false, restaurantScope: 'selected', restaurantId: oid(rid), createdByRole: 'RESTAURANT', status: 'active', isFirstOrderOnly: o.customerScope === 'first-time',
            });
            return { offer: serializeOffer(doc.toObject()) };
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('That coupon code is already taken. Choose another.', { code: 'COUPON_CODE_TAKEN' });
            throw err;
        }
    };

    const ownCoupon = async (rid, id) => {
        if (!isObjectId(String(id))) throw ApiError.notFound('Coupon not found');
        const o = await QCOffer.findOne({ _id: id, ...mine(rid) });
        if (!o) throw ApiError.notFound('Coupon not found');
        return o;
    };

    const setCouponStatus = async (rid, id, status) => {
        if (!['active', 'paused', 'inactive'].includes(status)) throw ApiError.badRequest('Status must be active, paused or inactive');
        const o = await ownCoupon(rid, id);
        if (status === 'active' && o.endDate && o.endDate <= now()) throw ApiError.badRequest('This coupon has expired. Create a new one.');
        o.status = status;
        await o.save();
        return { offer: serializeOffer(o.toObject()) };
    };

    const deleteCoupon = async (rid, id) => {
        const o = await ownCoupon(rid, id);
        if (o.usedCount > 0) throw ApiError.conflict('This coupon has been used, so it cannot be deleted. Pause it instead.', { code: 'COUPON_USED' });
        await QCOffer.deleteOne({ _id: o._id, ...mine(rid), usedCount: 0 });
        return { deleted: true };
    };

    // ------------------------------------------------------------------ BOGO and free-item ladder
    const assertOwnDishes = async (rid, ids) => {
        const unique = [...new Set(ids.filter(Boolean).map(String))];
        if (!unique.length) return;
        if (unique.some((x) => !isObjectId(x))) throw ApiError.badRequest('One or more dishes are not valid');
        if ((await QCItem.countDocuments({ _id: { $in: unique }, restaurantId: oid(rid) })) !== unique.length) throw ApiError.badRequest('You can only use your own dishes');
    };

    const bogoView = (doc) => ({ restaurantId: doc?.restaurantId, isActive: doc ? doc.isActive !== false : false, offers: doc?.offers || [] });
    const getBogo = async (rid) => ({ offer: bogoView(await getBogoOffer(oid(rid))) });
    const putBogo = async (rid, body) => {
        const norm = normalizeBogoOffersInput(body);
        if (norm) await assertOwnDishes(rid, norm.offers.map((x) => x.itemId));
        const isActive = typeof body?.isActive === 'boolean' ? body.isActive : undefined;
        if (!norm && isActive === undefined) throw ApiError.badRequest('Nothing to update');
        if (isActive === true && !norm?.offers?.length && !(await getBogoOffer(oid(rid)))?.offers?.length) throw ApiError.badRequest('Set up a Buy One Get One offer first, then switch it on');
        return { offer: bogoView(await saveBogoOffer(oid(rid), { offers: norm?.offers, isActive, updatedByRole: 'RESTAURANT' })) };
    };

    const freebieView = (doc) => ({ restaurantId: doc?.restaurantId, isActive: doc ? doc.isActive !== false : false, tiers: doc?.tiers || [] });
    const getFreebie = async (rid) => ({ offer: freebieView(await getFreebieOffer(oid(rid))) });
    const putFreebie = async (rid, body) => {
        const norm = normalizeFreebieTiersInput(body);
        if (norm) {
            await assertOwnDishes(rid, norm.tiers.map((t) => t.rewardItemId));
            const addonIds = [...new Set(norm.tiers.map((t) => t.rewardAddonId).filter(Boolean).map(String))];
            if (addonIds.length) {
                if (addonIds.some((x) => !isObjectId(x))) throw ApiError.badRequest('One or more add-ons are not valid');
                if ((await QCAddon.countDocuments({ _id: { $in: addonIds }, restaurantId: oid(rid), isDeleted: { $ne: true } })) !== addonIds.length) throw ApiError.badRequest('You can only use your own add-ons');
            }
        }
        const isActive = typeof body?.isActive === 'boolean' ? body.isActive : undefined;
        if (!norm && isActive === undefined) throw ApiError.badRequest('Nothing to update');
        if (isActive === true && !norm?.tiers?.length && !(await getFreebieOffer(oid(rid)))?.tiers?.length) throw ApiError.badRequest('Set up a free-item offer first, then switch it on');
        return { offer: freebieView(await saveFreebieOffer(oid(rid), { tiers: norm?.tiers, isActive, updatedByRole: 'RESTAURANT' })) };
    };

    return { listCoupons, createCoupon, setCouponStatus, deleteCoupon, getBogo, putBogo, getFreebie, putFreebie };
};
