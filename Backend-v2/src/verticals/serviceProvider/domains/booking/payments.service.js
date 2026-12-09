import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { createRazorpayGateway, MIN_ONLINE_PAYMENT_PAISE } from '../../../../core/payments/razorpay.js';
import { postEntries } from '../../../../core/ledger/ledger.js';
import { creditWallet, debitWallet, getBalancePaise } from '../../../../core/wallet/wallet.js';
import { SVBooking } from './booking.model.js';
import { SVWorker } from '../worker/worker.model.js';
import { presentBooking } from './bookings.service.js';

/**
 * Getting paid for a finished job, and splitting the money.
 *
 * WHEN     after the job is `completed` (the customer has given the completion code), or when a customer cancelled late and owes a
 *          cancellation fee (the fee is then the amount; it is split like any price).
 *          The customer pays in the app (online) The customer pays in the app (online) OR the worker
 *          says they were paid in cash. ONE of them, once: both are a single conditional update on `payment.status: pending`.
 *          If the customer's online payment lands after the worker already took cash, the online payment is REFUNDED (never kept).
 * SPLIT    the final price F (booking + approved extras) -> commission C = F x the booking's own commission % (the admin's rate when it was
 *          booked), worker's share E = F - C. Whole paise; C rounds to the nearest paisa.
 *          ONLINE  the platform holds F (escrow); E goes to the worker's wallet (withdrawable), C is the platform's.
 *          CASH    the worker already holds F. They owe C: it is added to `duePaise`, and paid down from their wallet earnings at once
 *                  when there are any (netting), else by a cash deposit the admin records. At or over the cash limit: no new jobs.
 * SAFE     every ledger posting and wallet movement has a key made from the booking id, `settledAt` is set last, and a sweep finishes
 *          any settlement a crash left half done: running it twice pays once.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const verifySchema = z.object({ razorpay_order_id: z.string().min(5).max(80), razorpay_payment_id: z.string().min(5).max(80), razorpay_signature: z.string().min(10).max(200) }).strip();
const MAX_APPLIED = 200;
/** Money is owed for a finished job, or for a late cancellation (its fee is the booking's `finalPaise`). */
const payable = (b) => b.status === 'completed' || (b.status === 'cancelled' && b.finalPaise > 0);

/** The commission on `finalPaise` at `percent`, in whole paise. */
export const splitOf = (finalPaise, percent) => {
    const pct = Math.min(100, Math.max(0, Number(percent) || 0));
    const commissionPaise = Math.round((finalPaise * pct) / 100);
    return { commissionPaise, workerPaise: finalPaise - commissionPaise };
};

