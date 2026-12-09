import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS, isTerminal } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodDeliveryPartner } from './deliveryPartner.model.js';

/**
 * Emergency reassignment: a rider who cannot finish an order they accepted (bike broke down, accident) asks for it to be
 * handed to someone else. Only BEFORE pickup: once the food is with the rider it cannot change hands. A rider only ever
 * sees their own requests; acting on one is an admin job (approve = take the order off the rider and offer it again).
 *
 * Collection `food_delivery_order_emergency_requests`, fields as the old backend. `activeKey` (the order id while the
 * request is open, unique) is what stops two open requests for one order, even when two taps race.
 */
const schema = new mongoose.Schema(
    {
        orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodOrder', required: true, index: true },
        deliveryPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner', required: true, index: true },
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', required: true, index: true },
        zoneId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true }, // the order's zone, for zone-scoped admins
        reason: { type: String, required: true, trim: true },
        status: { type: String, enum: ['open', 'in_progress', 'processing', 'resolved', 'closed'], default: 'open', index: true },
        adminResponse: { type: String, default: '', trim: true },
        failureReason: { type: String, default: '', trim: true },
        activeKey: { type: String, unique: true, sparse: true },
        deassignedAt: { type: Date, default: null },
        resolvedAt: { type: Date, default: null },
        resolvedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'food_delivery_order_emergency_requests', timestamps: true },
);
schema.index({ deliveryPartnerId: 1, createdAt: -1 });
schema.index({ status: 1, createdAt: -1 });

export const DeliveryOrderEmergencyRequest = mongoose.models.FoodDeliveryOrderEmergencyRequest
    || mongoose.model('FoodDeliveryOrderEmergencyRequest', schema, 'food_delivery_order_emergency_requests');

const ACTIVE = ['open', 'in_progress'];
export const PRE_PICKUP = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP];
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

const populate = (q) => q
    .populate({ path: 'orderId', select: 'order_id orderStatus dispatch.status deliveryState.currentPhase pricing.total createdAt' })
    .populate({ path: 'deliveryPartnerId', select: 'name phone vehicleType vehicleNumber' })
    .populate({ path: 'restaurantId', select: 'restaurantName ownerPhone addressLine1 area city' });

/** The old response shape: the ids stay, and the populated documents are also given as order / deliveryPartner / restaurant. */
export const requestView = (r) => {
    if (!r) return null;
    const v = { ...r, id: String(r._id) };
    delete v.activeKey;
    if (r.orderId && typeof r.orderId === 'object' && r.orderId._id) v.order = r.orderId;
    if (r.deliveryPartnerId && typeof r.deliveryPartnerId === 'object' && r.deliveryPartnerId._id) v.deliveryPartner = r.deliveryPartnerId;
    if (r.restaurantId && typeof r.restaurantId === 'object' && r.restaurantId._id) v.restaurant = r.restaurantId;
    return v;
};

