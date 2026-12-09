import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { round2 } from '../../../../core/pricing/money.js';
import { postEntries, toPaise, fromPaise } from '../../../../core/ledger/ledger.js';
import { creditWallet, debitWallet, getBalancePaise, WalletTransaction } from '../../../../core/wallet/wallet.js';
import { notify } from '../../../../core/notifications/inbox.js';
import { getPushService } from '../../../../core/notifications/push.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { announceRefund } from '../../../../engines/commerce/orders/orderEvents.js';
import { QCOrder } from '../orders/order.model.js';
import { creditCustomerWallet } from '../orders/customerWallet.js';
import { createSettlementService } from '../orders/settlement.service.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { incrementStock } from '../stock/inventory.service.js';
import { images as defaultImages } from '../partner/images.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { QCReturn, QCReturnPhotoUpload, RETURN_STATUS as S, RIDER_ACTIVE_RETURNS } from './return.model.js';
import { returnableLines, returnMoney } from './returnPolicy.js';

/**
 * The whole life of a return: the customer asks, the store approves, a rider collects it with the customer's code and drops it at
 * the store, the store confirms, and only then does money move (to the customer's wallet).
 *
 * Every status move is ONE conditional update, so a double tap or two competing actors have exactly one winner. The money steps are
 * each idempotent on the return's id, so a crash half way is finished by the sweep without paying anyone twice.
 */
const MAX_OTP_ATTEMPTS = 5;
const MAX_PHOTOS = 3;
const UPLOAD_CAP = 8; // photos one order may upload in all (a return keeps at most MAX_PHOTOS; the rest allows retakes)
const PHOTO_BYTES = 8 * 1024 * 1024;
const ACTIVE_ORDERS = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING, ORDER_STATUS.READY_FOR_PICKUP, ORDER_STATUS.REACHED_PICKUP, ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const CANCELLABLE = [S.REQUESTED, S.APPROVED, S.PICKUP_ASSIGNED];
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v ?? ''));
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const STORE_FIELDS = 'restaurantName ownerPhone addressLine1 area city location profileImage';

