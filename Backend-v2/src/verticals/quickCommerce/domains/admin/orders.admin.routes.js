import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';
import { toPaise, fromPaise } from '../../../../core/ledger/ledger.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { applySellerScope, sellerIdsOfStoreType } from '../shared/storeScope.js';
import { QCOrder } from '../orders/order.model.js';
import { transitionOrder } from '../../../../engines/commerce/orders/transition.js';
import { ORDER_STATUS, CANCELLED_STATUSES } from '../../../../engines/commerce/orders/orderStatus.js';
import { QCDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { haversineKm } from '../../../../core/zones/geo.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, dateRange, rupeesToPaise, moneyInput, csvCell } from './lib/kit.js';

const S = ORDER_STATUS;
/** The tab names the panel uses, and the order statuses behind them. */
const STATUS_GROUPS = {
    pending: [S.CREATED],
    accepted: [S.CONFIRMED],
    rejected: [S.CANCELLED_BY_RESTAURANT],
    preparing: [S.PREPARING],
    processing: [S.PREPARING, S.READY_FOR_PICKUP],
    'ready-for-pickup': [S.READY_FOR_PICKUP],
    'assigned-to-delivery': [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP],
    'out-for-delivery': [S.REACHED_PICKUP, S.PICKED_UP, S.REACHED_DROP],
    'food-on-the-way': [S.REACHED_PICKUP, S.PICKED_UP, S.REACHED_DROP],
    delivered: [S.DELIVERED],
    'cancellation-requested': [S.CANCELLED_BY_USER],
    canceled: CANCELLED_STATUSES,
    cancelled: CANCELLED_STATUSES,
    'restaurant-cancelled': [S.CANCELLED_BY_RESTAURANT],
    'user-cancelled': [S.CANCELLED_BY_USER],
    'pending-payment': [S.PENDING_PAYMENT],
};
const ACTIVE_FOR_RIDER = [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP, S.PICKED_UP, S.REACHED_DROP];
const BEFORE_PICKUP = [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP];


const statusBody = z.object({ orderStatus: z.string().max(40).optional(), status: z.string().max(40).optional(), note: z.string().trim().max(500).optional() });
const cancelBody = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) });
const refundBody = z.object({ amount: moneyInput.optional(), reason: z.string().trim().min(3, 'Give a reason').max(500) });
const assignBody = z.object({ deliveryPartnerId: z.string().refine(isId, 'Invalid rider id'), force: z.boolean().optional() });

/**
 * Orders from the admin's side: list/filter/search, detail, status moves, cancel, refund, rider assignment, CSV export.
 *
 * Rules worth knowing:
 *   - an order's status only moves through the shared table (engines/commerce/orders/transition): an admin cannot mark
 *     an order picked-up or delivered, and a second identical request is success with `changed: false`;
 *   - cancelling goes through the order lifecycle, so the coupon is given back, the rider freed and the customer
 *     refunded once, whatever the number of clicks;
 *   - a refund is entered in rupees, turned into whole paise, checked against what was captured minus what was already
 *     refunded, then reserved with a conditional update before money moves (see lifecycle.refundPayment);
 *   - the list never sends the handover code.
 */