export const createEmergencyRequests = ({ Request = DeliveryOrderEmergencyRequest, Order = FoodOrder, Partner = FoodDeliveryPartner, now = () => new Date() } = {}) => {
    // ----------------------------------------------------------------------------------------------------- rider side
    /** Body { reason (10..500 chars), orderId? }. Without orderId: the rider's current held order. */
    const create = async (partnerId, body = {}) => {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (reason.length < 10) throw ApiError.badRequest('Please describe the emergency (at least 10 characters).');
        if (reason.length > 500) throw ApiError.badRequest('Keep the reason under 500 characters.');
        if (body.orderId !== undefined && body.orderId !== null && body.orderId !== '' && !isId(String(body.orderId))) throw ApiError.badRequest('Invalid order id');
        const pid = oid(partnerId);
        const filter = { 'dispatch.deliveryPartnerId': pid, 'dispatch.status': 'accepted' };
        if (body.orderId) filter._id = oid(body.orderId);
        const order = await Order.findOne(filter).sort({ 'dispatch.acceptedAt': -1 }).select('orderStatus restaurantId zoneId deliveryState').lean();
        if (!order) throw ApiError.notFound('You have no accepted order to reassign.');
        if (!PRE_PICKUP.includes(order.orderStatus) || order.deliveryState?.pickedUpAt) {
            throw ApiError.conflict('An order can be reassigned only before pickup.', { code: 'AFTER_PICKUP' });
        }
        try {
            const doc = await Request.create({
                orderId: order._id, deliveryPartnerId: pid, restaurantId: order.restaurantId, zoneId: order.zoneId || null, reason, activeKey: String(order._id), status: 'open',
            });
            return requestView(doc.toObject());
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A reassignment request is already open for this order.', { code: 'ALREADY_REQUESTED' });
            throw err;
        }
    };

    const listMine = async (partnerId, { page = 1, limit = 20 } = {}) => {
        const filter = { deliveryPartnerId: oid(partnerId) };
        const [rows, total] = await Promise.all([
            populate(Request.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)).lean(),
            Request.countDocuments(filter),
        ]);
        return { requests: rows.map(requestView), total };
    };

    const getMine = async (partnerId, id) => {
        if (!isId(String(id))) throw ApiError.badRequest('Invalid request id');
        const r = await populate(Request.findOne({ _id: oid(id), deliveryPartnerId: oid(partnerId) })).lean();
        if (!r) throw ApiError.notFound('Request not found');
        return requestView(r);
    };

    // ----------------------------------------------------------------------------------------------------- admin side
    /** `zones`: the admin's zone ids (null = every zone). */
    const list = async ({ status, search, page, limit, zones }) => {
        const filter = {};
        if (status) filter.status = status;
        if (zones) filter.zoneId = { $in: zones };
        if (search) {
            const ids = await Partner.find({ $or: [{ name: search }, { phone: search }] }).distinct('_id');
            filter.$or = [{ reason: search }, { deliveryPartnerId: { $in: ids } }];
        }
        const [rows, total, open] = await Promise.all([
            populate(Request.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)).lean(),
            Request.countDocuments(filter),
            Request.countDocuments({ ...(zones ? { zoneId: { $in: zones } } : {}), status: { $in: ACTIVE } }),
        ]);
        return { requests: rows.map(requestView), total, open };
    };

    const loadForAdmin = async (id, zones) => {
        if (!isId(String(id))) throw ApiError.badRequest('Invalid request id');
        const r = await Request.findOne({ _id: oid(id), ...(zones ? { zoneId: { $in: zones } } : {}) }).lean();
        if (!r) throw ApiError.notFound('Emergency request not found');
        return r;
    };

    const get = async (id, zones) => {
        const r = await loadForAdmin(id, zones);
        return requestView(await populate(Request.findById(r._id)).lean());
    };

    /** Reply and/or move to open / in_progress / resolved / closed. A request being processed is left alone. */
    const update = async (id, { status, adminResponse }, { adminId, zones }) => {
        const cur = await loadForAdmin(id, zones);
        const set = {};
        const unset = {};
        if (adminResponse !== undefined) set.adminResponse = adminResponse;
        if (status !== undefined) {
            set.status = status;
            if (['resolved', 'closed'].includes(status)) { unset.activeKey = ''; set.resolvedAt = cur.resolvedAt || now(); set.resolvedBy = oid(adminId); }
        }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        // Re-opening a closed request must not collide with a newer open one for the same order.
        if (status && ACTIVE.includes(status) && !cur.activeKey) set.activeKey = String(cur.orderId);
        try {
            const r = await Request.findOneAndUpdate({ _id: cur._id, status: { $ne: 'processing' } }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true }).lean();
            if (!r) throw ApiError.conflict('This request is being processed right now. Try again in a moment.', { code: 'PROCESSING' });
            return { before: cur, request: requestView(await populate(Request.findById(r._id)).lean()) };
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('Another request for this order is already open.', { code: 'ALREADY_REQUESTED' });
            throw err;
        }
    };

    /**
     * Approve: take the order off the rider (before pickup only) and offer it to other riders. Claimed with one conditional
     * update (open/in_progress -> processing), so two admins clicking together reassign once. When the order is no longer
     * with that rider (they handed it back, it was cancelled), the request is simply resolved.
     */
    const reassign = async (id, { adminId, zones, dispatch }) => {
        const cur = await loadForAdmin(id, zones);
        if (cur.status === 'resolved') return { request: requestView(cur), alreadyResolved: true, reassigned: false };
        const claimed = await Request.findOneAndUpdate({ _id: cur._id, status: { $in: ACTIVE } }, { $set: { status: 'processing', failureReason: '' } }, { new: true }).lean();
        if (!claimed) throw ApiError.conflict('This request is no longer open for reassignment.', { code: 'NOT_OPEN' });

        const done = async (extra = {}) => {
            const r = await Request.findOneAndUpdate(
                { _id: cur._id },
                { $set: { status: 'resolved', resolvedAt: now(), resolvedBy: oid(adminId), failureReason: '', ...extra }, $unset: { activeKey: '' } },
                { new: true },
            ).lean();
            return requestView(r);
        };
        try {
            const order = await Order.findById(cur.orderId).select('orderStatus dispatch').lean();
            const stillHis = order && order.dispatch?.status === 'accepted' && String(order.dispatch.deliveryPartnerId) === String(cur.deliveryPartnerId);
            if (!order || isTerminal(order.orderStatus) || !stillHis) {
                return { request: await done({ adminResponse: claimed.adminResponse || 'The order was no longer with this delivery partner.' }), alreadyResolved: false, reassigned: false };
            }
            const released = await dispatch.release(cur.deliveryPartnerId, cur.orderId, { byRole: 'ADMIN', byId: adminId, note: `Emergency reassignment request ${cur._id}` });
            if (!released) throw ApiError.conflict('The order was picked up, so it can no longer be reassigned.', { code: 'AFTER_PICKUP' });
            await dispatch.dispatchOrder(cur.orderId).catch((e) => logger.error(`redispatch after reassignment failed: ${e.message}`)); // the sweep retries
            return { request: await done({ deassignedAt: now() }), alreadyResolved: false, reassigned: true, orderId: String(cur.orderId) };
        } catch (err) {
            await Request.updateOne({ _id: cur._id, status: 'processing' }, { $set: { status: 'in_progress', failureReason: String(err?.message || 'Reassignment failed').slice(0, 300) } }).catch(() => {});
            throw err;
        }
    };

    return { create, listMine, getMine, list, get, update, reassign };
};
