import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { round2 } from '../../../../core/pricing/money.js';
import { toPaise, fromPaise, postEntries } from '../../../../core/ledger/ledger.js';
import { capturedAmountMatches } from '../../../../core/payments/capturedAmount.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { getBalancePaise, WalletTransaction } from '../../../../core/wallet/wallet.js';
import { requestPayout, listPayouts } from '../../../../core/wallet/payout.js';
import { get as getSetting } from '../../../../core/settings/resolver.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { rupeesToPaise, minimumPayoutPaise, BANK_CHANGE_HOLD_MS } from '../partner/partnerFinance.service.js';

/**
 * The rider's money: wallet, earnings, withdrawals, handing in cash by card/UPI, the cash limit, the pocket statement.
 *
 *   Earnings wallet   integer paise in core/wallet, credited when a delivered order settles. `pocketBalance` is what can be
 *                     withdrawn: the wallet minus the cash the rider still holds for the platform (so a rider cannot cash out
 *                     earnings while sitting on customers' money).
 *   Cash in hand      rupees on the rider (slice 1), grows when cash is collected. Handing it in by Razorpay shrinks it.
 *   Withdraw          the amount in rupees, exact to the paisa, at least the platform minimum (setting finance.minimumWithdrawal),
 *                     bank details present, and not within 24 hours of changing them. One request waits at a time.
 *   Deposit           POST deposit/order makes a gateway order for at most the cash in hand; deposit/verify checks the signature,
 *                     asks the GATEWAY what was really paid (status and amount; the app's `amount` is ignored), and reduces
 *                     the cash in hand once. A repeat verify, or the same payment on a second order, changes nothing.
 */