export const createOrdersAdminRouter = ({ lifecycle, Order = QCOrder, Partner = QCDeliveryPartner } = {}) => {
    const r = express.Router();

    const scoped = (req, filter = {}) => {
        const scope = zoneScope(req);
        return scope ? { ...filter, zoneId: { $in: scope } } : filter;
    };

    const buildFilter = (req) => {
        const q = req.query;
        const f = {};
        const status = qs(q, 'status', 30).toLowerCase();
        if (STATUS_GROUPS[status]) f.orderStatus = { $in: STATUS_GROUPS[status] };
        else if (Object.values(S).includes(status)) f.orderStatus = status;
        if (status === 'scheduled') { f.scheduledAt = { $ne: null }; f.orderStatus = { $nin: [S.PENDING_PAYMENT, S.DELIVERED, ...CANCELLED_STATUSES] }; }
        // Bulk orders: all of them; those still waiting for the store to approve; those still without a rider on an allowed vehicle.
        if (status === 'bulk' || status === 'bulk-waiting' || status === 'bulk-no-rider') {
            f.orderType = 'bulk';
            if (status === 'bulk-waiting') { f.orderStatus = S.CREATED; f['bulk.approvalStatus'] = 'pending'; }
            if (status === 'bulk-no-rider') {
                f['bulk.noRiderSince'] = { $ne: null };
                f['dispatch.status'] = 'unassigned';
                f.orderStatus = { $in: [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP] };
            }
        }
        if (status === 'assigned-to-delivery') {
            f['dispatch.deliveryPartnerId'] = { $ne: null };
            f.orderStatus = { $in: [S.CONFIRMED, S.PREPARING, S.READY_FOR_PICKUP, S.REACHED_PICKUP] };
        }
        if (status === 'cancellation-requested') {
            f.$or = [
                { orderStatus: S.CANCELLED_BY_USER },
                { 'statusHistory.note': /cancellation requested/i },
                { cancelledBy: 'user' }
            ];
            delete f.orderStatus;
        }
        // Payments section filters
        if (status === 'payment-pending') {
            f.$or = [
                { orderStatus: S.PENDING_PAYMENT },
                { 'payment.status': { $in: ['created', 'pending_qr', 'cod_pending'] } }
            ];
            delete f.orderStatus;
        }
        if (status === 'payment-failed') f['payment.status'] = 'failed';
        if (status === 'successful-payments' || status === 'paid') f['payment.status'] = { $in: ['paid', 'authorized'] };
        if (status === 'offline-payments' || status === 'offline') f['payment.method'] = 'cash';
        if (status === 'refund-pending') f['payment.refund.status'] = 'pending';
        if (status === 'refunded') {
            f.$or = [
                { 'payment.refund.amount': { $gt: 0 } },
                { 'payment.refund.status': 'processed' },
                { 'payment.status': 'refunded' }
            ];
        }
        const by = qs(q, 'cancelledBy', 12);
        if (['user', 'restaurant', 'admin', 'system'].includes(by)) f.cancelledBy = by;
        const method = qs(q, 'paymentMethod', 20);
        if (['cash', 'razorpay', 'wallet'].includes(method)) f['payment.method'] = method;
        const rid = qs(q, 'restaurantId', 24); if (isId(rid)) f.restaurantId = new mongoose.Types.ObjectId(rid);
        const uid = qs(q, 'userId', 24); if (isId(uid)) f.userId = new mongoose.Types.ObjectId(uid);
        const did = qs(q, 'deliveryPartnerId', 24); if (isId(did)) f['dispatch.deliveryPartnerId'] = new mongoose.Types.ObjectId(did);
        const zid = qs(q, 'zoneId', 24); if (isId(zid)) f.zoneId = new mongoose.Types.ObjectId(zid);
        const range = dateRange(q); if (range) f.createdAt = range;
        const search = searchRe(qs(q, 'search'));
        if (search) f.$or = [{ order_id: search }, { orderId: search }, { customerName: search }, { customerPhone: search }, { 'deliveryAddress.phone': search }];
        // A new online order whose payment never arrived is not a live order, so the default views leave it out.
        if (!f.orderStatus && status !== 'payment-failed') f.orderStatus = { $ne: S.PENDING_PAYMENT };
        return scoped(req, f);
    };

    const view = (o) => {
        const x = { ...o, id: String(o._id) };
        delete x.deliveryOtp;
        if (x.deliveryVerification?.dropOtp) { x.deliveryVerification = { ...x.deliveryVerification, dropOtp: { required: x.deliveryVerification.dropOtp.required, verified: x.deliveryVerification.dropOtp.verified } }; }
        if (x.payment?.razorpay) x.payment = { ...x.payment, razorpay: { orderId: x.payment.razorpay.orderId, paymentId: x.payment.razorpay.paymentId } }; // never the signature
        return x;
    };

    const POPULATE = [
        { path: 'userId', select: 'name phone email' },
        { path: 'restaurantId', select: 'restaurantName ownerName ownerPhone location addressLine1 area city' },
        { path: 'dispatch.deliveryPartnerId', select: 'name phone isOnline' },
    ];

    // The Quick Commerce panel sends storeType=quick (no narrowing); a screen may ask for one store type: an order belongs to the type of its store.
    const typedFilter = async (req) => applySellerScope(buildFilter(req), await sellerIdsOfStoreType(QCSeller, req.query.storeType));

    r.get('/orders', need('orders'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 20, max: 100 });
        const filter = await typedFilter(req);
        const [rows, total] = await Promise.all([
            Order.find(filter).populate(POPULATE).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Order.countDocuments(filter),
        ]);
        ok(res, { orders: rows.map(view), total, page, limit, meta: metaOf(total, page, limit), pagination: metaOf(total, page, limit) });
    }));

    r.get('/orders/export', need('orders'), asyncHandler(async (req, res) => {
        const filter = await typedFilter(req);
        const MAX = 5000;
        const rows = await Order.find(filter).populate([{ path: 'restaurantId', select: 'restaurantName' }, { path: 'dispatch.deliveryPartnerId', select: 'name' }]).sort({ createdAt: -1 }).limit(MAX).lean();
        const head = ['Order ID', 'Date', 'Status', 'Customer', 'Phone', 'Restaurant', 'Rider', 'Payment method', 'Payment status', 'Subtotal', 'Delivery fee', 'Platform fee', 'Tax', 'Discount', 'Total', 'Refunded'];
        const lines = [head.join(',')];
        for (const o of rows) {
            lines.push([o.order_id || o.orderId, o.createdAt?.toISOString?.(), o.orderStatus, o.customerName, o.customerPhone, o.restaurantId?.restaurantName, o.dispatch?.deliveryPartnerId?.name,
                o.payment?.method, o.payment?.status, o.pricing?.subtotal, o.pricing?.deliveryFee, o.pricing?.platformFee, o.pricing?.tax, o.pricing?.discount, o.pricing?.total, o.payment?.refund?.amount].map(csvCell).join(','));
        }
        await recordAudit(req, 'order.export', { entity: 'order', meta: { rows: rows.length, filter: { status: qs(req.query, 'status') } } });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="orders.csv"');
        res.setHeader('X-Export-Truncated', rows.length >= MAX ? 'true' : 'false');
        res.status(200).send(lines.join('\n'));
    }));

    const load = async (req, populate = true) => {
        const q = Order.findOne(scoped(req, { _id: oid(req.params.id, 'order id') }));
        const o = await (populate ? q.populate(POPULATE) : q).lean();
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };

    r.get('/orders/:id', need('orders'), asyncHandler(async (req, res) => {
        const o = await load(req);
        ok(res, { order: view(o) });
    }));

    // -------------------------------------------------------------------------------------------- status / cancel
    const cancel = async (req, res, reason) => {
        const o = await load(req, false);
        if (CANCELLED_STATUSES.includes(o.orderStatus)) return ok(res, { order: view(o), changed: false, refund: null }, 'Order is already cancelled');
        if (o.orderStatus === S.DELIVERED) throw ApiError.conflict('A delivered order cannot be cancelled. Refund it instead.', { code: 'ALREADY_DELIVERED' });
        if ([S.PICKED_UP, S.REACHED_DROP].includes(o.orderStatus)) throw ApiError.conflict('The rider already has the food, so the order cannot be cancelled.', { code: 'CANNOT_CANCEL' });
        const result = await lifecycle.cancelOrder(o._id, { role: 'ADMIN', id: req.admin.id, reason });
        const fresh = await Order.findById(o._id).populate(POPULATE).lean();
        if (result.changed) await recordAudit(req, 'order.cancel', { entity: 'order', entityId: o._id, before: { status: o.orderStatus }, after: { status: fresh.orderStatus, reason, refund: result.refund } });
        return ok(res, { order: view(fresh), changed: Boolean(result.changed), refund: result.refund }, result.changed ? 'Order cancelled' : 'Order is already cancelled');
    };

    r.patch('/orders/:id/status', need('orders', 'write'), asyncHandler(async (req, res) => {
        const b = parse(statusBody, req.body);
        const to = String(b.orderStatus || b.status || '').trim();
        if (!Object.values(S).includes(to)) throw ApiError.badRequest('Unknown order status');
        if (CANCELLED_STATUSES.includes(to)) return cancel(req, res, b.note || 'Cancelled by admin');
        const before = await load(req, false);
        const result = await transitionOrder(Order, { orderId: before._id, to, actor: { role: 'ADMIN', id: req.admin.id }, scope: scoped(req), note: b.note || '' });
        if (!result.changed) return ok(res, { order: view(result.order), changed: false }, 'Order is already in that status');
        await recordAudit(req, 'order.set_status', { entity: 'order', entityId: before._id, before: { status: result.from }, after: { status: to } });
        ok(res, { order: view(result.order), changed: true }, 'Order updated');
    }));

    r.post('/orders/:id/cancel', need('orders', 'write'), idempotency(), asyncHandler(async (req, res) => cancel(req, res, parse(cancelBody, req.body).reason)));

    // -------------------------------------------------------------------------------------------- refund
    r.post('/orders/:id/refund', need('orders', 'write'), idempotency(), asyncHandler(async (req, res) => {
        const b = parse(refundBody, req.body);
        const o = await load(req, false);
        if (o.payment?.status !== 'paid' && o.payment?.status !== 'refunded') throw ApiError.conflict('Nothing was paid for this order, so there is nothing to refund.', { code: 'NOT_PAID' });
        const capturedPaise = toPaise(o.pricing?.total);
        const alreadyPaise = toPaise(o.payment?.refund?.amount);
        const leftPaise = capturedPaise - alreadyPaise;
        if (leftPaise <= 0) throw ApiError.conflict('This order has already been refunded in full.', { code: 'ALREADY_REFUNDED' });
        // No amount means what is left: the whole order the first time.
        const askedPaise = b.amount === undefined ? leftPaise : rupeesToPaise(b.amount);
        if (askedPaise > leftPaise) throw ApiError.badRequest(`The most that can still be refunded is ${fromPaise(leftPaise)}`, { code: 'REFUND_TOO_LARGE' });
        const out = await lifecycle.refundPayment(o, fromPaise(askedPaise), { reason: b.reason });
        if (out.status !== 'processed') {
            throw ApiError.conflict(out.status === 'failed' ? 'The refund was declined by the payment provider. Nothing was refunded.' : (out.reason || 'The refund could not be started.'), { code: 'REFUND_NOT_DONE' });
        }
        const fresh = await Order.findById(o._id).lean();
        await recordAudit(req, 'order.refund', { entity: 'order', entityId: o._id, before: { refundedPaise: alreadyPaise }, after: { refundedPaise: alreadyPaise + askedPaise }, meta: { amountPaise: askedPaise, reason: b.reason, method: o.payment.method } });
        ok(res, { order: view(fresh), refund: { amount: fromPaise(askedPaise), amountPaise: askedPaise, status: out.status } }, 'Refund processed');
    }));

    // -------------------------------------------------------------------------------------------- orders: delete
    r.delete('/orders/:id', need('orders', 'write'), asyncHandler(async () => {
        // Orders are financial records: they are cancelled or refunded, never erased.
        throw ApiError.conflict('Orders cannot be deleted. Cancel or refund the order instead.', { code: 'ORDER_DELETE_NOT_ALLOWED' });
    }));

    // -------------------------------------------------------------------------------------------- riders
    r.get('/orders/:id/rider-candidates', need('orders'), asyncHandler(async (req, res) => {
        const o = await load(req, false);
        const limit = pageOf(req.query, { def: 20, max: 50 }).limit;
        const search = searchRe(qs(req.query, 'q'));
        const busy = (await Order.distinct('dispatch.deliveryPartnerId', { 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE_FOR_RIDER } })).filter(Boolean).map(String);
        const filter = { status: 'approved', vertical: 'quickCommerce', ...(search ? { $or: [{ name: search }, { phone: search }] } : {}) };
        const riders = await Partner.find(filter).select('name phone isOnline location cashInHand rating').sort({ isOnline: -1, name: 1 }).limit(limit).lean();
        // Nearest first: the admin picks by distance from the store. A rider with no location yet shows no distance and sorts last.
        const store = await QCSeller.findById(o.restaurantId).select('location').lean();
        const [sLng, sLat] = store?.location?.coordinates || [];
        const rows = riders.map((p) => {
            const [lng, lat] = p.location?.coordinates || [];
            const distanceKm = [sLat, sLng, lat, lng].every((n) => Number.isFinite(n)) ? Math.round(haversineKm(sLat, sLng, lat, lng) * 10) / 10 : null;
            return { ...p, id: String(p._id), isBusy: busy.includes(String(p._id)), isCurrent: String(o.dispatch?.deliveryPartnerId || '') === String(p._id), distanceKm };
        });
        rows.sort((a, b) => (b.isOnline - a.isOnline) || ((a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)));
        // `riders` is what the panel's Assign-rider dialog reads; `candidates` keeps the older shape for other callers.
        ok(res, {
            candidates: rows,
            riders: rows.map((p) => ({ id: p.id, name: p.name, phone: p.phone, online: Boolean(p.isOnline), onTrip: p.isBusy, isAssigned: p.isCurrent, distanceKm: p.distanceKm, rating: p.rating ?? 0 })),
            total: rows.length,
        });
    }));

    r.patch('/orders/:id/assign-rider', need('orders', 'write'), asyncHandler(async (req, res) => {
        const b = parse(assignBody, req.body);
        const o = await load(req, false);
        if (!BEFORE_PICKUP.includes(o.orderStatus)) throw ApiError.conflict('A rider can only be assigned after the restaurant accepts and before pickup.', { code: 'BAD_STATUS' });
        const pid = oid(b.deliveryPartnerId, 'rider id');
        const rider = await Partner.findOne({ _id: pid, status: 'approved', vertical: 'quickCommerce' }).select('name vehicleType').lean();
        if (!rider) throw ApiError.badRequest('That rider is not an approved food rider.');
        // A bulk order limited to bigger vehicles: an admin may still send a smaller one, but only on purpose (force), like a busy rider.
        const limit = o.orderType === 'bulk' ? (o.bulk?.allowedVehicleTypes || []) : [];
        if (limit.length && !limit.includes(rider.vehicleType) && !b.force) {
            throw ApiError.conflict(`This bulk order needs one of: ${limit.join(', ')}. That rider is on a ${rider.vehicleType || 'bike'}. Send force: true to assign anyway.`, { code: 'BAD_VEHICLE' });
        }
        if (String(o.dispatch?.deliveryPartnerId || '') === String(pid) && o.dispatch?.status === 'accepted') return ok(res, { order: view(await Order.findById(o._id).populate(POPULATE).lean()), changed: false }, 'Rider is already assigned');
        const busy = await Order.exists({ 'dispatch.deliveryPartnerId': pid, 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE_FOR_RIDER }, _id: { $ne: o._id } });
        if (busy && !b.force) throw ApiError.conflict('That rider already has a delivery. Send force: true to assign anyway.', { code: 'RIDER_BUSY' });
        // One conditional update: only while the order is still in a state a rider can be set on, and the rider has not changed under us.
        const now = new Date();
        const claimed = await Order.findOneAndUpdate(
            { _id: o._id, orderStatus: { $in: BEFORE_PICKUP }, 'dispatch.deliveryPartnerId': o.dispatch?.deliveryPartnerId ?? null },
            { $set: { 'dispatch.deliveryPartnerId': pid, 'dispatch.status': 'accepted', 'dispatch.assignedAt': now, 'dispatch.acceptedAt': now, 'dispatch.assignMode': 'manual', 'dispatch.assignedBy': { adminId: req.admin.id, name: req.admin.name, at: now } } },
            { new: true },
        ).populate(POPULATE).lean();
        if (!claimed) throw ApiError.conflict('The order changed while you were assigning. Reload and try again.', { code: 'CONFLICT' });
        await recordAudit(req, 'order.assign_rider', { entity: 'order', entityId: o._id, before: { riderId: o.dispatch?.deliveryPartnerId }, after: { riderId: pid, forced: Boolean(b.force && busy) } });
        ok(res, { order: view(claimed), changed: true, assignedRider: { id: String(pid), name: rider.name } }, 'Rider assigned');
    }));

    r.patch('/orders/:id/unassign-rider', need('orders', 'write'), asyncHandler(async (req, res) => {
        const o = await load(req, false);
        if (!o.dispatch?.deliveryPartnerId) return ok(res, { order: view(o), changed: false }, 'No rider is assigned');
        if (!BEFORE_PICKUP.includes(o.orderStatus)) throw ApiError.conflict('The rider has already picked the food up, so they cannot be removed.', { code: 'BAD_STATUS' });
        const fresh = await Order.findOneAndUpdate(
            { _id: o._id, orderStatus: { $in: BEFORE_PICKUP }, 'dispatch.deliveryPartnerId': o.dispatch.deliveryPartnerId },
            { $set: { 'dispatch.deliveryPartnerId': null, 'dispatch.status': 'unassigned', 'dispatch.assignMode': 'auto', 'dispatch.offeredTo': [] } },
            { new: true },
        ).populate(POPULATE).lean();
        if (!fresh) throw ApiError.conflict('The order changed while you were removing the rider. Reload and try again.', { code: 'CONFLICT' });
        await recordAudit(req, 'order.unassign_rider', { entity: 'order', entityId: o._id, before: { riderId: o.dispatch.deliveryPartnerId } });
        ok(res, { order: view(fresh), changed: true }, 'Rider removed; the order will be offered again');
    }));

    return r;
};
