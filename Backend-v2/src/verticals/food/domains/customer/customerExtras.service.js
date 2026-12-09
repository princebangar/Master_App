import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { getSummary, listMoves, sumMoves } from '../../../../core/wallet/customerWallet.js';
import { get as getSetting } from '../../../../core/settings/resolver.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { SafetyReport } from '../admin/engage.models.js';
import { FoodFeeSettings } from '../admin/feeSettings.model.js';
import { CASHBACK_OFF, publicCashbackSettings } from '../admin/cashback.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodReferralLog, referralSettings } from './referral.js';

/**
 * The customer's smaller screens: referrals, cashback and refund history, safety reports, the cart snapshot, and the
 * fee figures the cart needs before checkout. Everything is scoped to the signed-in customer from the token.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const pageOf = (q = {}, def = 20, max = 100) => {
    const page = Math.max(1, Math.floor(Number(q.page)) || 1);
    const limit = Math.min(max, Math.max(1, Math.floor(Number(q.limit)) || def));
    return { page, limit, skip: (page - 1) * limit };
};
const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(r.error.issues[0]?.message || 'Invalid input');
    return r.data;
};
const maskPhone = (p) => {
    const s = String(p || '');
    return s ? `${s.slice(0, Math.min(3, s.length))}${'*'.repeat(Math.max(s.length - 5, 0))}${s.slice(-2)}` : '';
};

// ---------------------------------------------------------------------------------------------------------- cashback
/** Cashback rules: the admin's live Cashback offer (admin/cashback.js), or "off". */
export const CASHBACK_DEFAULTS = CASHBACK_OFF;
export const cashbackSettings = () => publicCashbackSettings();

// ---------------------------------------------------------------------------------------------------------- fees
/**
 * What the cart needs to decide whether to offer cash on delivery:
 *   codOrderLimit          the admin's ceiling for a cash order (absent when there is none)
 *   maxAvailableCashLimit  the most cash any online rider can still take (absent when riders have no cash limit)
 * A key is left OUT rather than sent as null: the cart compares `total > value`, and null would switch cash off.
 */
export const publicFeeSettings = async ({ Partner = FoodDeliveryPartner } = {}) => {
    const fee = await FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).select('codOrderLimit freeDeliveryRule').lean();
    const out = {};
    if (Number(fee?.codOrderLimit) > 0) out.codOrderLimit = Number(fee.codOrderLimit);
    // The admin's free-delivery rule, only when it is switched on (the apps show "add Rs X for free delivery" from it).
    const rule = fee?.freeDeliveryRule;
    if (rule?.isEnabled === true && Number(rule.minOrderAmount) > 0) out.freeDelivery = { minOrderAmount: Number(rule.minOrderAmount), maxDistanceKm: Number(rule.maxDistanceKm) > 0 ? Number(rule.maxDistanceKm) : null };

    let limit = 0;
    try { limit = Number((await getSetting('finance.cashLimit', { vertical: 'food' })).value) || 0; } catch { limit = 0; }
    if (limit > 0) {
        // The rider holding the least cash decides the most a new cash order can be.
        const least = await Partner.find({ isOnline: true, status: 'approved', deletedAt: null }).select('cashInHand').sort({ cashInHand: 1 }).limit(1).lean();
        if (least.length) out.maxAvailableCashLimit = Math.max(0, round2(limit - (Number(least[0].cashInHand) || 0)));
        else if (out.codOrderLimit !== undefined) out.maxAvailableCashLimit = out.codOrderLimit; // nobody online: the admin ceiling
    }
    return out;
};

