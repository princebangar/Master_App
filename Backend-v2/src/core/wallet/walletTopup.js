import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { logger } from '../../platform/logger/logger.js';
import { razorpay as defaultGateway, MIN_ONLINE_PAYMENT_PAISE } from '../payments/razorpay.js';
import { postEntries, fromPaise } from '../ledger/ledger.js';
import { credit, getBalance, getSummary, listMoves } from './customerWallet.js';

/**
 * Adding money to a customer's wallet through the payment gateway.
 *
 *   createOrder  the app asks to add Rs X: we remember the gateway order (who, how many PAISE) and hand back what the
 *                payment sheet needs. The amount is chosen here, once; the app's later "I paid" cannot change it.
 *   verify       the app says "I paid". Credited only when ALL of these hold: the order is this customer's, the signature
 *                matches, the gateway itself says the payment is CAPTURED for this order and for exactly the stored
 *                paise. (A signature proves the checkout happened; it says nothing about the amount.)
 *
 * Once only, however many times and however fast verify is called: the wallet move is keyed `topup:<paymentId>` (a repeat
 * changes nothing, see customerWallet.js), a gateway payment id can sit on ONE wallet ever (unique index), and the ledger
 * posting is keyed too. Money is held as integer paise in the top-up record and the ledger; the wallet keeps rupees (its
 * collection's unit), so a top-up must be a whole number of paise.
 */
const topupSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        razorpayOrderId: { type: String, required: true, unique: true },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        status: { type: String, enum: ['created', 'credited'], default: 'created' },
        razorpayPaymentId: { type: String, default: null },
        creditedAt: { type: Date, default: null },
    },
    { collection: 'payment_wallet_topups', timestamps: true },
);
export const WalletTopup = mongoose.models.WalletTopup || mongoose.model('WalletTopup', topupSchema);

export const TOPUP_MIN_PAISE = Math.max(MIN_ONLINE_PAYMENT_PAISE, 100); // Rs 1
export const TOPUP_MAX_PAISE = 50_000 * 100; // Rs 50,000, what the app's own form allows

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const text = (v, max = 200) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

/** A rupee amount from a request body as whole paise, or a 400. Only a number or a plain decimal string is an amount. */
export const parseTopupAmount = (raw) => {
    const ok = (typeof raw === 'number' && Number.isFinite(raw)) || (typeof raw === 'string' && /^\d{1,7}(\.\d{1,2})?$/.test(raw.trim()));
    if (!ok) throw ApiError.badRequest('Enter a valid amount');
    const rupees = Number(raw);
    const paise = Math.round(rupees * 100);
    if (Math.abs(paise / 100 - rupees) > 1e-9) throw ApiError.badRequest('Amount can have at most two decimal places');
    if (paise < TOPUP_MIN_PAISE) throw ApiError.badRequest(`Minimum amount is Rs ${TOPUP_MIN_PAISE / 100}`);
    if (paise > TOPUP_MAX_PAISE) throw ApiError.badRequest(`Maximum amount is Rs ${(TOPUP_MAX_PAISE / 100).toLocaleString('en-IN')}`);
    return paise;
};

const toTransaction = (t) => ({
    id: String(t._id), _id: String(t._id), type: t.type, kind: t.kind, amount: t.amount, status: t.status || 'Completed',
    title: t.title || '', description: t.description || '', metadata: t.metadata || {},
    razorpayOrderId: t.razorpayOrderId || null, razorpayPaymentId: t.razorpayPaymentId || null, createdAt: t.createdAt,
});

const ORDER_MODELS = ['FoodOrder', 'QCOrder'];

/**
 * The order number the customer knows (FOD-..., QCO-...) for rows that only carry the order's database id. Looked up when the
 * list is read, so older rows get it too. The order models are found by name (core does not import a vertical); an id that
 * matches none keeps no number.
 */
