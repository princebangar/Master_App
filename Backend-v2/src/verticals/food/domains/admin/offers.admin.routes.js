import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodOffer } from '../offers/offers.models.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

const num = (min, max) => z.coerce.number().finite().min(min).max(max);
const couponBody = z.object({
    couponCode: z.string().trim().min(3).max(24).regex(/^[A-Za-z0-9_-]+$/, 'Use letters, numbers, - or _ only'),
    discountType: z.enum(['percentage', 'flat-price']).default('percentage'),
    discountValue: num(0.01, 1_000_000),
    customerScope: z.enum(['all', 'first-time']).default('all'),
    restaurantScope: z.enum(['all', 'selected']).default('all'),
    restaurantId: z.string().refine(isId, 'Invalid restaurant id').optional(),
    minOrderValue: num(0, 1_000_000).optional(), maxDiscount: num(0, 1_000_000).optional(),
    usageLimit: num(0, 10_000_000).optional(), perUserLimit: num(0, 1000).optional(),
    startDate: z.coerce.date().optional(), endDate: z.coerce.date().optional(),
    isFirstOrderOnly: z.boolean().optional(), status: z.enum(['active', 'paused', 'inactive']).optional(), showInCart: z.boolean().optional(),
}).superRefine((b, ctx) => {
    if (b.discountType === 'percentage' && b.discountValue > 100) ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'A percentage cannot be more than 100' });
    if (b.restaurantScope === 'selected' && !b.restaurantId) ctx.addIssue({ code: 'custom', path: ['restaurantId'], message: 'Pick the restaurant' });
    if (b.startDate && b.endDate && b.endDate <= b.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date must be after the start date' });
});

/**
 * Coupons ("deals"): create, list, pause/resume, show in cart, delete. A percentage over 100, a missing restaurant for a
 * restaurant-only coupon, a reversed date range, or a code that exists are all refused. Codes are upper-cased by the model.
 */
export const createOffersAdminRouter = () => {
    const r = express.Router();
    // The panel says /deals (ad blockers kill XHRs whose path contains "offers"); the old API said /offers. Both reach the same handlers.
    const DEALS = ['/deals', '/offers'];
    const DEALS_ID = (tail = '') => DEALS.map((b) => `${b}/:id${tail}`);

    const row = (o, names) => ({
        ...o, id: String(o._id), offerId: String(o._id), dishId: String(o._id), showInCart: o.showInCart !== false,
        restaurantName: o.restaurantId ? names.get(String(o.restaurantId)) || '' : 'All restaurants',
        isExpired: Boolean(o.endDate && new Date(o.endDate) < new Date()),
    });

    r.get(DEALS, need('promotions'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 500 });
        const filter = {};
        const st = qs(req.query, 'status', 10);
        if (['active', 'paused', 'inactive'].includes(st)) filter.status = st;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.couponCode = search;
        const rid = qs(req.query, 'restaurantId', 24);
        if (isId(rid)) filter.restaurantId = oid(rid);
        const [rows, total] = await Promise.all([FoodOffer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), FoodOffer.countDocuments(filter)]);
        const names = new Map((await FoodRestaurant.find({ _id: { $in: rows.map((x) => x.restaurantId).filter(Boolean) } }).select('restaurantName').lean()).map((x) => [String(x._id), x.restaurantName]));
        ok(res, { offers: rows.map((o) => row(o, names)), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    r.post(DEALS, need('promotions', 'write'), asyncHandler(async (req, res) => {
        const b = parse(couponBody, req.body);
        if (b.restaurantScope === 'selected' && !(await FoodRestaurant.exists({ _id: b.restaurantId }))) throw ApiError.badRequest('Restaurant not found');
        let o;
        try { o = await FoodOffer.create({ ...b, restaurantId: b.restaurantScope === 'selected' ? b.restaurantId : undefined, createdByRole: 'ADMIN', usedCount: 0 }); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A coupon with this code already exists');
            throw err;
        }
        await recordAudit(req, 'offer.create', { entity: 'offer', entityId: o._id, after: { code: o.couponCode, type: o.discountType, value: o.discountValue } });
        ok(res, { offer: row(o.toObject(), new Map()) }, 'Coupon created', 201);
    }));

    r.patch(DEALS_ID('/cart-visibility'), need('promotions', 'write'), asyncHandler(async (req, res) => {
        const { showInCart } = parse(z.object({ showInCart: z.boolean(), itemId: z.string().max(40).optional() }), req.body);
        const id = oid(req.params.id, 'offer id');
        const o = await FoodOffer.findByIdAndUpdate(id, { $set: { showInCart } }, { new: true }).lean();
        if (!o) throw ApiError.notFound('Coupon not found');
        await recordAudit(req, 'offer.cart_visibility', { entity: 'offer', entityId: id, after: { showInCart } });
        ok(res, { offer: row(o, new Map()) }, 'Updated');
    }));

    r.patch(DEALS_ID('/status'), need('promotions', 'write'), asyncHandler(async (req, res) => {
        const { status } = parse(z.object({ status: z.enum(['active', 'paused', 'inactive']) }), req.body);
        const id = oid(req.params.id, 'offer id');
        const before = await FoodOffer.findById(id).select('status').lean();
        if (!before) throw ApiError.notFound('Coupon not found');
        if (before.status === status) return ok(res, { changed: false }, 'No change');
        const o = await FoodOffer.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean();
        await recordAudit(req, 'offer.set_status', { entity: 'offer', entityId: id, before: { status: before.status }, after: { status } });
        ok(res, { offer: row(o, new Map()), changed: true }, 'Updated');
    }));

    r.delete(DEALS_ID(''), need('promotions', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'offer id');
        const o = await FoodOffer.findByIdAndDelete(id).lean();
        if (!o) throw ApiError.notFound('Coupon not found');
        await recordAudit(req, 'offer.delete', { entity: 'offer', entityId: id, before: { code: o.couponCode, usedCount: o.usedCount } });
        ok(res, null, 'Coupon deleted');
    }));

    return r;
};
