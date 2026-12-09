import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { toPaise } from '../../../../core/payments/capturedAmount.js';
import { postEntries } from '../../../../core/ledger/ledger.js';
import { recordPaymentPaid } from '../../../../core/payments/orderPayment.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';

/**
 * Collecting a cash-on-delivery order by QR / payment link instead of cash.
 *
 *   collect/qr   the rider asks for a link for the order's EXACT total; the customer scans it and pays the gateway.
 *   status       the rider's app polls; the gateway (not the app, not the customer) says whether it was paid and for how much.
 *   cash         if the customer changes their mind the rider takes cash instead, but only after the link is cancelled at the
 *                gateway. If it cannot be cancelled because it was already paid, cash is refused: the customer must not pay twice.
 *   webhook      `payment_link.paid` marks the same thing, so a rider whose app is closed still gets the order marked paid.
 *
 * States on the order: cod_pending -> (collect/qr) pending_qr -> paid with method `razorpay_qr`. Money paid this way went to the
 * platform, not into the rider's hand, so the rider's cash-in-hand does not grow and settlement treats it like an online payment.
 * An order is marked paid only when the gateway reports the whole total paid; a part payment leaves it pending.
 * Every transition is one conditional update, so the poll, the webhook and a double tap cannot both win.
 */
const LIVE = [ORDER_STATUS.PICKED_UP, ORDER_STATUS.REACHED_DROP];
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const FIELDS = 'order_id orderStatus pricing payment dispatch customerName customerPhone';

