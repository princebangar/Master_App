import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { round2 } from '../../../../core/pricing/money.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ACTORS, ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { transitionOrder } from '../../../../engines/commerce/orders/transition.js';
import { FoodDeliveryPartner } from './deliveryPartner.model.js';
import { createSettlementService } from '../orders/settlement.service.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { images as defaultImages } from '../partner/images.js';
import { createRiderIncentives } from '../rider/riderIncentives.js';
import { createEarningAddons } from './earningAddons.service.js';
import { createOrderRoute } from '../orders/orderRoute.js';
import { announceDropOtp } from './dispatchEvents.js';
import { verifyPickupInput, markVerified } from '../../../../core/orders/pickupVerification.js';
import { saveRiderPosition } from '../../../../core/tracking/riderPosition.js';
import { config } from '../../../../platform/config/env.js';

/**
 * What a rider does with an order they hold: arrive, pick up, arrive, hand over with the customer's code, and collect
 * cash. Every move is a `transitionOrder` scoped to THIS rider's accepted order, so a rider can only ever touch their
 * own order, in the right order, once.
 *
 * Delivered needs the customer's 4-digit code (checked in constant time, locked after 5 wrong tries). A cash order is
 * collected before it completes; the cash joins the rider's cash-in-hand until handed in.
 */
