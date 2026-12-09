import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { QCOrder } from '../orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { get as getSetting } from '../../../../core/settings/resolver.js';
import { QCDeliveryPartner } from './deliveryPartner.model.js';
import { riderMaxAgeMs, GOOD_ACCURACY_M, MAX_ACCURACY_M } from '../../../../core/tracking/locationRules.js';
import { QCReturn, RIDER_ACTIVE_RETURNS } from '../returns/return.model.js';
import { announceOffer, announceAccepted, announceExpired, announceReleased } from './dispatchEvents.js';

/**
 * Finding a rider for an order. Offers, not assignments: up to `fanout` nearby on-duty riders are OFFERED the order
 * at once (it appears in their available list), and the first to accept wins. Winning is ONE conditional update
 * ("take it only while it is still unassigned and I was offered it"), so two riders tapping Accept together cannot
 * both get it, and neither can a rider and the timeout sweep.
 *
 * An offer ends as `rejected` (rider said no or released the order) or `timeout` (no answer within `offerTtlMs`),
 * and each ending triggers the next round with riders not yet asked. A rider with an active delivery is not offered
 * more work. A rider is never offered the same order twice.
 */
const ACTIVE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const DISPATCHABLE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP];
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const createDispatchService = ({
    Order = QCOrder, Partner = QCDeliveryPartner, Restaurant = QCSeller,
    offerTtlMs = 60_000, fanout = 3, searchRadiusKm = 10, freshLocationMs = 10 * 60_000, now = () => new Date(),
    /** The platform cash ceiling that applies to this rider (0 = none). Injectable for tests. */
    /** How old a rider's position may be for new work (0 = no limit). */
    maxAgeOf = () => riderMaxAgeMs('quickCommerce'),
    cashLimitOf = async (partnerId) => Number((await getSetting('finance.cashLimit', { partnerId: String(partnerId), vertical: 'quickCommerce' })).value) || 0,
} = {}) => {
    // A rider holding an order or collecting a return is not offered more work.
    const busyRiderIds = async () => (await Promise.all([
        Order.distinct('dispatch.deliveryPartnerId', { 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE } }),
        QCReturn.distinct('riderId', { status: { $in: RIDER_ACTIVE_RETURNS } }),
    ])).flat().filter(Boolean);

    /** Offer the order to the next nearest free riders. Returns the rider ids newly offered. */
    const dispatchOrder = async (orderId) => {
        const order = await Order.findById(oid(orderId)).lean();
        if (!order || !DISPATCHABLE.includes(order.orderStatus)) return { offered: [] };
        if (order.dispatch?.status !== 'unassigned') return { offered: [] };

        const offers = order.dispatch.offeredTo || [];
        const live = offers.filter((o) => o.action === 'offered');
        const room = fanout - live.length;
        if (room <= 0) return { offered: [] };

        const restaurant = await Restaurant.findById(order.restaurantId).select('location restaurantName').lean();
        const coords = restaurant?.location?.coordinates;
        if (!Array.isArray(coords) || coords.length !== 2) return { offered: [] };

        const skip = [...new Set([...offers.map((o) => String(o.partnerId)), ...(await busyRiderIds()).map(String)])].map(oid);
        // A bulk order may be limited to bigger vehicles (copied onto the order when it was placed): a bike rider is never offered it.
        const allowedVehicles = order.orderType === 'bulk' ? (order.bulk?.allowedVehicleTypes || []) : [];
        // Riders whose position is recent are asked first. One who is "on duty" but has not reported for a while (app closed, phone off)
        // used to take the first rounds and make the customer wait; such riders now only fill the places left over. Nobody is shut out:
        // an app in the background may not report, and a push still reaches it.
        const eligible = {
            status: 'approved', vertical: 'quickCommerce', isOnline: true,
            ...(allowedVehicles.length ? { vehicleType: { $in: allowedVehicles } } : {}),
            location: { $near: { $geometry: { type: 'Point', coordinates: coords }, $maxDistance: searchRadiusKm * 1000 } },
        };
        // A cash order is not offered to a rider already holding the cash ceiling: Accept would refuse them (CASH_LIMIT_REACHED),
        // their phone would ring for nothing and the offer would hold one of the places for a minute. Card / wallet orders still go to them.
        if (order.payment?.method === 'cash') {
            const holders = await Partner.find({ ...eligible, _id: { $nin: skip }, cashInHand: { $gt: 0 } }).select('_id cashInHand').lean();
            for (const h of holders) {
                const limit = await cashLimitOf(h._id);
                if (limit > 0 && Number(h.cashInHand) >= limit) skip.push(h._id);
            }
        }
        const nearest = (more, taken) => Partner.find({ ...eligible, _id: { $nin: [...skip, ...taken] }, ...more }).select('_id').limit(room - taken.length).lean();
        // (the next two lines are the rule used when the age limit is switched off)
        const fresh = await nearest({ lastLocationAt: { $gte: new Date(now().getTime() - freshLocationMs) } }, []);
        let riders = fresh;
        const maxAge = await maxAgeOf();
        if (maxAge > 0) {
            // Only riders whose position is recent and not vague: well-placed fixes first, vaguer ones fill what is left. Nobody else is asked.
            const since = { $gte: new Date(now().getTime() - maxAge) };
            const good = await nearest({ lastLocationAt: since, $or: [{ locationAccuracy: null }, { locationAccuracy: { $lte: GOOD_ACCURACY_M } }] }, []);
            riders = good.length >= room ? good : [...good, ...await nearest({ lastLocationAt: since, locationAccuracy: { $gt: GOOD_ACCURACY_M, $lte: MAX_ACCURACY_M } }, good.map((r) => r._id))];
        } else if (fresh.length < room) riders = [...fresh, ...await nearest({}, fresh.map((r) => r._id))];
        if (!riders.length) {
            // Nobody on an allowed vehicle is near and free. Say so on the order (once) so the admin can find it, instead of leaving it
            // looking like any order waiting for a rider.
            if (allowedVehicles.length) await Order.updateOne({ _id: order._id, 'bulk.noRiderSince': null }, { $set: { 'bulk.noRiderSince': now() } });
            return { offered: [] };
        }

        const at = now();
        const claimed = await Order.updateOne(
            { _id: order._id, 'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE } },
            { $push: { 'dispatch.offeredTo': { $each: riders.map((r) => ({ partnerId: r._id, at, action: 'offered' })) } }, $set: { 'dispatch.dispatchingAt': at, ...(allowedVehicles.length ? { 'bulk.noRiderSince': null } : {}) } },
        );
        const offered = claimed.modifiedCount ? riders.map((r) => String(r._id)) : [];
        if (offered.length) announceOffer(order, offered, { restaurant, offerTtlMs, now: () => at.getTime() }); // the offers are written; now tell the riders
        return { offered };
    };

    const availableFor = async (partnerId, { limit = 20, page = 1 } = {}) => {
        const filter = {
            'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE },
            'dispatch.offeredTo': { $elemMatch: { partnerId: oid(partnerId), action: 'offered' } },
        };
        const [rows, total] = await Promise.all([
            Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('restaurantId', 'restaurantName location profileImage addressLine1 area city').lean(),
            Order.countDocuments(filter),
        ]);
        return { rows, total };
    };

    /** The race-safe claim. The same rider repeating a successful accept is success; anyone else is told it is gone. */
    const accept = async (partnerId, orderId) => {
        const pid = oid(partnerId);
        if (await Order.exists({ 'dispatch.deliveryPartnerId': pid, 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE }, _id: { $ne: oid(orderId) } })
            || await QCReturn.exists({ riderId: pid, status: { $in: RIDER_ACTIVE_RETURNS } })) {
            throw ApiError.conflict('Finish your current delivery before accepting another order.', { code: 'RIDER_BUSY' });
        }
        // A rider already holding the platform's cash up to the ceiling takes no NEW cash work (finance.cashLimit); card/UPI
        // orders are fine, and a repeat accept of an order the rider already holds is not "new".
        const wanted = await Order.findById(oid(orderId)).select('payment.method dispatch.status dispatch.deliveryPartnerId').lean();
        const alreadyMine = wanted?.dispatch?.status === 'accepted' && String(wanted.dispatch.deliveryPartnerId) === String(pid);
        if (wanted?.payment?.method === 'cash' && !alreadyMine) {
            const limit = await cashLimitOf(pid);
            if (limit > 0) {
                const holding = Number((await Partner.findById(pid).select('cashInHand').lean())?.cashInHand) || 0;
                if (holding >= limit) throw ApiError.conflict('You are holding the maximum cash allowed. Hand in your cash to take cash-on-delivery orders again.', { code: 'CASH_LIMIT_REACHED' });
            }
        }
        const at = now();
        const won = await Order.findOneAndUpdate(
            {
                _id: oid(orderId), 'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE },
                'dispatch.offeredTo': { $elemMatch: { partnerId: pid, action: 'offered' } },
            },
            { $set: { 'dispatch.status': 'accepted', 'dispatch.deliveryPartnerId': pid, 'dispatch.acceptedAt': at, 'dispatch.assignedAt': at, 'deliveryState.currentPhase': 'en_route_to_pickup' } },
            { new: true },
        ).lean();
        if (won) { announceAccepted(won, pid); return { order: won, changed: true }; }

        const now_ = await Order.findById(oid(orderId)).lean();
        if (!now_) throw ApiError.notFound('Order not found');
        if (now_.dispatch?.status === 'accepted' && String(now_.dispatch.deliveryPartnerId) === String(pid)) return { order: now_, changed: false };
        throw ApiError.conflict('This order is no longer available.', { code: 'ORDER_TAKEN' });
    };

    /**
     * Take a held order off its rider before pickup, in ONE conditional update, so it can be offered again. That rider's
     * offers are marked `rejected` (never offered it again). An order the rider had already reached the restaurant for goes
     * back to the status it had before (normally ready_for_pickup): `reached_pickup` with no rider would never be offered.
     * Returns the released order, or null when it was not this rider's held order before pickup.
     */
    const release = async (partnerId, orderId, { byRole = 'DELIVERY_PARTNER', byId = partnerId, note = '' } = {}) => {
        const pid = oid(partnerId);
        const at = now();
        const before = { $let: { vars: { h: { $filter: { input: { $ifNull: ['$statusHistory', []] }, cond: { $eq: ['$$this.to', ORDER_STATUS.REACHED_PICKUP] } } } }, in: { $arrayElemAt: ['$$h.from', -1] } } };
        const next = { $cond: [{ $eq: ['$orderStatus', ORDER_STATUS.REACHED_PICKUP] }, { $cond: [{ $in: [before, DISPATCHABLE] }, before, ORDER_STATUS.READY_FOR_PICKUP] }, '$orderStatus'] };
        const released = await Order.findOneAndUpdate(
            { _id: oid(orderId), 'dispatch.status': 'accepted', 'dispatch.deliveryPartnerId': pid, orderStatus: { $in: [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP] } },
            [{
                $set: {
                    orderStatus: next,
                    statusHistory: { $concatArrays: [{ $ifNull: ['$statusHistory', []] }, { $cond: [{ $eq: ['$orderStatus', ORDER_STATUS.REACHED_PICKUP] }, [{ at, byRole, byId: oid(byId), from: '$orderStatus', to: next, note: { $literal: note || 'Delivery partner released before pickup' } }], []] }] },
                    'dispatch.status': 'unassigned', 'dispatch.deliveryPartnerId': null, 'dispatch.acceptedAt': null,
                    'deliveryState.currentPhase': 'en_route_to_pickup', 'deliveryState.reachedPickupAt': null,
                    'dispatch.offeredTo': { $map: { input: { $ifNull: ['$dispatch.offeredTo', []] }, in: { $cond: [{ $eq: ['$$this.partnerId', pid] }, { $mergeObjects: ['$$this', { action: 'rejected' }] }, '$$this'] } } },
                },
            }],
            { new: true },
        ).lean();
        if (released) announceReleased(released, pid);
        return released;
    };

    /** Decline an offer, or hand back an accepted order before pickup. Either way the next riders are asked. */
    const reject = async (partnerId, orderId, { reason = '' } = {}) => {
        const pid = oid(partnerId);
        const _id = oid(orderId);
        // Release a held order (only before the food is picked up).
        const released = await release(pid, _id, { note: reason ? `Released by the delivery partner: ${reason}` : '' });
        if (released) { await dispatchOrder(_id).catch((e) => logger.error(`redispatch failed: ${e.message}`)); return { changed: true, released: true }; }

        const declined = await Order.updateOne(
            { _id, 'dispatch.status': 'unassigned', 'dispatch.offeredTo': { $elemMatch: { partnerId: pid, action: 'offered' } } },
            { $set: { 'dispatch.offeredTo.$[mine].action': 'rejected' } },
            { arrayFilters: [{ 'mine.partnerId': pid, 'mine.action': 'offered' }] },
        );
        if (declined.modifiedCount) { await dispatchOrder(_id).catch((e) => logger.error(`redispatch failed: ${e.message}`)); return { changed: true }; }

        const o = await Order.findById(_id).select('dispatch').lean();
        if (!o) throw ApiError.notFound('Order not found');
        if (o.dispatch?.status === 'accepted' && String(o.dispatch.deliveryPartnerId) !== String(pid)) throw ApiError.forbidden('This order is not yours');
        if (o.dispatch?.status === 'accepted') throw ApiError.conflict('The food is already picked up, so this order cannot be handed back.', { code: 'CANNOT_RELEASE' });
        return { changed: false }; // already declined / never offered: nothing to do
    };

    /**
     * Decline an offer and nothing else (the floating card's Reject while the app is closed): an order this rider already holds is left alone,
     * so an old card can never hand back a delivery in progress.
     */
    const declineOffer = async (partnerId, orderId) => {
        const pid = oid(partnerId);
        const _id = oid(orderId);
        const declined = await Order.updateOne(
            { _id, 'dispatch.status': 'unassigned', 'dispatch.offeredTo': { $elemMatch: { partnerId: pid, action: 'offered' } } },
            { $set: { 'dispatch.offeredTo.$[mine].action': 'rejected' } },
            { arrayFilters: [{ 'mine.partnerId': pid, 'mine.action': 'offered' }] },
        );
        if (declined.modifiedCount) await dispatchOrder(_id).catch((e) => logger.error(`redispatch failed: ${e.message}`));
        return { changed: !!declined.modifiedCount };
    };

    /** Sweep: expire stale offers, then offer again; also pick up confirmed orders nobody was ever offered. */
    const sweep = async () => {
        const cutoff = new Date(now().getTime() - offerTtlMs);
        const staleRows = await Order.find({ 'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE }, 'dispatch.offeredTo': { $elemMatch: { action: 'offered', at: { $lt: cutoff } } } })
            .select('order_id userId restaurantId zoneId dispatch.offeredTo').limit(200).lean();
        await Order.updateMany(
            { 'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE }, 'dispatch.offeredTo': { $elemMatch: { action: 'offered', at: { $lt: cutoff } } } },
            { $set: { 'dispatch.offeredTo.$[stale].action': 'timeout' } },
            { arrayFilters: [{ 'stale.action': 'offered', 'stale.at': { $lt: cutoff } }] },
        );
        announceExpired(staleRows.map((o) => ({ ...o, dispatch: { offeredTo: (o.dispatch?.offeredTo || []).filter((x) => x.action === 'offered' && x.at < cutoff) } })));
        const waiting = await Order.find({ 'dispatch.status': 'unassigned', orderStatus: { $in: DISPATCHABLE } }).select('_id').limit(100).lean();
        let offered = 0;
        for (const o of waiting) {
            try { offered += (await dispatchOrder(o._id)).offered.length; } catch (err) { logger.error(`dispatch of ${o._id} failed: ${err.message}`); }
        }
        return offered;
    };

    return { dispatchOrder, availableFor, accept, reject, declineOffer, release, sweep };
};