const withOrderNumbers = async (rows) => {
    const ids = [...new Set(rows.map((r) => String(r.metadata?.orderId || '')).filter((x) => /^[a-f0-9]{24}$/i.test(x)))];
    if (!ids.length) return rows;
    const found = await Promise.all(ORDER_MODELS.map((name) => mongoose.models[name]?.find({ _id: { $in: ids.map(oid) } }).select('order_id').lean() ?? []));
    const numbers = new Map(found.flat().map((o) => [String(o._id), o.order_id]));
    return rows.map((r) => {
        const orderNumber = numbers.get(String(r.metadata?.orderId || ''));
        return orderNumber ? { ...r, orderNumber } : r;
    });
};

/**
 * `onCredited({ userId, amountPaise, paymentId })` runs after every successful credit (also a replayed one, so a crash
 * between the credit and the hook is healed by the retry); a vertical uses it for a top-up bonus. It must be idempotent
 * by paymentId. It may return `{ bonus, balance }`. A failing hook never fails the top-up.
 */
export const createWalletTopup = ({ gateway = defaultGateway, config = defaultConfig, log = logger, onCredited = null } = {}) => {
    const mock = config.payments?.mockGateway === true;

    const createOrder = async (userId, rawAmount) => {
        const amountPaise = parseTopupAmount(rawAmount);
        if (!(mock || (await gateway.isConfigured()))) throw ApiError.unavailable('Online payments are not available right now. Please try again later.');
        let order;
        try {
            order = await gateway.createCheckoutOrder({ amountPaise, receipt: `wallet_${String(userId).slice(-10)}` });
        } catch (err) {
            log.error(`wallet top-up: could not create gateway order: ${err.message}`);
            throw ApiError.unavailable('Could not start the payment. Please try again.');
        }
        if (!order?.orderId || Number(order.amount) !== amountPaise) throw ApiError.unavailable('Could not start the payment. Please try again.');
        await WalletTopup.create({ userId: oid(userId), razorpayOrderId: String(order.orderId), amountPaise });
        return {
            razorpay: { key: order.key, orderId: String(order.orderId), amount: amountPaise, currency: order.currency || 'INR' },
            amount: fromPaise(amountPaise),
        };
    };

    const verify = async (userId, body = {}) => {
        const orderId = text(body.razorpayOrderId);
        const paymentId = text(body.razorpayPaymentId);
        const signature = text(body.razorpaySignature, 500);
        if (!orderId || !paymentId || !signature) throw ApiError.badRequest('Payment details are missing');

        const topup = await WalletTopup.findOne({ razorpayOrderId: orderId, userId: oid(userId) }).lean();
        if (!topup) throw ApiError.badRequest('Payment does not belong to this account');
        const done = async (duplicate) => ({ duplicate, amount: fromPaise(topup.amountPaise), balance: await getBalance(userId) });

        if (topup.status === 'credited') {
            if (topup.razorpayPaymentId !== paymentId) throw ApiError.conflict('This order was already paid with another payment', { code: 'TOPUP_ALREADY_PAID' });
            return done(true);
        }

        if (!(await gateway.verifySignature(orderId, paymentId, signature))) throw ApiError.badRequest('Payment verification failed');

        if (!(mock && paymentId.startsWith('mock_'))) {
            let remote;
            try { remote = await gateway.fetchPayment(paymentId); } catch {
                throw ApiError.unavailable('Could not confirm the payment with the gateway. If money was deducted it will be reconciled automatically.');
            }
            if (remote?.order_id !== orderId) throw ApiError.badRequest('Payment does not belong to this order');
            if (remote?.status !== 'captured') throw ApiError.badRequest('Payment has not been completed');
            if (!Number.isSafeInteger(Number(remote.amount)) || Number(remote.amount) !== topup.amountPaise) {
                log.error(`wallet top-up ${orderId}: gateway amount ${remote?.amount} != expected ${topup.amountPaise}`);
                throw ApiError.badRequest('Paid amount does not match the top-up. Please contact support.');
            }
        }

        const { moved, rupees, extra } = await creditTopup(topup, paymentId, 'verify');
        return { duplicate: moved.duplicate, amount: rupees, balance: extra?.balance ?? moved.balance, ...(extra?.bonus ? { bonus: extra.bonus } : {}) };
    };

    /**
     * Credit one top-up. Shared by the app's verify call and the gateway's webhook, so a customer whose app died after paying still gets
     * the money. Every step is keyed by the payment id, so running it from both paths (or twice from one) credits once.
     */
    const creditTopup = async (topup, paymentId, source) => {
        const userId = String(topup.userId);
        const rupees = fromPaise(topup.amountPaise);
        const moved = await credit(userId, rupees, {
            referenceKey: `topup:${paymentId}`, type: 'addition', title: 'Wallet top-up', description: 'Added money to wallet',
            razorpayOrderId: topup.razorpayOrderId, razorpayPaymentId: paymentId, metadata: { source: 'wallet_topup', topupId: String(topup._id), via: source },
        });
        // The ledger posting is keyed too, so it is safe on every path (including a retry after a crash between the two writes).
        await postEntries(`wallet-topup:${paymentId}`, 'wallet.topup', [
            { account: 'gateway', direction: 'debit', amountPaise: topup.amountPaise },
            { account: 'customer', accountId: oid(userId), direction: 'credit', amountPaise: topup.amountPaise },
        ], { meta: { orderId: topup.razorpayOrderId, paymentId } });
        let extra = null;
        if (onCredited) {
            try { extra = await onCredited({ userId, amountPaise: topup.amountPaise, paymentId }); } catch (err) { log.error(`wallet top-up hook failed for ${paymentId}: ${err.message}`); }
        }
        await WalletTopup.updateOne({ _id: topup._id, status: 'created' }, { $set: { status: 'credited', razorpayPaymentId: paymentId, creditedAt: new Date() } });
        return { moved, rupees, extra };
    };

    /**
     * A payment the gateway says it captured (webhook `payment.captured`) that may be a wallet top-up. Credits it exactly as verify would,
     * after checking the gateway's own figures: captured, for this top-up's order, for exactly the amount we asked for.
     * Returns { handled:false } when the payment is not a top-up of ours, so the caller can try something else.
     */
    const settleCaptured = async (payment = {}) => {
        const orderId = text(payment.order_id);
        const paymentId = text(payment.id);
        if (!orderId || !paymentId) return { handled: false };
        const topup = await WalletTopup.findOne({ razorpayOrderId: orderId }).lean();
        if (!topup) return { handled: false, reason: 'not a wallet top-up' };
        if (topup.status === 'credited') return { handled: true, changed: false };
        if (payment.status !== 'captured') return { handled: false, reason: 'not captured yet' };
        if (!Number.isSafeInteger(Number(payment.amount)) || Number(payment.amount) !== topup.amountPaise) {
            log.error(`wallet top-up ${orderId}: webhook amount ${payment.amount} != expected ${topup.amountPaise}; not credited`);
            return { handled: false, reason: 'amount mismatch' };
        }
        const { moved } = await creditTopup(topup, paymentId, 'webhook');
        return { handled: true, changed: !moved.duplicate };
    };

    /** What the wallet screen shows: balance and the newest `limit` movements, newest first. */
    const wallet = async (userId, { limit = 200 } = {}) => {
        const n = Math.min(Math.max(Number(limit) || 200, 1), 500);
        const [summary, { rows }] = await Promise.all([getSummary(userId), listMoves(userId, { limit: n })]);
        return { balance: summary.balance, referralEarnings: summary.referralEarnings, transactions: rows.map(toTransaction) };
    };

    const transactions = async (userId, { page = 1, limit = 20 } = {}) => {
        const lim = Math.min(Math.max(Math.floor(Number(limit)) || 20, 1), 100);
        const pg = Math.max(Math.floor(Number(page)) || 1, 1);
        const { rows, total } = await listMoves(userId, { skip: (pg - 1) * lim, limit: lim });
        return { transactions: await withOrderNumbers(rows.map(toTransaction)), pagination: { page: pg, limit: lim, total, pages: Math.ceil(total / lim) || 1 } };
    };

    return { createOrder, verify, wallet, transactions, settleCaptured };
};