const MAX_OTP_ATTEMPTS = 5;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const mine = (partnerId) => ({ 'dispatch.deliveryPartnerId': oid(partnerId), 'dispatch.status': 'accepted' });
const SAFE_EQ = (a, b) => {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const LIVE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const BILL_IMAGE_BYTES = 8 * 1024 * 1024;

export const createRiderOrders = ({
    Order = FoodOrder, Partner = FoodDeliveryPartner, settlement = createSettlementService({ Order }), now = () => new Date(),
    storage = fileStorage, images = defaultImages, Users = Customer, incentives = createRiderIncentives({ Order, now }), earningAddons = createEarningAddons({ Order, now }), routes = createOrderRoute(),
} = {}) => {
    const actor = (partnerId) => ({ role: ACTORS.DELIVERY_PARTNER, id: String(partnerId) });

    const load = async (partnerId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw ApiError.badRequest('Invalid order id');
        const o = await Order.findOne({ _id: oid(orderId), ...mine(partnerId) }).select('+deliveryOtp').populate('restaurantId', 'restaurantName location profileImage addressLine1 area city ownerPhone').lean();
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };

    const reachedPickup = (partnerId, orderId) => transitionOrder(Order, {
        orderId, to: ORDER_STATUS.REACHED_PICKUP, actor: actor(partnerId), scope: mine(partnerId),
        set: { 'deliveryState.currentPhase': 'at_pickup', 'deliveryState.reachedPickupAt': now() },
    });

    const confirmPickup = async (partnerId, orderId, { confirmedOrderId, latitude, longitude, billImageUrl, pickupOtp, pickupQr } = {}) => {
        const o = await load(partnerId, orderId);
        // Already picked up (a double tap, or a retry after a dropped answer): nothing to verify twice and nothing to record twice.
        if (o.orderStatus === ORDER_STATUS.PICKED_UP) return { order: o, changed: false, from: ORDER_STATUS.PICKED_UP };
        // The photo link the app got from /bill-photo or /uploads/image. Only a link this server issued is kept.
        const bill = billImageUrl ? await images.one({ ref: billImageUrl, visibility: 'public', current: [o.deliveryState?.billImageUrl].filter(Boolean) }) : '';
        let verified = null;
        if (o.pickupVerification?.method) {
            // This order was placed with a pickup method (OTP, QR, photo or a plain confirm): check what the rider sent against THAT method.
            const withSecrets = await Order.findById(o._id).select('+pickupOtp +pickupToken').lean();
            verified = await verifyPickupInput({ order: withSecrets, partnerId, vertical: 'food', input: { pickupOtp, pickupQr }, proofKey: bill, Order, now: now() });
        } else if (confirmedOrderId != null && String(confirmedOrderId).trim() !== '') {
            // Orders placed before a method was configured: the rider reads the order number off the bill; it must be this order's.
            const want = String(o.order_id || '');
            const given = String(confirmedOrderId).trim();
            if (given !== want && given !== want.split('-').pop()) throw ApiError.badRequest('That order number does not match this order.', { code: 'ORDER_NUMBER_MISMATCH' });
        }
        const set = { 'deliveryState.currentPhase': 'en_route_to_delivery', 'deliveryState.pickedUpAt': now() };
        if (bill) set['deliveryState.billImageUrl'] = bill;
        if (Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude)) && latitude !== null && longitude !== null) {
            set.lastRiderLocation = { type: 'Point', coordinates: [Number(longitude), Number(latitude)] };
        }
        // The order only becomes "picked up" here, after the check above passed, and in one conditional update.
        const r = await transitionOrder(Order, { orderId, to: ORDER_STATUS.PICKED_UP, actor: actor(partnerId), scope: mine(partnerId), set });
        if (verified && r.changed) await markVerified({ Order, order: o, partnerId, vertical: 'food', method: verified.method, proofKey: verified.proofKey, now: now() });
        return r;
    };

    const reachedDrop = async (partnerId, orderId) => {
        const r = await transitionOrder(Order, {
            orderId, to: ORDER_STATUS.REACHED_DROP, actor: actor(partnerId), scope: mine(partnerId),
            set: { 'deliveryState.currentPhase': 'at_drop', 'deliveryState.reachedDropAt': now() },
        });
        if (r.changed) await announceDropOtp(Order, r.order); // the customer's app shows the code the rider must ask for
        return r;
    };

    const verifyDropOtp = async (partnerId, orderId, otp) => {
        const o = await load(partnerId, orderId);
        if (![ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP].includes(o.orderStatus)) {
            throw ApiError.conflict('The order has not been picked up yet.', { code: 'ILLEGAL_TRANSITION' });
        }
        if (o.deliveryVerification?.dropOtp?.verified) return { verified: true };
        if (!config.otp?.relaxedLimits && (o.deliveryVerification?.dropOtp?.attempts || 0) >= MAX_OTP_ATTEMPTS) {
            throw ApiError.tooMany('Too many wrong codes. Please contact support.', { code: 'OTP_LOCKED' });
        }
        if (!/^\d{4}$/.test(String(otp ?? '')) || !o.deliveryOtp || !SAFE_EQ(otp, o.deliveryOtp)) {
            await Order.updateOne({ _id: o._id }, { $inc: { 'deliveryVerification.dropOtp.attempts': 1 } });
            throw ApiError.badRequest('Incorrect code', { code: 'WRONG_OTP' });
        }
        await Order.updateOne({ _id: o._id }, { $set: { 'deliveryVerification.dropOtp.verified': true } });
        return { verified: true };
    };

    /** Cash on delivery collected. Once: the cash-in-hand only grows when the order really flips to paid. */
    const collectCash = async (partnerId, orderId) => {
        const o = await load(partnerId, orderId);
        if (o.payment?.method !== 'cash') throw ApiError.badRequest('This order is not cash on delivery.');
        if (![ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP].includes(o.orderStatus)) throw ApiError.conflict('Collect cash after pickup.', { code: 'ILLEGAL_TRANSITION' });
        const flipped = await Order.updateOne({ _id: o._id, ...mine(partnerId), 'payment.method': 'cash', 'payment.status': 'cod_pending' }, { $set: { 'payment.status': 'paid', 'payment.amountDue': 0 } });
        if (flipped.modifiedCount) await Partner.updateOne({ _id: oid(partnerId) }, { $inc: { cashInHand: round2(o.pricing.total) } });
        return { collected: Boolean(flipped.modifiedCount), amount: round2(o.pricing.total) };
    };

    const complete = async (partnerId, orderId, body = {}) => {
        const o = await load(partnerId, orderId);
        if (o.payment?.method === 'cash' && o.payment.status === 'cod_pending') await collectCash(partnerId, orderId);
        const set = { 'deliveryState.currentPhase': 'completed', 'deliveryState.deliveredAt': now(), deliveryOtp: '' };
        const rating = Number(body?.rating);
        if (Number.isInteger(rating) && rating >= 1 && rating <= 5) set['ratings.customer'] = { rating, comment: String(body.review || '').slice(0, 500), ratedAt: now() };
        const r = await transitionOrder(Order, {
            orderId, to: ORDER_STATUS.DELIVERED, actor: actor(partnerId), scope: mine(partnerId),
            require: { 'deliveryVerification.dropOtp.verified': true }, set,
        });
        if (r.changed) {
            await settlement.settleOrder(r.order._id).catch((e) => logger.error(`settlement failed for ${r.order._id}: ${e.message}`));
            // Incentive tiers this delivery unlocked are paid now; a failure is logged and healed by the next delivery.
            await incentives.onCompleted(partnerId, { zoneId: r.order.zoneId || null }).catch((e) => logger.warn(`incentive check failed for ${partnerId}: ${e.message}`));
            // An earning add-on target this delivery reached is recorded for the admin to credit.
            await earningAddons.check(String(partnerId)).catch((e) => logger.warn(`earning add-on check failed for ${partnerId}: ${e.message}`));
        }
        return { ...r, order: await Order.findById(r.order._id).lean() };
    };

    /**
     * GET /orders/:id/route: the rider's leg (one implementation with the customer's tracking map, orders/orderRoute.js).
     * Origin: the position the app sends (?lat=&lng=), else the last ping on the order, else the rider's own last ping.
     * Only the rider who holds (or held) the order; anyone else gets 404.
     */
    const validPoint = (lat, lng) => {
        if ([lat, lng].some((v) => v === undefined || v === null || v === '')) return null;
        return routes.pointOf({ coordinates: [Number(lng), Number(lat)] });
    };
    const route = async (partnerId, orderId, { lat, lng, target } = {}) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw ApiError.notFound('Order not found');
        const o = await Order.findOne({ _id: oid(orderId), 'dispatch.deliveryPartnerId': oid(partnerId) })
            .select('orderStatus deliveryState.currentPhase deliveryAddress lastRiderLocation restaurantId')
            .populate('restaurantId', 'location').lean();
        if (!o) throw ApiError.notFound('Order not found');
        const origin = validPoint(lat, lng) || routes.pointOf(o.lastRiderLocation)
            || routes.pointOf((await Partner.findById(oid(partnerId)).select('location').lean())?.location);
        return routes.routeFor({ order: o, origin, target });
    };

    /**
     * The restaurant's bill, photographed at pickup: a multipart file (`file`, `bill`, `billImage` or `image`) or JSON
     * `{ base64 }`. Only the rider holding the order, only while it is live. Stored on the order and returned as { url },
     * which the app may also send to confirm-pickup as `billImageUrl`.
     */
    const billPhoto = async (partnerId, orderId, { files = [], body = {} } = {}) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw ApiError.badRequest('Invalid order id');
        const o = await Order.findOne({ _id: oid(orderId), ...mine(partnerId) }).select('orderStatus').lean();
        if (!o) throw ApiError.notFound('Order not found');
        if (!LIVE.includes(o.orderStatus)) throw ApiError.conflict('This order is already finished.', { code: 'ORDER_CLOSED' });
        let buffer = (files.find((f) => ['file', 'bill', 'billImage', 'billPhoto', 'image'].includes(f.field)) || files[0])?.buffer;
        if (!buffer && typeof body?.base64 === 'string' && body.base64) {
            const b64 = body.base64.replace(/^data:[^,]*,/, '');
            if (b64.length > Math.ceil(BILL_IMAGE_BYTES / 3) * 4 + 4) throw ApiError.badRequest('The bill photo must be an image up to 8 MB');
            buffer = Buffer.from(b64, 'base64');
        }
        if (!buffer?.length) throw ApiError.badRequest('Attach the bill photo');
        if (buffer.length > BILL_IMAGE_BYTES) throw ApiError.badRequest('The bill photo must be an image up to 8 MB');
        const stored = await storage.put({ buffer, folder: 'pickup-bills', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp'] });
        const url = stored.url || storage.publicUrl(stored.key);
        const r = await Order.updateOne({ _id: o._id, ...mine(partnerId), orderStatus: { $in: LIVE } }, { $set: { 'deliveryState.billImageUrl': url } });
        if (!r.matchedCount) throw ApiError.conflict('This order changed while the photo was uploading.', { code: 'ORDER_CHANGED' });
        return { url, billImageUrl: url };
    };

    /**
     * The rider rates the customer: once per order, only a delivered order the rider delivered. The order row is the
     * once-only guard (written only while no customer rating exists); the customer's average moves in the same breath.
     */
    const rateCustomer = async (partnerId, orderId, body = {}) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw ApiError.badRequest('Invalid order id');
        const rating = body?.rating;
        if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) throw ApiError.badRequest('Rating must be a whole number from 1 to 5');
        if (body?.comment !== undefined && typeof body.comment !== 'string') throw ApiError.badRequest('Comment must be text');
        const comment = String(body?.comment ?? body?.review ?? '').trim().slice(0, 500);
        const at = now();
        const o = await Order.findOneAndUpdate(
            { _id: oid(orderId), 'dispatch.deliveryPartnerId': oid(partnerId), orderStatus: ORDER_STATUS.DELIVERED, 'ratings.customer.rating': { $exists: false } },
            { $set: { 'ratings.customer': { rating, comment, ratedAt: at } } },
            { new: true },
        ).select('order_id userId ratings.customer').lean();
        if (!o) {
            const cur = await Order.findOne({ _id: oid(orderId), 'dispatch.deliveryPartnerId': oid(partnerId) }).select('orderStatus ratings.customer').lean();
            if (!cur) throw ApiError.notFound('Order not found');
            if (cur.orderStatus !== ORDER_STATUS.DELIVERED) throw ApiError.conflict('You can rate the customer only after delivery.', { code: 'NOT_DELIVERED' });
            throw ApiError.conflict('You have already rated this customer.', { code: 'ALREADY_RATED' });
        }
        if (o.userId) {
            // Running average, one atomic update (the expressions read the values before this update).
            await Users.collection.updateOne({ _id: o.userId }, [{
                $set: {
                    rating: { $round: [{ $divide: [{ $add: [{ $multiply: [{ $ifNull: ['$rating', 0] }, { $ifNull: ['$totalRatings', 0] }] }, rating] }, { $add: [{ $ifNull: ['$totalRatings', 0] }, 1] }] }, 1] },
                    totalRatings: { $add: [{ $ifNull: ['$totalRatings', 0] }, 1] },
                },
            }]).catch((e) => logger.warn(`customer rating average not updated for ${o.userId}: ${e.message}`));
        }
        return { orderId: o.order_id || String(o._id), orderMongoId: String(o._id), customerRating: o.ratings.customer };
    };

    const current = (partnerId) => Order.findOne({ ...mine(partnerId), orderStatus: { $nin: [ORDER_STATUS.DELIVERED, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_ADMIN] } })
        .populate('restaurantId', 'restaurantName location profileImage addressLine1 area city ownerPhone').lean();

    /** The rider's view of an order they were offered or hold. */
    const detail = async (partnerId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw ApiError.badRequest('Invalid order id');
        const pid = oid(partnerId);
        const o = await Order.findOne({
            _id: oid(orderId),
            $or: [{ 'dispatch.deliveryPartnerId': pid }, { 'dispatch.status': 'unassigned', 'dispatch.offeredTo': { $elemMatch: { partnerId: pid, action: 'offered' } } }],
        }).populate('restaurantId', 'restaurantName location profileImage addressLine1 area city ownerPhone').lean();
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };

    /** The states in which a held order's customer may follow the rider. */
    const TRACKED = [ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP];
    const savePosition = (partnerId, fix) => saveRiderPosition({ Order, Partner, partnerId, statuses: TRACKED, now, ...fix });
    /** A fix from the app's background location service. True while this rider still wants positions (on duty, or carrying an order). */
    const backgroundLocation = async (partnerId, fix) => {
        const p = await Partner.findById(oid(partnerId)).select('status isOnline').lean();
        if (!p || p.status !== 'approved') return false;
        if (!p.isOnline && !(await Order.exists({ ...mine(partnerId), orderStatus: { $in: TRACKED } }))) return false;
        await savePosition(partnerId, fix);
        return true;
    };

    const setAvailability = async (partnerId, { status, latitude, longitude, accuracy, heading, speed, ageMs }) => {
        const set = {};
        if (status === 'online') set.isOnline = true;
        else if (status === 'offline') set.isOnline = false;
        const hasFix = latitude != null || longitude != null;
        if (!hasFix && !Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (hasFix) await savePosition(partnerId, { latitude, longitude, accuracy, heading, speed, ageMs });
        const p = Object.keys(set).length
            ? await Partner.findOneAndUpdate({ _id: oid(partnerId) }, { $set: set }, { new: true }).lean()
            : await Partner.findById(oid(partnerId)).lean();
        return { isOnline: p.isOnline, location: p.location || null };
    };

    const wallet = async (partnerId) => {
        const p = await Partner.findById(oid(partnerId)).select('cashInHand').lean();
        return { wallet: { balance: (await getBalancePaise('DELIVERY_PARTNER', partnerId)) / 100, cashInHand: p?.cashInHand || 0, transactions: [] } };
    };

    const history = async (partnerId, { limit = 20, page = 1 } = {}) => {
        const filter = { 'dispatch.deliveryPartnerId': oid(partnerId), orderStatus: ORDER_STATUS.DELIVERED };
        const [rows, total] = await Promise.all([
            Order.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).select('order_id orderStatus riderTotalPayout pricing.total payment.method deliveryState.deliveredAt createdAt').lean(),
            Order.countDocuments(filter),
        ]);
        return { rows, total };
    };

    const earnings = async (partnerId) => {
        const [agg] = await Order.aggregate([
            { $match: { 'dispatch.deliveryPartnerId': oid(partnerId), orderStatus: ORDER_STATUS.DELIVERED } },
            { $group: { _id: null, total: { $sum: '$riderTotalPayout' }, trips: { $sum: 1 } } },
        ]);
        return { totalEarnings: round2(agg?.total || 0), totalTrips: agg?.trips || 0 };
    };

    return { reachedPickup, confirmPickup, reachedDrop, verifyDropOtp, collectCash, complete, billPhoto, rateCustomer, route, current, detail, setAvailability, backgroundLocation, wallet, history, earnings };
};