export const createPayments = ({ gateway = createRazorpayGateway(), dispatch, now = () => new Date(), log = logger } = {}) => {
    const tell = (type, id, spec) => dispatch.tell(type, id, spec);

    /** Adds `deltaPaise` to what a worker owes (negative pays it down, never below zero). A replay of the same `key` changes nothing. */
    const applyDue = async (workerId, deltaPaise, key) => {
        if (!deltaPaise) return false;
        const r = await SVWorker.updateOne(
            { _id: workerId, dueApplied: { $ne: key }, ...(deltaPaise < 0 ? { duePaise: { $gte: -deltaPaise } } : {}) },
            { $inc: { duePaise: deltaPaise }, $push: { dueApplied: { $each: [key], $slice: -MAX_APPLIED } } },
        );
        return r.modifiedCount > 0;
    };

    /** Pays down what the worker owes from their wallet, as far as it goes. */
    const netDue = async (workerId, key) => {
        const w = await SVWorker.findById(workerId).select('duePaise').lean();
        const due = w?.duePaise || 0;
        if (!due) return 0;
        const pay = Math.min(due, await getBalancePaise('WORKER', workerId));
        if (pay <= 0) return 0;
        await debitWallet('WORKER', workerId, pay, { key: `${key}:debit`, reason: 'Commission on cash jobs' });
        await postEntries(`${key}:ledger`, 'sv.net_due', [
            { account: 'worker', accountId: workerId, direction: 'debit', amountPaise: pay },
            { account: 'cod_cash', accountId: workerId, direction: 'credit', amountPaise: pay },
        ]);
        await applyDue(workerId, -pay, `${key}:due`);
        return pay;
    };

    /** The money side of a paid booking. Safe to run again and again. */
    const settle = async (bookingId) => {
        const b = await SVBooking.findById(bookingId).lean();
        if (!b || !payable(b) || b.payment?.status !== 'paid' || !['online', 'cash'].includes(b.payment.method) || b.payment.settledAt || !b.workerId) return { settled: false };
        const F = b.finalPaise;
        const { commissionPaise: C, workerPaise: E } = splitOf(F, b.rules?.commissionPercent);
        const key = `svsettle:${b._id}`;
        if (b.payment.method === 'online') {
            await postEntries(key, 'sv.settlement', [
                { account: 'escrow', direction: 'debit', amountPaise: F },
                { account: 'worker', accountId: b.workerId, direction: 'credit', amountPaise: E },
                { account: 'platform', direction: 'credit', amountPaise: C },
            ], { orderId: b._id });
            if (E > 0) await creditWallet('WORKER', b.workerId, E, { key: `${key}:worker`, reason: `Booking ${b.number}`, orderId: b._id });
        } else {
            await postEntries(key, 'sv.settlement', [
                { account: 'cod_cash', accountId: b.workerId, direction: 'debit', amountPaise: C },
                { account: 'platform', direction: 'credit', amountPaise: C },
            ], { orderId: b._id });
            await applyDue(b.workerId, C, `${key}:due`);
        }
        await netDue(b.workerId, `svnet:${b._id}`);
        await SVBooking.updateOne({ _id: b._id, 'payment.settledAt': null }, { $set: { 'payment.settledAt': now(), 'payment.commissionPaise': C, 'payment.workerPaise': E } });
        return { settled: true, commissionPaise: C, workerPaise: E };
    };

    const settleBacklog = async ({ limit = 50 } = {}) => {
        const rows = await SVBooking.find({ status: { $in: ['completed', 'cancelled'] }, finalPaise: { $gt: 0 }, 'payment.status': 'paid', 'payment.method': { $in: ['online', 'cash'] }, 'payment.settledAt': null }).select('_id').limit(limit).lean();
        let n = 0;
        for (const r of rows) {
            try { if ((await settle(r._id)).settled) n += 1; } catch (err) { log.error(`services settlement of ${r._id} failed: ${err.message}`); }
        }
        return n;
    };

    /** The one place a booking becomes paid. Returns the booking when THIS call paid it, null when it was already paid. */
    const markPaid = async (filter, { method, paymentId = '', orderId = '' }) => {
        const t = now();
        const b = await SVBooking.findOneAndUpdate(
            { ...filter, $or: [{ status: 'completed' }, { status: 'cancelled', finalPaise: { $gt: 0 } }], 'payment.status': 'pending' },
            { $set: { 'payment.status': 'paid', 'payment.method': method, 'payment.paymentId': paymentId, ...(orderId ? { 'payment.orderId': orderId } : {}), 'payment.paidAt': t }, $push: { history: { status: 'paid', at: t, by: method } } },
            { new: true },
        ).lean();
        if (!b) return null;
        await SVBooking.updateOne({ _id: b._id }, { $set: { 'payment.amountPaise': b.finalPaise } });
        return b;
    };
    const afterPaid = async (b) => {
        await settle(b._id).catch((e) => log.error(`services settlement of ${b._id} failed: ${e.message}`));
        await tell('WORKER', b.workerId, { title: 'Payment received', message: `${b.number}: ${b.payment.method === 'online' ? 'the customer paid online' : 'cash collected'}.`, category: 'sv_job', dedupeKey: `sv-paid-${b._id}`, data: { bookingId: String(b._id), kind: 'sv_job' } });
    };

    /** A captured online payment for a booking that was already paid another way goes back to the customer. */
    const refundStray = async (paymentId, finalPaise, why) => {
        const r = await gateway.refund(paymentId, finalPaise / 100, { reason: why });
        if (!r?.success) log.error(`services: refund of stray payment ${paymentId} failed: ${r?.error || 'unknown'} (needs a manual refund)`);
        return !!r?.success;
    };

    // ------------------------------------------------------------------ customer, online
    const mineCompleted = async (customerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid booking id');
        const b = await SVBooking.findOne({ _id: id, customerId: oid(customerId) }).lean();
        if (!b) throw ApiError.notFound('Booking not found');
        return b;
    };

    const startOnline = async (customerId, id) => {
        const b = await mineCompleted(customerId, id);
        if (b.payment?.status === 'paid') throw ApiError.conflict(b.payment.method === 'cash' ? 'This booking was paid in cash.' : 'This booking is already paid.', { code: 'ALREADY_PAID' });
        if (!payable(b)) throw ApiError.conflict('You can pay once the work is done.', { code: 'NOT_DONE' });
        if (b.finalPaise < MIN_ONLINE_PAYMENT_PAISE) throw ApiError.badRequest('This amount is too small to pay online. Please pay in cash.', { code: 'TOO_SMALL' });
        if (!(await gateway.isConfigured())) throw ApiError.unavailable('Online payment is not available right now. Please pay the professional in cash.', { code: 'GATEWAY_OFF' });
        const g = await gateway.createCheckoutOrder({ amountPaise: b.finalPaise, receipt: b.number });
        const upd = await SVBooking.updateOne({ _id: b._id, 'payment.status': 'pending' }, { $set: { 'payment.orderId': g.orderId } });
        if (!upd.matchedCount) throw ApiError.conflict('This booking was just paid.', { code: 'ALREADY_PAID' });
        return { key: g.key, orderId: g.orderId, amount: g.amount, currency: g.currency || 'INR' };
    };

    const verifyOnline = async (customerId, id, body) => {
        const p = (() => { const r = verifySchema.safeParse(body); if (!r.success) throw ApiError.badRequest('The payment details are incomplete.'); return r.data; })();
        const b = await mineCompleted(customerId, id);
        if (b.payment?.status === 'paid' && b.payment.method === 'online' && b.payment.paymentId === p.razorpay_payment_id) return presentBooking(b); // a repeat of the same confirmation
        // Before anything else (even a refund) the payment must be PROVEN to be this booking's: its order, a valid signature, the right amount.
        // Otherwise anyone could name somebody else's payment and have it refunded.
        if (!b.payment?.orderId || b.payment.orderId !== p.razorpay_order_id) throw ApiError.badRequest('This payment does not belong to this booking.', { code: 'ORDER_MISMATCH' });
        if (!(await gateway.verifySignature(p.razorpay_order_id, p.razorpay_payment_id, p.razorpay_signature))) throw ApiError.badRequest('The payment could not be verified.', { code: 'BAD_SIGNATURE' });
        const pay = await gateway.fetchPayment(p.razorpay_payment_id).catch(() => null);
        if (!pay || pay.order_id !== p.razorpay_order_id || Number(pay.amount) !== b.finalPaise || !['captured', 'authorized'].includes(pay.status)) {
            throw ApiError.badRequest('The amount paid does not match this booking.', { code: 'PAYMENT_MISMATCH' });
        }
        if (!payable(b)) throw ApiError.conflict('You can pay once the work is done.', { code: 'NOT_DONE' });
        const paid = b.payment.status === 'paid' ? null : await markPaid({ _id: b._id, customerId: oid(customerId), 'payment.orderId': p.razorpay_order_id }, { method: 'online', paymentId: p.razorpay_payment_id });
        if (!paid) {
            const cur = await SVBooking.findById(b._id).lean();
            if (cur.payment.status === 'paid' && cur.payment.method === 'online' && cur.payment.paymentId === p.razorpay_payment_id) return presentBooking(cur);
            // the booking was paid another way first: this (valid, captured) payment goes back to the customer
            const refunded = await refundStray(p.razorpay_payment_id, b.finalPaise, `Booking was already paid ${cur.payment.method === 'cash' ? 'in cash' : 'online'}`);
            throw ApiError.conflict(`This booking was already paid${cur.payment.method === 'cash' ? ' in cash' : ''}.${refunded ? ' Your online payment is being refunded.' : ' Please contact support to get your online payment back.'}`, { code: 'ALREADY_PAID' });
        }
        await afterPaid(paid);
        return presentBooking(await SVBooking.findById(paid._id).lean());
    };

    /** Razorpay's own notice that a payment was captured: covers a customer whose app closed right after paying. Never throws for an event it does not need. */
    const handleWebhook = async (rawBody, signature) => {
        if (!(await gateway.verifyWebhook(rawBody, signature))) throw ApiError.badRequest('Invalid signature');
        let ev;
        try { ev = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); } catch { throw ApiError.badRequest('Bad webhook body'); }
        if (ev?.event !== 'payment.captured') return { handled: false };
        const pay = ev.payload?.payment?.entity;
        if (!pay?.order_id || !pay.id) return { handled: false };
        const b = await SVBooking.findOne({ 'payment.orderId': pay.order_id }).lean();
        if (!b) return { handled: false }; // another vertical's payment
        if (b.payment.status === 'paid') {
            if (b.payment.method === 'cash') await refundStray(pay.id, Number(pay.amount) || b.finalPaise, 'Booking was already paid in cash');
            return { handled: true };
        }
        if (Number(pay.amount) !== b.finalPaise) { log.error(`services webhook: ${pay.id} paid ${pay.amount}, booking ${b.number} needs ${b.finalPaise}`); return { handled: false }; }
        const paid = await markPaid({ _id: b._id, 'payment.orderId': pay.order_id }, { method: 'online', paymentId: pay.id });
        if (paid) await afterPaid(paid);
        return { handled: true };
    };

    // ------------------------------------------------------------------ worker, cash
    const cashCollected = async (workerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid job id');
        const b0 = await SVBooking.findOne({ _id: id, workerId: oid(workerId) }).lean();
        if (!b0) throw ApiError.notFound('Job not found');
        if (b0.payment?.status === 'paid') {
            if (b0.payment.method === 'cash') return presentBooking(b0, { forWorker: true }); // a repeat tap
            throw ApiError.conflict('The customer already paid online.', { code: 'ALREADY_PAID' });
        }
        if (!payable(b0)) throw ApiError.conflict('Collect payment once the job is completed with the customer\'s code.', { code: 'NOT_DONE' });
        const paid = await markPaid({ _id: b0._id, workerId: oid(workerId) }, { method: 'cash' });
        if (!paid) {
            const cur = await SVBooking.findById(b0._id).lean();
            if (cur.payment.status === 'paid' && cur.payment.method === 'cash') return presentBooking(cur, { forWorker: true });
            throw ApiError.conflict('The customer just paid online.', { code: 'ALREADY_PAID' });
        }
        await settle(paid._id).catch((e) => log.error(`services settlement of ${paid._id} failed: ${e.message}`));
        await tell('USER', paid.customerId, { title: 'Payment received', message: `Thank you. ₹${paid.finalPaise / 100} was paid in cash for ${paid.service.name}.`, category: 'sv_booking', dedupeKey: `sv-cash-${paid._id}`, data: { bookingId: String(paid._id) } });
        return presentBooking(await SVBooking.findById(paid._id).lean(), { forWorker: true });
    };

    return { startOnline, verifyOnline, handleWebhook, cashCollected, settle, settleBacklog, netDue, applyDue };
};