export const createCustomerExtras = ({ Order = FoodOrder, Restaurant = FoodRestaurant, support = null, now = () => new Date() } = {}) => {
    // ------------------------------------------------------------------------------------------------------ referrals
    const referralBase = async (userId) => {
        const [me, wallet, s] = await Promise.all([
            Customer.findById(oid(userId)).select('referralCount referralCode').lean(),
            getSummary(userId),
            referralSettings(),
        ]);
        return {
            referralCode: me?.referralCode || '',
            referralCount: Number(me?.referralCount) || 0,
            totalReferralEarnings: Number(wallet?.referralEarnings) || 0,
            rewardAmount: Math.max(0, Number(s.referralRewardUser) || 0),
            friendRewardAmount: Math.max(0, Number(s.referralRewardFriend) || 0),
        };
    };
    const referralStats = async (userId) => ({ stats: await referralBase(userId) });

    const referralDetails = async (userId) => {
        const [base, logs] = await Promise.all([
            referralBase(userId),
            FoodReferralLog.find({ referrerId: oid(userId), role: 'USER' }).sort({ createdAt: -1 }).limit(100).lean(),
        ]);
        const referees = logs.length ? await Customer.find({ _id: { $in: logs.map((l) => l.refereeId) } }).select('name phone profileImage').lean() : [];
        const by = new Map(referees.map((r) => [String(r._id), r]));
        const invitedFriends = logs.map((l) => {
            const r = by.get(String(l.refereeId));
            return {
                id: String(l._id), refereeId: String(l.refereeId), name: String(r?.name || '').trim() || 'Friend', phone: maskPhone(r?.phone),
                profileImage: r?.profileImage || '', status: l.status, reason: l.reason || '', rewardAmount: Number(l.rewardAmount) || 0,
                earnedAmount: l.status === 'credited' ? Number(l.rewardAmount) || 0 : 0, invitedAt: l.createdAt,
            };
        });
        const count = (s) => invitedFriends.filter((f) => f.status === s).length;
        return { stats: { ...base, totalInvited: invitedFriends.length, creditedCount: count('credited'), pendingCount: count('pending'), rejectedCount: count('rejected') }, invitedFriends };
    };

    // ------------------------------------------------------------------------------------------------------ cashback / refunds
    const cashbackHistory = async (userId, query) => {
        const { page, limit, skip } = pageOf(query);
        const cashback = { 'metadata.source': 'cashback' };
        const [{ rows, total }, totalEarned] = await Promise.all([listMoves(userId, { skip, limit, filter: cashback }), sumMoves(userId, cashback)]);
        const items = rows.map((t) => ({
            id: String(t._id), amount: Number(t.amount) || 0, description: t.description || '', orderId: t.metadata?.orderId || null,
            orderDisplayId: t.metadata?.orderDisplayId || null, status: t.status || 'Completed', date: t.createdAt, createdAt: t.createdAt,
        }));
        return {
            totalEarned: round2(totalEarned), items, settings: await cashbackSettings(),
            pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        };
    };

    /** Every refund the customer has: card/UPI refunds off the order's payment record, plus refunds credited to the wallet. */
    const refundHistory = async (userId, query) => {
        const { page, limit, skip } = pageOf(query);
        const uid = oid(userId);
        const { rows } = await listMoves(uid, { limit: 500, filter: { type: 'refund', 'metadata.orderId': { $exists: true, $ne: null } } });
        const walletRows = rows.filter((t) => mongoose.Types.ObjectId.isValid(String(t.metadata.orderId)));
        const walletByOrder = new Map();
        for (const t of walletRows) walletByOrder.set(String(t.metadata.orderId), round2((walletByOrder.get(String(t.metadata.orderId)) || 0) + (Number(t.amount) || 0)));
        const filter = {
            userId: uid,
            $or: [
                { 'payment.refund.status': { $in: ['pending', 'processed', 'failed'] } },
                { 'payment.status': 'refunded' },
                ...(walletByOrder.size ? [{ _id: { $in: [...walletByOrder.keys()].map(oid) } }] : []),
            ],
        };
        const [docs, total, sums] = await Promise.all([
            Order.find(filter).select('order_id pricing payment orderStatus cancellationReason cancelledBy updatedAt createdAt restaurantId').populate('restaurantId', 'restaurantName profileImage')
                .sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
            Order.countDocuments(filter),
            Order.find(filter).select('payment').lean(),
        ]);
        const view = (o) => {
            const r = o.payment?.refund || {};
            const toWallet = walletByOrder.get(String(o._id)) || 0;
            const hasGateway = r.status && r.status !== 'none';
            const status = hasGateway ? r.status : (toWallet > 0 || o.payment?.status === 'refunded' ? 'processed' : 'pending');
            return {
                orderId: String(o._id), orderDisplayId: o.order_id || String(o._id), restaurantName: o.restaurantId?.restaurantName || '',
                amount: round2((Number(r.amount) || 0) + toWallet), status, method: o.payment?.method || '', refundId: r.refundId || '',
                reason: o.cancellationReason || '', creditedToWallet: toWallet > 0, processedAt: r.processedAt || null,
                orderStatus: o.orderStatus, createdAt: o.createdAt, updatedAt: o.updatedAt,
            };
        };
        const refunds = docs.map(view);
        const totalRefunded = round2(sums.map(view).filter((x) => x.status === 'processed').reduce((s, x) => s + x.amount, 0));
        return { totalRefunded, refunds, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    };

    // ------------------------------------------------------------------------------------------------------ safety reports
    // The app shows unread / read / resolved; the admin triages open / in_progress / resolved. Same report, two vocabularies.
    const APP_STATUS = { open: 'unread', in_progress: 'read', resolved: 'resolved' };
    const MAX_OPEN_REPORTS = 10;
    const reportView = (x) => ({
        _id: x._id, id: String(x._id), message: x.description, description: x.description, category: x.category, orderRef: x.orderRef || '',
        status: APP_STATUS[x.status] || 'unread', adminStatus: x.status, priority: x.priority, createdAt: x.createdAt, updatedAt: x.updatedAt,
    });
    const reportBody = z.object({
        message: z.string({ required_error: 'Describe what happened' }).trim().min(10, 'Please describe what happened in a few words').max(2000, 'Keep it under 2000 characters'),
        category: z.string().trim().max(40).optional(),
        orderRef: z.string().trim().max(60).optional(),
        latitude: z.coerce.number().finite().min(-90).max(90).optional(),
        longitude: z.coerce.number().finite().min(-180).max(180).optional(),
    });
    const createSafetyReport = async (userId, body) => {
        const b = parse(reportBody, typeof body === 'string' ? { message: body } : body);
        const uid = oid(userId);
        // Same text twice within a minute is one report (a double tap or a retry).
        const dup = await SafetyReport.findOne({ reporterType: 'USER', reporterId: uid, description: b.message, createdAt: { $gte: new Date(now().getTime() - 60_000) } }).lean();
        if (dup) return { report: reportView(dup), duplicate: true };
        if ((await SafetyReport.countDocuments({ reporterType: 'USER', reporterId: uid, status: { $ne: 'resolved' } })) >= MAX_OPEN_REPORTS) {
            throw ApiError.tooMany('You already have several open reports. Our team will contact you soon.');
        }
        const hasPoint = b.latitude !== undefined && b.longitude !== undefined;
        const x = await SafetyReport.create({
            reporterType: 'USER', reporterId: uid, description: b.message, category: b.category || 'other', orderRef: b.orderRef || '',
            priority: 'medium', status: 'open', ...(hasPoint ? { location: { type: 'Point', coordinates: [b.longitude, b.latitude] } } : {}),
        });
        return { report: reportView(x.toObject()), duplicate: false };
    };
    const listSafetyReports = async (userId, query) => {
        const { page, limit, skip } = pageOf(query);
        const f = { reporterType: 'USER', reporterId: oid(userId) };
        const [rows, total] = await Promise.all([SafetyReport.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), SafetyReport.countDocuments(f)]);
        return { safetyEmergencies: rows.map(reportView), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } };
    };

    // ------------------------------------------------------------------------------------------------------ cart snapshot
    const money = z.coerce.number().finite().min(0).max(1_000_000).catch(0);
    const itemSchema = z.object({
        lineItemId: z.coerce.string().max(100).catch(''), itemId: z.coerce.string().max(100).catch(''), id: z.coerce.string().max(100).optional().catch(undefined),
        name: z.coerce.string().trim().max(200).catch(''), price: money, quantity: z.coerce.number().int().min(0).max(999).catch(0),
        variantId: z.coerce.string().max(100).catch(''), variantName: z.coerce.string().max(120).catch(''), variantPrice: money, otherPrice: money,
        image: z.coerce.string().max(500).catch(''), imageUrl: z.coerce.string().max(500).optional().catch(undefined), foodType: z.coerce.string().max(20).catch(''),
        isVeg: z.boolean().optional().catch(undefined), restaurantId: z.coerce.string().max(30).optional().catch(undefined),
        restaurant: z.coerce.string().max(200).optional().catch(undefined), restaurantName: z.coerce.string().max(200).optional().catch(undefined),
    }).passthrough();
    const cartBody = z.object({
        items: z.array(z.unknown()).max(200, 'A cart can hold at most 200 lines').default([]),
        restaurantId: z.coerce.string().max(30).optional(), restaurantName: z.coerce.string().max(200).optional(),
        pricing: z.record(z.unknown()).nullable().optional(),
    });
    const PRICING_NUMS = ['subtotal', 'tax', 'packagingFee', 'deliveryFee', 'platformFee', 'quickDeliveryFee', 'discount', 'total', 'savings'];
    const carts = () => mongoose.connection.collection('food_user_carts');

    /**
     * Cross-device continuity only: checkout prices the cart it is sent, never this snapshot, so a stale or bad sync
     * cannot change what anyone pays. Lines without a name or with quantity 0 are dropped; an empty cart clears it.
     */
    const syncCart = async (userId, body) => {
        const b = parse(cartBody, body);
        const parsed = b.items.map((raw) => itemSchema.safeParse(raw)).filter((r) => r.success).map((r) => r.data);
        const first = parsed[0] || {};
        const items = parsed.filter((i) => i.name && i.quantity > 0).map((i) => ({
            lineItemId: i.lineItemId || '', itemId: i.itemId || i.id || '', name: i.name, price: i.price, quantity: i.quantity,
            variantId: i.variantId || '', variantName: i.variantName || '', variantPrice: i.variantPrice || i.price, otherPrice: i.otherPrice || 0,
            image: i.image || i.imageUrl || '', foodType: i.foodType || '', isVeg: i.isVeg === true || String(i.foodType || '').toLowerCase() === 'veg',
        }));
        const uid = oid(userId);
        if (!items.length) {
            await carts().deleteOne({ userId: uid });
            return { synced: true, itemCount: 0 };
        }
        const restaurantId = String(first.restaurantId || b.restaurantId || '');
        const restaurantName = String(first.restaurant || first.restaurantName || b.restaurantName || '');
        const itemCount = items.reduce((s, i) => s + i.quantity, 0);
        const subtotal = round2(items.reduce((s, i) => s + (i.variantPrice || i.price) * i.quantity, 0));
        let pricing = null;
        if (b.pricing && typeof b.pricing === 'object') {
            pricing = Object.fromEntries(PRICING_NUMS.map((k) => [k, Math.max(0, Number(b.pricing[k]) || 0)]));
            pricing.deliveryMode = b.pricing.deliveryMode === 'quick' ? 'quick' : 'basic';
            pricing.couponCode = String(b.pricing.couponCode || b.pricing.appliedCoupon?.code || '').trim().slice(0, 40);
        }
        const at = now();
        await carts().updateOne(
            { userId: uid },
            { $set: { restaurantId, restaurantName, items, itemCount, subtotal, pricing, updatedAt: at }, $setOnInsert: { userId: uid, createdAt: at } },
            { upsert: true },
        );
        return { synced: true, itemCount };
    };
    const getCart = async (userId) => {
        const c = await carts().findOne({ userId: oid(userId) }, { projection: { _id: 0, userId: 0 } });
        return { cart: c || { restaurantId: '', restaurantName: '', items: [], itemCount: 0, subtotal: 0, pricing: null } };
    };

    // ------------------------------------------------------------------------------------------------------ support tickets
    // The customer app's form: { type: order|restaurant|other, orderId?, restaurantId?, issueType, description? }. The ticket is
    // the shared support ticket the admin's Support screen reads; `type` is kept as its category.
    const TYPE_LABEL = { order: 'Order issue', restaurant: 'Restaurant issue', other: 'Other' };
    const ticketBody = z.object({
        type: z.enum(['order', 'restaurant', 'other'], { errorMap: () => ({ message: 'Invalid ticket type' }) }),
        issueType: z.string({ required_error: 'issueType required' }).trim().min(1, 'issueType required').max(120),
        description: z.string().trim().max(4000).optional().default(''),
        orderId: z.string().trim().max(40).optional(),
        restaurantId: z.string().trim().max(40).optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    });
    const ticketView = (t) => ({ ...t, type: t.category, issueType: t.issueType });
    const createTicket = async (userId, body) => {
        if (!support) throw new Error('support service not configured');
        const b = parse(ticketBody, body);
        let orderRef = '';
        if (b.type === 'order') {
            if (!b.orderId || !mongoose.Types.ObjectId.isValid(b.orderId)) throw ApiError.badRequest('orderId required');
            // Only the customer's own order: someone else's id is "not found", never a ticket about it.
            const o = await Order.findOne({ _id: oid(b.orderId), userId: oid(userId) }).select('order_id').lean();
            if (!o) throw ApiError.notFound('Order not found');
            orderRef = o.order_id || String(o._id);
        }
        let restaurantName = '';
        if (b.type === 'restaurant') {
            if (!b.restaurantId || !mongoose.Types.ObjectId.isValid(b.restaurantId)) throw ApiError.badRequest('restaurantId required');
            const r = await Restaurant.findOne({ _id: oid(b.restaurantId), deletedAt: null }).select('restaurantName').lean();
            if (!r) throw ApiError.notFound('Restaurant not found');
            restaurantName = r.restaurantName || '';
        }
        // The app lets a customer pick an issue without typing more; the ticket still needs a readable description.
        const lead = [TYPE_LABEL[b.type], b.issueType, restaurantName].filter(Boolean).join(' - ');
        const description = b.description.length >= 10 ? b.description : `${lead}${b.description ? `: ${b.description}` : ''}`;
        const subject = b.type === 'other' ? b.issueType : `${TYPE_LABEL[b.type]}: ${b.issueType}`;
        const r = await support.create({ role: 'USER', userId }, { subject, description, issueType: b.issueType, category: b.type, orderRef, priority: b.priority });
        return { ticket: ticketView(r.ticket), duplicate: r.duplicate };
    };
    const listTickets = async (userId, query) => {
        if (!support) throw new Error('support service not configured');
        const r = await support.list({ role: 'USER', userId }, query);
        return { tickets: r.tickets.map(ticketView), total: r.meta.total, page: r.meta.page, limit: r.meta.limit, meta: r.meta };
    };

    return { referralStats, referralDetails, cashbackHistory, refundHistory, createSafetyReport, listSafetyReports, syncCart, getCart, createTicket, listTickets };
};