const depositSchema = new mongoose.Schema(
    {
        partnerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        amountPaise: { type: Number, required: true, min: 100, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        razorpayOrderId: { type: String, required: true, unique: true },
        razorpayPaymentId: { type: String, default: undefined },
        status: { type: String, enum: ['created', 'paid'], default: 'created' },
        paidAt: { type: Date, default: null },
        postedAt: { type: Date, default: null },
    },
    { collection: 'rider_cash_deposits', timestamps: true },
);
depositSchema.index({ razorpayPaymentId: 1 }, { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } });
export const RiderCashDeposit = mongoose.models.RiderCashDeposit || mongoose.model('RiderCashDeposit', depositSchema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const DELIVERED = ORDER_STATUS.DELIVERED;
const IST = 5.5 * 3600_000;
const paging = (q, def = 20, max = 100) => ({ page: Math.max(1, Math.floor(Number(q.page)) || 1), limit: Math.min(max, Math.max(1, Math.floor(Number(q.limit)) || def)) });

export const createRiderMoney = ({ gateway = defaultGateway, Partner = FoodDeliveryPartner, now = () => new Date() } = {}) => {
    const partner = async (id) => {
        const p = await Partner.findOne({ _id: oid(id), deletedAt: null }).lean();
        if (!p) throw ApiError.notFound('Account not found');
        return p;
    };

    const cashLimit = async (p) => {
        const limit = Number((await getSetting('finance.cashLimit', { partnerId: String(p._id), vertical: 'food' })).value) || 0;
        const cash = round2(p.cashInHand || 0);
        return { hasCashLimit: limit > 0, totalCashLimit: limit, cashInHand: cash, availableCashLimit: limit > 0 ? Math.max(0, round2(limit - cash)) : 0, limitReached: limit > 0 && cash >= limit };
    };

    /** Bonus = a wallet credit that is not tied to an order and is not a rejected withdrawal coming back. */
    const bonusFilter = (id, from, to) => ({ ownerType: 'DELIVERY_PARTNER', ownerId: oid(id), type: 'credit', orderId: null, reason: { $not: /^Withdrawal rejected/ }, ...(from ? { createdAt: { $gte: from, $lt: to } } : {}) });
    const bonusTotalPaise = async (id, from, to) => (await WalletTransaction.aggregate([{ $match: bonusFilter(id, from, to) }, { $group: { _id: null, t: { $sum: '$amountPaise' } } }]))[0]?.t || 0;

    const holdbackPaise = (p) => Math.max(0, toPaise(p.cashInHand || 0));

    // ------------------------------------------------------------------ transactions
    const transactions = async (id, q = {}) => {
        const { page, limit } = paging(q, 50, 200);
        const type = ['payment', 'withdrawal', 'deposit', 'bonus'].includes(q.type) ? q.type : null;
        const out = [];
        if (!type || type === 'payment' || type === 'bonus') {
            const filter = { ownerType: 'DELIVERY_PARTNER', ownerId: oid(id), type: 'credit' };
            const rows = await WalletTransaction.find(filter).sort({ createdAt: -1 }).limit(limit * page).lean();
            for (const r of rows) {
                const bonus = !r.orderId;
                if (bonus && /^Withdrawal rejected/.test(r.reason || '')) continue; // the money coming back, not a bonus
                if ((type === 'bonus') !== bonus && type) continue;
                out.push({ _id: r._id, id: r._id, type: bonus ? 'bonus' : 'payment', amount: fromPaise(r.amountPaise), status: 'Completed', description: r.reason || (bonus ? 'Bonus' : 'Delivery earning'), orderId: r.orderId || undefined, date: r.createdAt, createdAt: r.createdAt });
            }
        }
        if (!type || type === 'withdrawal') {
            const { rows } = await listPayouts('DELIVERY_PARTNER', id, { page: 1, limit: limit * page });
            for (const r of rows) {
                out.push({ _id: r._id, id: r._id, type: 'withdrawal', amount: fromPaise(r.amountPaise), status: { pending: 'Pending', approved: 'Approved', processed: 'Processed', rejected: 'Rejected', cancelled: 'Cancelled' }[r.status] || r.status, description: 'Withdrawal', date: r.createdAt, createdAt: r.createdAt, processedAt: r.processedAt, failureReason: r.rejectionReason || null, reference: r.reference || '' });
            }
        }
        if (!type || type === 'deposit') {
            const rows = await RiderCashDeposit.find({ partnerId: oid(id), status: 'paid' }).sort({ paidAt: -1 }).limit(limit * page).lean();
            for (const r of rows) out.push({ _id: r._id, id: r._id, type: 'deposit', amount: fromPaise(r.amountPaise), status: 'Completed', description: 'Cash handed in', date: r.paidAt, createdAt: r.paidAt });
        }
        out.sort((a, b) => new Date(b.date) - new Date(a.date));
        return out.slice((page - 1) * limit, page * limit);
    };

    const wallet = async (id, q = {}) => {
        const p = await partner(id);
        const balance = await getBalancePaise('DELIVERY_PARTNER', id);
        const limit = await cashLimit(p);
        const withdrawable = Math.max(0, balance - holdbackPaise(p));
        const payouts = await listPayouts('DELIVERY_PARTNER', id, { page: 1, limit: 100 });
        const processed = payouts.rows.filter((r) => r.status === 'processed');
        const pending = payouts.rows.filter((r) => ['pending', 'approved'].includes(r.status)).reduce((a, r) => a + r.amountPaise, 0);
        const last = processed[0];
        return {
            wallet: {
                balance: fromPaise(balance), pocketBalance: fromPaise(withdrawable), pendingWithdrawal: fromPaise(pending),
                totalWithdrawn: fromPaise(processed.reduce((a, r) => a + r.amountPaise, 0)), totalBonus: fromPaise(await bonusTotalPaise(id)),
                ...limit, deliveryWithdrawalLimit: (await minimumPayoutPaise()) / 100,
                lastPayout: last ? { amount: fromPaise(last.amountPaise), date: last.processedAt } : null,
                transactions: await transactions(id, q),
            },
        };
    };

    const cashLimitView = async (id) => ({ ...(await cashLimit(await partner(id))) });

    // ------------------------------------------------------------------ withdraw
    const withdraw = async (id, body) => {
        const paise = rupeesToPaise(body?.amount);
        if (paise === null) throw ApiError.badRequest('Enter the amount in rupees, with at most two decimals');
        const p = await partner(id);
        if (p.status !== 'approved') throw ApiError.forbidden('Withdrawals are only open to approved riders');
        const b = p.bank || {};
        if (!b.accountNumber || !b.ifscCode || !b.accountHolderName) throw ApiError.badRequest('Add your bank details first', { code: 'BANK_REQUIRED' });
        if (p.bankUpdatedAt && now().getTime() - new Date(p.bankUpdatedAt).getTime() < BANK_CHANGE_HOLD_MS) {
            throw ApiError.conflict('You changed your bank details recently. For your safety, withdrawals reopen 24 hours after a change.', { code: 'BANK_RECENTLY_CHANGED' });
        }
        const req = await requestPayout({
            ownerType: 'DELIVERY_PARTNER', ownerId: id, amountPaise: paise, minPaise: await minimumPayoutPaise(), holdbackPaise: holdbackPaise(p),
            bank: { accountHolderName: b.accountHolderName, accountNumber: b.accountNumber, ifscCode: b.ifscCode, bankName: b.bankName || '', upiId: b.upiId || '' },
        });
        return { withdrawal: { id: req._id, _id: req._id, amount: fromPaise(req.amountPaise), status: 'Pending', requestedAt: req.createdAt } };
    };

    // ------------------------------------------------------------------ handing in cash
    const depositOrder = async (id, body) => {
        const paise = rupeesToPaise(body?.amount);
        if (paise === null || paise < 100) throw ApiError.badRequest('Enter an amount of at least ₹1, with at most two decimals');
        const p = await partner(id);
        if (paise > holdbackPaise(p)) throw ApiError.badRequest(`You can hand in at most the cash you hold (₹${round2(p.cashInHand || 0)})`, { code: 'ABOVE_CASH_IN_HAND' });
        if ((await RiderCashDeposit.countDocuments({ partnerId: p._id, status: 'created', createdAt: { $gt: new Date(now().getTime() - 3600_000) } })) >= 5) {
            throw ApiError.tooMany('Too many unfinished payments. Complete one or wait an hour.');
        }
        let g;
        try {
            g = await gateway.createCheckoutOrder({ amountPaise: paise, receipt: `dep_${String(p._id).slice(-8)}_${now().getTime()}` });
        } catch (err) {
            logger.error(`deposit order failed for ${p._id}: ${err.message}`);
            throw ApiError.unavailable('Could not start the payment right now. Please try again.');
        }
        await RiderCashDeposit.create({ partnerId: p._id, amountPaise: paise, razorpayOrderId: g.orderId });
        return { razorpay: { key: g.key, orderId: g.orderId, amount: g.amount, currency: g.currency || 'INR' } };
    };

    const depositVerify = async (id, body) => {
        const orderId = String(body?.razorpay_order_id || '');
        const paymentId = String(body?.razorpay_payment_id || '');
        if (!orderId || !paymentId || typeof body?.razorpay_signature !== 'string') throw ApiError.badRequest('Payment details are missing');
        const dep = await RiderCashDeposit.findOne({ razorpayOrderId: orderId, partnerId: oid(id) }).lean();
        if (!dep) throw ApiError.notFound('Payment not found');
        if (dep.status === 'paid') {
            if (dep.razorpayPaymentId !== paymentId) throw ApiError.conflict('This payment was already recorded.');
            await post(dep); // finishes the ledger entry if an earlier attempt stopped before it
            return { deposit: { amount: fromPaise(dep.amountPaise), status: 'Completed' }, alreadyApplied: true };
        }
        if (!(await gateway.verifySignature(orderId, paymentId, body.razorpay_signature))) throw ApiError.badRequest('Payment signature is not valid');
        let remote;
        try { remote = await gateway.fetchPayment(paymentId); } catch { throw ApiError.unavailable('Could not confirm the payment with the gateway. If money was deducted it will be reconciled.'); }
        if (remote?.order_id && remote.order_id !== orderId) throw ApiError.badRequest('Payment does not belong to this order');
        if (!['captured'].includes(remote?.status) || !capturedAmountMatches(remote.amount, fromPaise(dep.amountPaise)).matches) {
            throw ApiError.badRequest('The payment was not completed for the full amount');
        }

        const session = await mongoose.startSession();
        let claimed = null;
        try {
            await session.withTransaction(async () => {
                claimed = await RiderCashDeposit.findOneAndUpdate({ _id: dep._id, status: 'created' }, { $set: { status: 'paid', razorpayPaymentId: paymentId, paidAt: now() } }, { new: true, session }).lean();
                if (!claimed) return;
                // Never below zero: if the cash was already reduced some other way, the deposit still settles what is left.
                await Partner.updateOne({ _id: dep.partnerId }, [{ $set: { cashInHand: { $max: [0, { $subtract: ['$cashInHand', fromPaise(dep.amountPaise)] }] } } }], { session });
            });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('This payment was already recorded.');
            throw err;
        } finally {
            await session.endSession();
        }
        if (!claimed) return { deposit: { amount: fromPaise(dep.amountPaise), status: 'Completed' }, alreadyApplied: true };
        await post(claimed);
        return { deposit: { amount: fromPaise(claimed.amountPaise), status: 'Completed' }, alreadyApplied: false };
    };

    async function post(dep) {
        await postEntries(`cashdeposit:rzp:${dep._id}`, 'rider.cash_deposit', [
            { account: 'gateway', direction: 'debit', amountPaise: dep.amountPaise },
            { account: 'cod_cash', accountId: dep.partnerId, direction: 'credit', amountPaise: dep.amountPaise },
        ], { meta: { method: 'razorpay', paymentId: dep.razorpayPaymentId } });
        await RiderCashDeposit.updateOne({ _id: dep._id, postedAt: null }, { $set: { postedAt: now() } });
    }

    // ------------------------------------------------------------------ earnings and trips
    const earned = (o) => (o.orderStatus === DELIVERED ? round2(o.riderTotalPayout || 0) : 0); // a cancelled trip pays nothing
    const CANCELLED = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'];
    const tripRow = (o) => ({
        _id: o._id, id: o._id, orderId: o.order_id || o.orderId, status: o.orderStatus === DELIVERED ? 'Completed' : CANCELLED.includes(o.orderStatus) ? 'Cancelled' : o.orderStatus, cancelled: CANCELLED.includes(o.orderStatus),
        restaurantName: o.restaurantId?.restaurantName || '', paymentMethod: o.payment?.method, orderTotal: o.pricing?.total, amount: o.pricing?.total,
        deliveryEarning: earned(o), earningAmount: earned(o), payout: earned(o), riderTotalPayout: earned(o),
        codCollectedAmount: o.orderStatus === DELIVERED && o.payment?.method === 'cash' ? round2(o.pricing?.total || 0) : 0, time: o.deliveryState?.deliveredAt || o.updatedAt || o.createdAt, orderTime: o.createdAt,
        orderItems: (o.items || []).map((i) => ({ name: i.name, quantity: i.quantity })),
    });

    const range = (q) => {
        const ist = new Date(now().getTime() + IST);
        const todayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST);
        const dow = (ist.getUTCDay() + 6) % 7; // Monday = 0
        const period = ['today', 'week', 'month', 'all'].includes(q.period) ? q.period : 'week';
        const from = period === 'all' ? new Date(0) : period === 'today' ? todayStart : period === 'week' ? new Date(todayStart.getTime() - dow * 86400_000) : new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST);
        return { period, from, to: new Date(todayStart.getTime() + 86400_000) };
    };

    const delivered = (id, from, to, limit) => FoodOrder.find({ 'dispatch.deliveryPartnerId': oid(id), orderStatus: DELIVERED, 'deliveryState.deliveredAt': { $gte: from, $lt: to } })
        .populate('restaurantId', 'restaurantName').select('order_id orderId orderStatus pricing payment riderTotalPayout deliveryState createdAt items restaurantId').sort({ 'deliveryState.deliveredAt': -1 }).limit(limit).lean();

    const earnings = async (id, q = {}) => {
        await partner(id);
        const { period, from, to } = range(q);
        const rows = await delivered(id, from, to, 5000);
        const total = round2(rows.reduce((a, o) => a + (o.riderTotalPayout || 0), 0));
        const bonus = fromPaise(await bonusTotalPaise(id, from, to));
        return { period, summary: { totalEarnings: total, totalOrders: rows.length, totalTrips: rows.length, totalBonus: bonus, grandTotal: round2(total + bonus), from, to }, totalEarnings: total, totalBonus: bonus, totalTrips: rows.length };
    };

    const tripHistory = async (id, q = {}) => {
        await partner(id);
        const { page, limit } = paging(q);
        // `status`: completed (default) | cancelled (orders this rider had accepted that were then called off) | all.
        const want = ['completed', 'cancelled', 'all'].includes(String(q.status || '').toLowerCase()) ? String(q.status).toLowerCase() : 'completed';
        const filter = { 'dispatch.deliveryPartnerId': oid(id), orderStatus: want === 'completed' ? DELIVERED : want === 'cancelled' ? { $in: CANCELLED } : { $in: [DELIVERED, ...CANCELLED] } };
        const [rows, total] = await Promise.all([
            FoodOrder.find(filter).populate('restaurantId', 'restaurantName').sort(want === 'completed' ? { 'deliveryState.deliveredAt': -1 } : { updatedAt: -1 }).skip((page - 1) * limit).limit(limit)
                .select('order_id orderId orderStatus pricing payment riderTotalPayout deliveryState createdAt updatedAt items restaurantId deliveryAddress').lean(),
            FoodOrder.countDocuments(filter),
        ]);
        const trips = rows.map(tripRow);
        return { trips, data: trips, meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    };

    /** The week's trips and money for the pocket screen. `date` is any moment in the week wanted (Monday to Sunday, Indian time). */
    const pocketDetails = async (id, q = {}) => {
        await partner(id);
        const at = q.date && !Number.isNaN(Date.parse(q.date)) ? new Date(q.date) : now();
        const ist = new Date(at.getTime() + IST);
        const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST);
        const from = new Date(dayStart.getTime() - ((ist.getUTCDay() + 6) % 7) * 86400_000);
        const to = new Date(from.getTime() + 7 * 86400_000);
        const limit = Math.min(2000, Math.max(1, Math.floor(Number(q.limit)) || 2000));
        const rows = await delivered(id, from, to, limit);
        const trips = rows.map(tripRow);
        const payment = trips.map((t) => ({ orderId: t.orderId, amount: t.deliveryEarning, date: t.time, type: 'payment' }));
        const totalEarning = round2(trips.reduce((a, t) => a + t.deliveryEarning, 0));
        const bonusRows = await WalletTransaction.find(bonusFilter(id, from, to)).sort({ createdAt: -1 }).limit(500).lean();
        const bonus = bonusRows.map((r) => ({ _id: r._id, amount: fromPaise(r.amountPaise), date: r.createdAt, type: 'bonus', description: r.reason || 'Bonus' }));
        const totalBonus = round2(bonus.reduce((a, b) => a + b.amount, 0));
        return { trips, orders: trips, transactions: { payment, bonus }, summary: { totalEarning, totalBonus, grandTotal: round2(totalEarning + totalBonus) }, from, to };
    };

    const emergencyHelp = async () => ({ ...(await getSetting('support.emergencyNumbers', {})).value });

    /** No incentive programme is configured yet, so there is never an active offer. */

    return { wallet, transactions, cashLimitView, withdraw, depositOrder, depositVerify, earnings, tripHistory, pocketDetails, emergencyHelp };
};