export const createReturnsService = ({
    Order = QCOrder, Return = QCReturn, Partner = QCDeliveryPartner, Store = QCSeller, settlement = createSettlementService({ Order }),
    images = defaultImages, storage = fileStorage, config = defaultConfig, now = () => new Date(),
    offerEveryMs = 60_000, fanout = 3, searchRadiusKm = 10, autoReceiveMs = 48 * 3_600_000,
} = {}) => {
    const newOtp = () => (!config.isProd && config.otp?.fixedCode ? String(config.otp.fixedCode) : String(crypto.randomInt(0, 10000)).padStart(4, '0'));

    /** In-app notice and push. Never throws: a notification that fails must not undo a return. */
    const tell = async (type, id, ret, title, message, event) => {
        if (!id) return;
        const data = { type: 'qc_return', event, returnId: String(ret._id), orderId: String(ret.orderId) };
        await notify(type, id, { title, message, category: 'order', dedupeKey: `return:${ret._id}:${event}:${id}` })
            .catch((e) => logger.warn(`[returns] notice not saved: ${e.message}`));
        await getPushService().deliver({ type, id }, { title, message, data })
            .catch((e) => logger.warn(`[returns] push not sent: ${e.message}`));
    };

    // ---------------------------------------------------------------- views
    const base = (r) => ({
        id: String(r._id), returnNumber: r.returnNumber, orderId: String(r.orderId), orderNumber: r.orderNumber, status: r.status,
        items: r.items, reason: r.reason, photos: r.photos || [], rejectionReason: r.rejectionReason || '',
        createdAt: r.createdAt, approvedAt: r.approvedAt, rejectedAt: r.rejectedAt, assignedAt: r.assignedAt, pickedUpAt: r.pickedUpAt,
        atStoreAt: r.atStoreAt, refundedAt: r.refundedAt, cancelledAt: r.cancelledAt,
    });
    const riderBrief = async (riderId) => {
        if (!riderId) return null;
        const p = await Partner.findById(riderId).select('name phone').lean();
        return p ? { id: String(riderId), name: p.name || '', phone: p.phone || '' } : null;
    };
    const customerView = async (r) => ({
        ...base(r), refundAmount: r.money?.refund || 0, refundDestination: 'wallet',
        canCancel: CANCELLABLE.includes(r.status),
        // The code is only shown while a pickup is coming.
        ...([S.APPROVED, S.PICKUP_ASSIGNED].includes(r.status) ? { pickupOtp: r.pickupOtp || '' } : {}),
        rider: [S.PICKUP_ASSIGNED, S.PICKED_UP].includes(r.status) ? await riderBrief(r.riderId) : null,
    });
    const storeView = async (r) => ({
        ...base(r), refundAmount: r.money?.refund || 0, storeDeduction: r.money?.storeShare || 0,
        customerName: r.customerName, customerPhone: r.customerPhone, restocked: Boolean(r.restocked), receivedBy: r.receivedBy || '',
        rider: await riderBrief(r.riderId),
    });
    const riderView = async (r) => {
        const s = await Store.findById(r.restaurantId).select(STORE_FIELDS).lean();
        return {
            ...base(r), earning: r.money?.riderPay || 0,
            customerName: r.customerName, customerPhone: r.customerPhone, pickupAddress: r.pickupAddress,
            store: s ? { id: String(s._id), name: s.restaurantName || '', phone: s.ownerPhone || '', address: [s.addressLine1, s.area, s.city].filter(Boolean).join(', '), location: s.location || null } : null,
        };
    };

    // ---------------------------------------------------------------- customer
    const ownOrder = async (userId, orderId) => {
        const o = isId(orderId) ? await Order.findOne({ _id: oid(orderId), userId: oid(userId) }).lean() : null;
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };
    const ofOrder = (orderId) => Return.find({ orderId }).select('+pickupOtp').sort({ createdAt: -1 }).lean();

    const options = async (userId, orderId) => {
        const order = await ownOrder(userId, orderId);
        const returns = await ofOrder(order._id);
        const lines = returnableLines(order, returns, now());
        const openOne = returns.find((r) => r.open);
        return {
            canReturn: !openOne && lines.some((l) => l.eligible),
            message: openOne ? 'A return for this order is already in progress' : '',
            lines, returns: await Promise.all(returns.map(customerView)), maxPhotos: MAX_PHOTOS,
        };
    };

    const uploadPhoto = async (userId, orderId, { files = [], body = {} } = {}) => {
        await ownOrder(userId, orderId);
        let buffer = files[0]?.buffer;
        if (!buffer && typeof body?.base64 === 'string' && body.base64) buffer = Buffer.from(body.base64.replace(/^data:[^,]*,/, ''), 'base64');
        if (!buffer?.length) throw ApiError.badRequest('Attach a photo');
        if (buffer.length > PHOTO_BYTES) throw ApiError.badRequest('A photo can be up to 8 MB');
        // One atomic claim of an upload slot for this order. The row for a full order cannot be matched, so the upsert collides with the unique index and is refused.
        const orderKey = oid(orderId);
        let claimed = null;
        try {
            claimed = await QCReturnPhotoUpload.findOneAndUpdate(
                { orderId: orderKey, count: { $lt: UPLOAD_CAP } },
                { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now().getTime() + 30 * 86_400_000) } },
                { upsert: true, new: true },
            ).lean();
        } catch (e) {
            if (e?.code !== 11000) throw e;
        }
        if (!claimed) throw ApiError.tooMany(`You can add up to ${UPLOAD_CAP} photos for one order. Remove the ones you do not need by starting the return.`, { code: 'PHOTO_LIMIT' });
        try {
            const stored = await storage.put({ buffer, folder: 'return-photos', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp'] });
            return { url: stored.url || storage.publicUrl(stored.key) };
        } catch (e) {
            await QCReturnPhotoUpload.updateOne({ orderId: orderKey }, { $inc: { count: -1 } }).catch(() => {}); // a refused file does not use up a slot
            throw e;
        }
    };

    const create = async (userId, orderId, body = {}) => {
        const order = await ownOrder(userId, orderId);
        const reason = String(body.reason || '').trim().slice(0, 500);
        if (reason.length < 3) throw ApiError.badRequest('Tell the store why you are returning this', { code: 'REASON_REQUIRED' });
        const asked = Array.isArray(body.items) ? body.items : [];
        if (!asked.length) throw ApiError.badRequest('Choose at least one item to return');
        const returns = await ofOrder(order._id);
        if (returns.some((r) => r.open)) throw ApiError.conflict('A return for this order is already in progress.', { code: 'RETURN_OPEN' });
        const lines = returnableLines(order, returns, now());
        const seen = new Set();
        const items = asked.map((a) => {
            const lineIndex = Number(a?.lineIndex);
            const quantity = Number(a?.quantity);
            const line = Number.isInteger(lineIndex) ? lines[lineIndex] : null;
            if (!line || seen.has(lineIndex)) throw ApiError.badRequest('Choose valid items to return');
            seen.add(lineIndex);
            if (!line.eligible) throw ApiError.conflict(`${line.name}: ${line.reason}`, { code: 'NOT_RETURNABLE' });
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > line.returnableQuantity) throw ApiError.badRequest(`You can return up to ${line.returnableQuantity} of ${line.name}`);
            return { lineIndex, itemId: line.itemId, variantId: line.variantId, name: line.name, variantName: line.variantName, image: line.image, unitPrice: line.unitPrice, quantity };
        });
        const photos = body.photos?.length ? await images.many({ refs: body.photos, visibility: 'public', max: MAX_PHOTOS }) : [];
        const money = returnMoney(order, items);
        let doc;
        try {
            doc = await Return.create({
                orderId: order._id, orderNumber: order.order_id || '', userId: oid(userId), restaurantId: order.restaurantId, items, reason, photos,
                pickupAddress: order.deliveryAddress, customerName: order.deliveryAddress?.fullName || order.customerName || '',
                customerPhone: order.deliveryAddress?.phone || order.customerPhone || '', money, pickupOtp: newOtp(),
            });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A return for this order is already in progress.', { code: 'RETURN_OPEN' });
            throw err;
        }
        await tell('RESTAURANT', order.restaurantId, doc, 'Return requested', `Order ${order.order_id}: the customer asked to return ${items.length} item(s). Review it.`, 'requested');
        return { return: await customerView(doc.toObject()) };
    };

    /** One conditional move. When it does not match, the caller learns whether it already happened or is not allowed. */
    const move = async (filter, from, set) => {
        const r = await Return.findOneAndUpdate({ ...filter, status: { $in: [].concat(from) } }, { $set: set }, { new: true }).select('+pickupOtp').lean();
        if (r) return { ret: r, changed: true };
        const cur = await Return.findOne(filter).select('+pickupOtp').lean();
        if (!cur) throw ApiError.notFound('Return not found');
        if (cur.status === set.status) return { ret: cur, changed: false };
        throw ApiError.conflict(`This return is already ${cur.status.replace(/_/g, ' ')}.`, { code: 'ILLEGAL_TRANSITION' });
    };
    const scoped = (id, extra) => {
        if (!isId(id)) throw ApiError.notFound('Return not found');
        return { _id: oid(id), ...extra };
    };

    const cancel = async (userId, returnId) => {
        const { ret, changed } = await move(scoped(returnId, { userId: oid(userId) }), CANCELLABLE, { status: S.CANCELLED, open: false, cancelledAt: now() });
        if (changed) {
            await tell('RESTAURANT', ret.restaurantId, ret, 'Return cancelled', `The customer cancelled return ${ret.returnNumber}.`, 'cancelled');
            if (ret.riderId) await tell('DELIVERY_PARTNER', ret.riderId, ret, 'Return pickup cancelled', `Pickup ${ret.returnNumber} was cancelled by the customer.`, 'cancelled');
        }
        return { return: await customerView(ret) };
    };

    // ---------------------------------------------------------------- store
    const storeList = async (rid, q = {}) => {
        const page = Math.max(1, Math.floor(Number(q.page)) || 1);
        const limit = Math.min(100, Math.max(1, Math.floor(Number(q.limit)) || 20));
        const filter = { restaurantId: oid(rid) };
        if (q.status === 'open') filter.open = true;
        else if (q.status === 'closed') filter.open = false;
        else if (Object.values(S).includes(q.status)) filter.status = q.status;
        const [rows, total, pending] = await Promise.all([
            Return.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            Return.countDocuments(filter),
            Return.countDocuments({ restaurantId: oid(rid), status: { $in: [S.REQUESTED, S.AT_STORE] } }),
        ]);
        return { returns: await Promise.all(rows.map(storeView)), actionNeeded: pending, meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    };
    const storeGet = async (rid, id) => {
        const r = await Return.findOne(scoped(id, { restaurantId: oid(rid) })).lean();
        if (!r) throw ApiError.notFound('Return not found');
        return { return: await storeView(r) };
    };

    const approve = async (rid, id) => {
        const filter = scoped(id, { restaurantId: oid(rid) });
        const cur = await Return.findOne(filter).lean();
        if (!cur) throw ApiError.notFound('Return not found');
        const order = await Order.findById(cur.orderId).select('riderTotalPayout pricing.tip').lean();
        // The pickup pays what the delivery paid, without the tip; the platform bears it.
        const riderPay = Math.max(0, round2((Number(order?.riderTotalPayout) || 0) - (Number(order?.pricing?.tip) || 0)));
        const { ret, changed } = await move(filter, S.REQUESTED, { status: S.APPROVED, approvedAt: now(), 'money.riderPay': riderPay });
        if (changed) {
            await tell('USER', ret.userId, ret, 'Return approved', `Return ${ret.returnNumber} is approved. A delivery partner will collect it; share your pickup code only then.`, 'approved');
            await offerPickup(ret._id).catch((e) => logger.error(`[returns] offer failed: ${e.message}`));
        }
        return { return: await storeView(ret) };
    };

    const reject = async (rid, id, { reason = '' } = {}) => {
        const why = String(reason).trim().slice(0, 500);
        if (why.length < 3) throw ApiError.badRequest('Tell the customer why the return is rejected', { code: 'REASON_REQUIRED' });
        const { ret, changed } = await move(scoped(id, { restaurantId: oid(rid) }), S.REQUESTED, { status: S.REJECTED, open: false, rejectedAt: now(), rejectionReason: why });
        if (changed) await tell('USER', ret.userId, ret, 'Return rejected', `Return ${ret.returnNumber} was rejected: ${why}`, 'rejected');
        return { return: await storeView(ret) };
    };

    /** The store has the goods. `restock` puts them back on the shelf (leave it off for damaged or expired goods). */
    const received = async (rid, id, { restock = false } = {}) => {
        const filter = scoped(id, { restaurantId: oid(rid) });
        // The first confirmation decides about restocking; a repeat only finishes what is left.
        await Return.updateOne({ ...filter, status: S.AT_STORE, receivedBy: '' }, { $set: { receivedBy: 'store', restockRequested: restock === true } });
        const cur = await Return.findOne(filter).lean();
        if (!cur) throw ApiError.notFound('Return not found');
        if (cur.status === S.REFUNDED) return { return: await storeView(cur) };
        if (cur.status !== S.AT_STORE) throw ApiError.conflict('The delivery partner has not dropped this return at your store yet.', { code: 'ILLEGAL_TRANSITION' });
        await finish(cur._id);
        // Read it back: finish() can answer with nothing (the return was removed) or with a copy that a parallel confirmation has already moved on.
        const fresh = await Return.findOne(filter).lean();
        if (!fresh) throw ApiError.notFound('Return not found');
        return { return: await storeView(fresh) };
    };

    // ---------------------------------------------------------------- money
    const refundCustomer = async (order, ret) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const o = await Order.findById(order._id).lean();
            const done = (o.returnRefunds || []).find((x) => String(x.returnId) === String(ret._id));
            if (done) return { order: o, amount: done.amount };
            const already = round2(o.payment?.refund?.amount || 0);
            const captured = round2(o.pricing?.total);
            const paid = o.payment?.status === 'paid';
            const amount = paid ? Math.max(0, Math.min(round2(ret.money?.refund || 0), round2(captured - already))) : 0;
            // Reserve on the order first: the same field every other refund reserves, so the total can never pass what was paid.
            const full = round2(already + amount) >= captured;
            await Order.updateOne(
                { _id: o._id, 'returnRefunds.returnId': { $ne: ret._id }, 'payment.refund.amount': already ? already : { $in: [0, null] } },
                {
                    $push: { returnRefunds: { returnId: ret._id, amount } },
                    ...(amount > 0 ? { $set: { 'payment.refund.amount': round2(already + amount), 'payment.refund.status': 'processed', 'payment.refund.refundId': 'wallet-credit', 'payment.refund.processedAt': now(), ...(full ? { 'payment.status': 'refunded' } : {}) } } : {}),
                },
            );
        }
        throw ApiError.conflict('Another refund is being processed for this order. Try again.', { code: 'REFUND_BUSY' });
    };

    const finish = async (returnId) => {
        const ret = await Return.findById(returnId).lean();
        if (!ret || ret.status !== S.AT_STORE) return ret;
        // The seller must have been paid for the order before their share can be taken back.
        await settlement.settleOrder(ret.orderId);
        const order = await Order.findById(ret.orderId).lean();
        const share = returnMoney({ ...order, payment: { ...order.payment, refund: { amount: 0 } } }, ret.items).storeShare;

        const { amount } = await refundCustomer(order, ret);
        const key = `return:${ret._id}`;
        let shortfallP = 0;
        if (amount > 0) {
            await creditCustomerWallet(ret.userId, amount, { key, description: `Refund for return ${ret.returnNumber}`, orderId: ret.orderId });
            const wantP = Math.min(toPaise(share), toPaise(amount));
            if (wantP > 0) {
                if (!(await WalletTransaction.exists({ key: `${key}:store` }))) {
                    const takeP = Math.min(wantP, await getBalancePaise('RESTAURANT', ret.restaurantId));
                    if (takeP > 0) await debitWallet('RESTAURANT', ret.restaurantId, takeP, { key: `${key}:store`, reason: `Return ${ret.returnNumber}`, orderId: ret.orderId });
                }
            }
            const tookP = (await WalletTransaction.findOne({ key: `${key}:store` }).lean())?.amountPaise || 0;
            shortfallP = Math.max(0, wantP - tookP);
            await postEntries(key, 'order.return', [
                { account: 'restaurant', accountId: ret.restaurantId, direction: 'debit', amountPaise: tookP },
                { account: 'platform', direction: 'debit', amountPaise: toPaise(amount) - tookP },
                { account: 'customer', accountId: ret.userId, direction: 'credit', amountPaise: toPaise(amount) },
            ], { orderId: ret.orderId, meta: { returnId: String(ret._id) } });
        }
        const payP = toPaise(ret.money?.riderPay || 0);
        if (payP > 0 && ret.riderId) {
            await creditWallet('DELIVERY_PARTNER', ret.riderId, payP, { key: `${key}:rider`, reason: `Return pickup ${ret.returnNumber}`, orderId: ret.orderId });
            await postEntries(`${key}:rider`, 'order.return.rider', [
                { account: 'platform', direction: 'debit', amountPaise: payP },
                { account: 'rider', accountId: ret.riderId, direction: 'credit', amountPaise: payP },
            ], { orderId: ret.orderId });
        }
        if (ret.restockRequested) {
            const claimed = await Return.updateOne({ _id: ret._id, restocked: false }, { $set: { restocked: true } });
            if (claimed.modifiedCount) {
                for (const l of ret.items) {
                    await incrementStock(l.itemId, l.quantity, l.variantId, { reason: 'return', orderId: ret.orderId })
                        .catch((e) => logger.error(`[CRITICAL] restock failed for return ${ret._id} item ${l.itemId}: ${e.message}`));
                }
            }
        }
        const done = await Return.findOneAndUpdate(
            { _id: ret._id, status: S.AT_STORE },
            { $set: { status: S.REFUNDED, open: false, refundedAt: now(), 'money.refund': amount, 'money.storeShare': fromPaise(Math.min(toPaise(share), toPaise(amount))), 'money.storeShortfall': fromPaise(shortfallP) } },
            { new: true },
        ).lean();
        if (!done) return Return.findById(ret._id).lean();
        if (amount > 0) {
            announceRefund(order, { amount, status: 'processed' });
            await tell('USER', done.userId, done, 'Return refunded', `Rs ${amount} for return ${done.returnNumber} is in your wallet.`, 'refunded');
        }
        if (done.autoClosed) logger.warn(`[returns] return ${done.returnNumber} (${done._id}) was closed automatically after the store did not confirm it: customer refunded Rs ${amount}, store charged, goods not restocked. Review it.`);
        if (done.receivedBy === 'system') await tell('RESTAURANT', done.restaurantId, done, 'Return closed automatically', `Return ${done.returnNumber} was not confirmed in time, so the customer was refunded.`, 'auto_closed');
        return done;
    };

    // ---------------------------------------------------------------- rider
    const busyRiderIds = async () => {
        const [a, b] = await Promise.all([
            Order.distinct('dispatch.deliveryPartnerId', { 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE_ORDERS } }),
            Return.distinct('riderId', { status: { $in: RIDER_ACTIVE_RETURNS } }),
        ]);
        return [...a, ...b].filter(Boolean);
    };

    /** Offer an approved return to the next nearest free riders. */
    const offerPickup = async (returnId) => {
        const ret = await Return.findById(returnId).lean();
        if (!ret || ret.status !== S.APPROVED) return { offered: [] };
        let coords = ret.pickupAddress?.location?.coordinates;
        if (!Array.isArray(coords) || coords.length !== 2) coords = (await Store.findById(ret.restaurantId).select('location').lean())?.location?.coordinates;
        if (!Array.isArray(coords) || coords.length !== 2) return { offered: [] };
        const skip = [...(ret.offeredTo || []).map((o) => o.partnerId), ...(await busyRiderIds())];
        const riders = await Partner.find({
            status: 'approved', vertical: 'quickCommerce', isOnline: true, _id: { $nin: skip },
            location: { $near: { $geometry: { type: 'Point', coordinates: coords }, $maxDistance: searchRadiusKm * 1000 } },
        }).select('_id').limit(fanout).lean();
        if (!riders.length) return { offered: [] };
        const at = now();
        const r = await Return.updateOne(
            { _id: ret._id, status: S.APPROVED, 'offeredTo.partnerId': { $nin: riders.map((x) => x._id) } },
            { $push: { offeredTo: { $each: riders.map((x) => ({ partnerId: x._id, at })) } } },
        );
        if (!r.modifiedCount) return { offered: [] };
        for (const x of riders) await tell('DELIVERY_PARTNER', x._id, ret, 'New return pickup', `Return ${ret.returnNumber} is waiting to be collected.`, 'offer');
        return { offered: riders.map((x) => String(x._id)) };
    };

    const offeredFilter = (pid) => ({ status: S.APPROVED, offeredTo: { $elemMatch: { partnerId: pid, rejected: false } } });

    const riderAvailable = async (partnerId) => {
        const rows = await Return.find(offeredFilter(oid(partnerId))).sort({ approvedAt: 1 }).limit(20).lean();
        return { returns: await Promise.all(rows.map(riderView)) };
    };
    const riderCurrent = async (partnerId) => {
        const r = await Return.findOne({ riderId: oid(partnerId), status: { $in: RIDER_ACTIVE_RETURNS } }).lean();
        return { return: r ? await riderView(r) : null };
    };
    const riderGet = async (partnerId, id) => {
        const pid = oid(partnerId);
        const r = await Return.findOne(scoped(id, { $or: [{ riderId: pid }, offeredFilter(pid)] })).lean();
        if (!r) throw ApiError.notFound('Return not found');
        return { return: await riderView(r) };
    };

    const accept = async (partnerId, id) => {
        const pid = oid(partnerId);
        const filter = scoped(id, {});
        if (await Order.exists({ 'dispatch.deliveryPartnerId': pid, 'dispatch.status': 'accepted', orderStatus: { $in: ACTIVE_ORDERS } })
            || await Return.exists({ _id: { $ne: filter._id }, riderId: pid, status: { $in: RIDER_ACTIVE_RETURNS } })) {
            throw ApiError.conflict('Finish your current delivery before accepting another pickup.', { code: 'RIDER_BUSY' });
        }
        const won = await Return.findOneAndUpdate({ ...filter, ...offeredFilter(pid) }, { $set: { status: S.PICKUP_ASSIGNED, riderId: pid, assignedAt: now() } }, { new: true }).lean();
        if (won) {
            await tell('USER', won.userId, won, 'Pickup on the way', `A delivery partner is coming for return ${won.returnNumber}. Share your pickup code with them.`, 'assigned');
            return { return: await riderView(won) };
        }
        const cur = await Return.findById(filter._id).lean();
        if (cur && String(cur.riderId) === String(pid) && RIDER_ACTIVE_RETURNS.includes(cur.status)) return { return: await riderView(cur) };
        throw ApiError.conflict('This pickup is no longer available.', { code: 'RETURN_TAKEN' });
    };

    /** Decline an offer, or hand back an accepted pickup before collecting it. */
    const decline = async (partnerId, id) => {
        const pid = oid(partnerId);
        const filter = scoped(id, {});
        const released = await Return.updateOne(
            { ...filter, riderId: pid, status: S.PICKUP_ASSIGNED, 'offeredTo.partnerId': pid },
            { $set: { status: S.APPROVED, riderId: null, assignedAt: null, 'offeredTo.$.rejected': true } },
        );
        if (!released.modifiedCount) {
            if (await Return.exists({ ...filter, riderId: pid, status: S.PICKED_UP })) throw ApiError.conflict('You already collected this return, so it cannot be handed back.', { code: 'CANNOT_RELEASE' });
            await Return.updateOne({ ...filter, ...offeredFilter(pid) }, { $set: { 'offeredTo.$.rejected': true } });
        }
        await offerPickup(filter._id).catch((e) => logger.error(`[returns] offer failed: ${e.message}`));
        return { declined: true };
    };

    /** Collected from the customer: needs their code, locked after 5 wrong tries. */
    const pickup = async (partnerId, id, { otp } = {}) => {
        const filter = scoped(id, { riderId: oid(partnerId) });
        const cur = await Return.findOne(filter).select('+pickupOtp').lean();
        if (!cur) throw ApiError.notFound('Return not found');
        if (cur.status === S.PICKED_UP) return { return: await riderView(cur) };
        if (cur.status !== S.PICKUP_ASSIGNED) throw ApiError.conflict(`This return is already ${cur.status.replace(/_/g, ' ')}.`, { code: 'ILLEGAL_TRANSITION' });
        // Every try (right or wrong) is counted by one conditional update BEFORE the code is compared: at most MAX_OTP_ATTEMPTS requests can ever get past
        // this line, however many arrive at once. (Reading the count and adding to it later would let a burst of guesses all see "under the limit".)
        const tried = await Return.findOneAndUpdate(
            { _id: cur._id, status: S.PICKUP_ASSIGNED, ...(config.otp?.relaxedLimits ? {} : { $or: [{ otpAttempts: { $lt: MAX_OTP_ATTEMPTS } }, { otpAttempts: { $exists: false } }] }) },
            { $inc: { otpAttempts: 1 } },
            { new: true },
        ).select('+pickupOtp').lean();
        if (!tried) {
            const now2 = await Return.findOne(filter).select('status').lean();
            if (now2 && now2.status !== S.PICKUP_ASSIGNED) return pickup(partnerId, id, { otp }); // a parallel request already moved it: answer from the new state
            throw ApiError.tooMany('Too many wrong codes. Please contact support.', { code: 'OTP_LOCKED' });
        }
        if (!/^\d{4}$/.test(String(otp ?? '')) || !tried.pickupOtp || !safeEqual(otp, tried.pickupOtp)) {
            throw ApiError.badRequest('Incorrect code', { code: 'WRONG_OTP' });
        }
        const { ret, changed } = await move(filter, S.PICKUP_ASSIGNED, { status: S.PICKED_UP, pickedUpAt: now(), pickupOtp: '' });
        if (changed) {
            await tell('USER', ret.userId, ret, 'Return collected', `Return ${ret.returnNumber} was collected. You will be refunded once the store receives it.`, 'picked_up');
            await tell('RESTAURANT', ret.restaurantId, ret, 'Return on the way', `Return ${ret.returnNumber} is coming back to your store.`, 'picked_up');
        }
        return { return: await riderView(ret) };
    };

    const drop = async (partnerId, id) => {
        const { ret, changed } = await move(scoped(id, { riderId: oid(partnerId) }), S.PICKED_UP, { status: S.AT_STORE, atStoreAt: now() });
        if (changed) await tell('RESTAURANT', ret.restaurantId, ret, 'Return arrived', `Return ${ret.returnNumber} is at your store. Check the items and confirm receipt.`, 'at_store');
        return { return: await riderView(ret) };
    };

    // ---------------------------------------------------------------- job
    /** Offer waiting pickups to more riders, close returns the store never confirmed, and finish any refund a crash interrupted. */
    const sweep = async () => {
        const cutoff = new Date(now().getTime() - offerEveryMs);
        const waiting = await Return.find({ status: S.APPROVED, offeredTo: { $not: { $elemMatch: { at: { $gt: cutoff } } } } }).select('_id').limit(100).lean();
        for (const r of waiting) await offerPickup(r._id).catch((e) => logger.error(`[returns] offer of ${r._id} failed: ${e.message}`));
        await Return.updateMany(
            { status: S.AT_STORE, receivedBy: '', atStoreAt: { $lt: new Date(now().getTime() - autoReceiveMs) } },
            { $set: { receivedBy: 'system', restockRequested: false, autoClosed: true } },
        );
        const stuck = await Return.find({ status: S.AT_STORE, receivedBy: { $ne: '' } }).select('_id').limit(100).lean();
        for (const r of stuck) await finish(r._id).catch((e) => logger.error(`[returns] refund of ${r._id} failed: ${e.message}`));
    };

    return { options, uploadPhoto, create, cancel, storeList, storeGet, approve, reject, received, offerPickup, riderAvailable, riderCurrent, riderGet, accept, decline, pickup, drop, sweep };
};