export const createRiderQr = ({ Order = FoodOrder, gateway = defaultGateway, now = () => new Date() } = {}) => {
    const mine = (partnerId) => ({ 'dispatch.deliveryPartnerId': oid(partnerId) });

    const load = async (partnerId, orderId) => {
        if (!mongoose.Types.ObjectId.isValid(String(orderId)) || String(orderId).length !== 24) throw ApiError.notFound('Order not found');
        const o = await Order.findOne({ _id: oid(orderId), ...mine(partnerId) }).select(FIELDS).lean();
        if (!o) throw ApiError.notFound('Order not found');
        return o;
    };

    const view = (o) => ({
        payment: { status: o.payment?.status, method: o.payment?.method, amountDue: o.payment?.amountDue ?? o.pricing?.total, qr: o.payment?.qr ? { shortUrl: o.payment.qr.shortUrl, status: o.payment.qr.status, expiresAt: o.payment.qr.expiresAt } : null },
        status: o.payment?.status, method: o.payment?.method, amountDue: o.payment?.amountDue ?? o.pricing?.total, paid: o.payment?.status === 'paid',
    });

    /** Mark the order paid from a link the gateway says is fully paid. Returns true when this call made the change. */
    const markPaid = async (order, link, paymentId = '') => {
        const total = toPaise(order.pricing.total);
        const paid = Number(link?.amount_paid ?? link?.amount ?? 0);
        if (link?.status !== 'paid' || paid !== total) {
            if (paid > 0 && paid !== total) {
                await Order.updateOne({ _id: order._id, 'payment.status': 'pending_qr' }, { $set: { 'payment.qr.status': 'partially_paid' } });
                logger.warn(`QR payment for order ${order._id} is ${paid} paise, expected ${total}; left pending`);
            }
            return false;
        }
        const pid = paymentId || link.payments?.[0]?.payment_id || link.payments?.[0]?.id || '';
        const r = await Order.updateOne(
            { _id: order._id, 'payment.status': 'pending_qr', 'payment.qr.paymentLinkId': link.id },
            { $set: { 'payment.status': 'paid', 'payment.method': 'razorpay_qr', 'payment.amountDue': 0, 'payment.qr.status': 'paid', ...(pid ? { 'payment.razorpay.paymentId': String(pid) } : {}) } },
        );
        if (!r.modifiedCount) return false;
        // The customer's money is now with the platform (like any online payment); settlement pays out of escrow.
        await postEntries(`pay:${order._id}`, 'order.payment', [
            { account: 'gateway', direction: 'debit', amountPaise: total },
            { account: 'escrow', direction: 'credit', amountPaise: total },
        ], { orderId: order._id, meta: { source: 'payment_link', paymentId: pid } });
        await recordPaymentPaid(order._id, { paymentId: pid, paidPaise: total, source: 'webhook', method: 'razorpay_qr' });
        return true;
    };

    const collectQr = async (partnerId, orderId, customer = {}) => {
        const o = await load(partnerId, orderId);
        if (!LIVE.includes(o.orderStatus)) throw ApiError.conflict('Ask for payment after you have picked up the order.', { code: 'ILLEGAL_TRANSITION' });
        if (o.payment?.method === 'razorpay_qr' && o.payment.status === 'paid') return { ...view(o), shortUrl: o.payment.qr?.shortUrl, alreadyPaid: true };
        if (o.payment?.method !== 'cash') throw ApiError.badRequest('This order is not cash on delivery.');

        const reusable = (x) => x.payment?.status === 'pending_qr' && x.payment.qr?.paymentLinkId && x.payment.qr.shortUrl && new Date(x.payment.qr.expiresAt) > now();
        if (reusable(o)) return { shortUrl: o.payment.qr.shortUrl, paymentLinkId: o.payment.qr.paymentLinkId, expiresAt: o.payment.qr.expiresAt, amount: o.pricing.total };

        // Claim first so two taps cannot both create a link that could both be paid.
        const claim = await Order.updateOne(
            { _id: o._id, ...mine(partnerId), 'payment.method': 'cash', $or: [{ 'payment.status': 'cod_pending' }, { 'payment.status': 'pending_qr', 'payment.qr.expiresAt': { $lte: now() } }] },
            { $set: { 'payment.status': 'pending_qr', 'payment.qr': { status: 'creating' } } },
        );
        if (!claim.modifiedCount) {
            const again = await load(partnerId, orderId);
            if (reusable(again)) return { shortUrl: again.payment.qr.shortUrl, paymentLinkId: again.payment.qr.paymentLinkId, expiresAt: again.payment.qr.expiresAt, amount: again.pricing.total };
            throw ApiError.conflict('The payment link is being prepared. Try again in a moment.', { code: 'QR_BUSY' });
        }
        if (o.payment.status === 'pending_qr' && o.payment.qr?.paymentLinkId) await gateway.cancelPaymentLink(o.payment.qr.paymentLinkId).catch(() => false);
        try {
            const link = await gateway.createPaymentLink({
                amountPaise: toPaise(o.pricing.total), referenceId: String(o._id), description: `Order ${o.order_id || o._id}`,
                customer: { name: customer.name || o.customerName, phone: customer.phone || o.customerPhone },
            });
            await Order.updateOne({ _id: o._id }, { $set: { 'payment.qr': { paymentLinkId: link.id, shortUrl: link.shortUrl, status: 'created', expiresAt: link.expiresAt } } });
            return { shortUrl: link.shortUrl, paymentLinkId: link.id, expiresAt: link.expiresAt, amount: o.pricing.total };
        } catch (err) {
            await Order.updateOne({ _id: o._id, 'payment.status': 'pending_qr', 'payment.qr.status': 'creating' }, { $set: { 'payment.status': 'cod_pending' }, $unset: { 'payment.qr': '' } });
            logger.error(`QR link for order ${o._id} failed: ${err.message}`);
            throw ApiError.unavailable('Could not create the payment link right now. Collect cash or try again.');
        }
    };

    /** Ask the gateway and, if the customer has paid, record it. Safe to call as often as the app polls. */
    const paymentStatus = async (partnerId, orderId) => {
        let o = await load(partnerId, orderId);
        if (o.payment?.status === 'pending_qr' && o.payment.qr?.paymentLinkId) {
            try {
                const link = await gateway.fetchPaymentLink(o.payment.qr.paymentLinkId);
                if (await markPaid(o, link)) o = await load(partnerId, orderId);
            } catch (err) {
                logger.warn(`could not read payment link for ${o._id}: ${err.message}`);
            }
        }
        return view(o);
    };

    /** The customer will pay cash after all. Returns normally only when the order is back to plain cash-on-delivery. */
    const switchToCash = async (partnerId, orderId) => {
        const o = await load(partnerId, orderId);
        if (o.payment?.status !== 'pending_qr') return { switched: false };
        const linkId = o.payment.qr?.paymentLinkId;
        if (linkId) {
            const cancelled = await gateway.cancelPaymentLink(linkId);
            if (!cancelled) {
                // Could not stop it: find out whether it has been paid, and never take cash on top of a paid link.
                let link = null;
                try { link = await gateway.fetchPaymentLink(linkId); } catch { /* handled below */ }
                if (link && (await markPaid(o, link))) throw ApiError.conflict('The customer has already paid by QR. No cash is needed.', { code: 'ALREADY_PAID' });
                throw ApiError.conflict('Could not cancel the QR payment. Check the payment status, then try again.', { code: 'QR_NOT_CANCELLED' });
            }
        }
        await Order.updateOne({ _id: o._id, 'payment.status': 'pending_qr' }, { $set: { 'payment.status': 'cod_pending', 'payment.qr.status': 'cancelled' } });
        return { switched: true };
    };

    /** `payment_link.paid` from the gateway's webhook (already signature-checked by the caller). */
    const handlePaid = async (event) => {
        const link = event?.payload?.payment_link?.entity;
        const payment = event?.payload?.payment?.entity;
        if (!link?.id) return { handled: false };
        const order = await Order.findOne({ 'payment.qr.paymentLinkId': link.id }).select(FIELDS).lean();
        if (!order) return { handled: false, reason: 'unknown link' };
        const changed = await markPaid(order, link, payment?.id);
        return { handled: true, changed };
    };

    return { collectQr, paymentStatus, switchToCash, handlePaid };
};
