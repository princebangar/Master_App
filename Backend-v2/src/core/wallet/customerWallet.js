import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { CustomerWallet, CustomerWalletTransaction as Txn, withBothDirections } from './wallet.model.js';

/**
 * A customer's spendable wallet. Callers pass and receive RUPEES (what every screen and API shows); the database holds integer PAISE
 * (`payment_customer_wallets.balancePaise`) with one row per move in `payment_customer_wallet_transactions`.
 *
 * EVERY MOVE IS ONE DATABASE TRANSACTION: it takes the wallet document (which serialises moves on one wallet), checks the key, changes the
 * balance and writes the history row with the balance after it. It carries a `referenceKey` (e.g. `order-debit:<orderId>`,
 * `topup:<razorpayPaymentId>`); a move whose key is already on the wallet does nothing and says so, so a retried request, a replayed
 * webhook or a double tap cannot pay or charge twice. A debit also needs `balance >= amount` in the same write, so two orders racing for
 * the last Rs 100 cannot both win.
 *
 * Returns { applied, duplicate, balance }. `duplicate:true` means "this exact move was already done": callers treat that as success.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
export const toPaise = (rupees) => Math.round((Number(rupees) + Number.EPSILON) * 100);
export const fromPaise = (paise) => Math.round(Number(paise) || 0) / 100;

const validPaise = (amount) => {
    const p = toPaise(amount);
    if (!Number.isSafeInteger(p) || p <= 0) throw ApiError.badRequest('Amount must be more than zero');
    return p;
};
const needKey = (key) => {
    if (!key || typeof key !== 'string') throw new Error('wallet movement needs a referenceKey');
    return key;
};

/** A row as the apps read it: rupees, both direction fields, the gateway ids under the names the apps know. */
export const toRow = (t) => ({
    _id: t._id, id: String(t._id), type: t.type, kind: t.kind, amount: fromPaise(t.amountPaise), balanceAfter: fromPaise(t.balanceAfterPaise),
    status: t.status || 'Completed', title: t.title || '', description: t.description || '', metadata: t.metadata || {},
    razorpayOrderId: t.providerOrderId || null, razorpayPaymentId: t.providerPaymentId || null, provider: t.provider || '',
    counterpartyPhone: t.counterpartyPhone || '', referenceKey: t.referenceKey, createdAt: t.createdAt, updatedAt: t.updatedAt,
});

/** The wallet document must exist before a move so the move itself is a plain update (and two first moves cannot fight to create it). */
const ensureWallet = async (uid) => {
    try {
        await CustomerWallet.updateOne({ userId: uid }, { $setOnInsert: { userId: uid, balancePaise: 0 } }, { upsert: true });
    } catch (err) { if (err?.code !== 11000) throw err; }
};

class StopMove extends Error {}

const balanceOf = async (uid) => fromPaise((await CustomerWallet.findOne({ userId: uid }).select('balancePaise').lean())?.balancePaise ?? 0);

/**
 * @param {'credit'|'debit'} kind
 * @param {object} opts.limit  credit only: refuse (applied:false, limitReached:true) once the customer already has `max` rows whose
 *                             metadata.source is `source`. Checked inside the move, so two at once cannot both pass.
 */
const move = async (kind, userId, amount, { referenceKey, type, limit = null, ...details } = {}) => {
    const paise = validPaise(amount);
    const key = needKey(referenceKey);
    const uid = oid(userId);
    await ensureWallet(uid);

    const row = withBothDirections({
        userId: uid, kind, type: kind === 'debit' ? 'deduction' : (type === 'refund' ? 'refund' : 'addition'),
        amountPaise: paise, referenceKey: key, status: 'Completed',
        title: details.title || '', description: details.description || '', metadata: details.metadata || {},
        provider: details.provider || (details.razorpayPaymentId || details.providerPaymentId ? 'razorpay' : ''),
        providerOrderId: details.razorpayOrderId || details.providerOrderId || '',
        providerPaymentId: details.razorpayPaymentId || details.providerPaymentId || '',
        counterpartyPhone: details.counterpartyPhone || '',
    });

    const session = await mongoose.startSession();
    try {
        let out;
        await session.withTransaction(async () => {
            out = null;
            // Take the wallet first: concurrent moves on one wallet queue up here (the loser is retried by withTransaction).
            await CustomerWallet.updateOne({ userId: uid }, { $set: { updatedAt: new Date() } }, { session });
            if (await Txn.exists({ userId: uid, referenceKey: key }).session(session)) { out = { applied: false, duplicate: true }; return; }
            if (limit && kind === 'credit' && limit.max > 0) {
                const have = await Txn.countDocuments({ userId: uid, 'metadata.source': limit.source }).session(session);
                if (have >= limit.max) { out = { applied: false, duplicate: false, limitReached: true }; return; }
            }
            const w = await CustomerWallet.findOneAndUpdate(
                kind === 'debit' ? { userId: uid, balancePaise: { $gte: paise } } : { userId: uid },
                { $inc: { balancePaise: kind === 'debit' ? -paise : paise } },
                { new: true, session },
            ).select('balancePaise').lean();
            if (!w) throw new StopMove('insufficient');
            await Txn.create([{ ...row, balanceAfterPaise: w.balancePaise }], { session });
            out = { applied: true, duplicate: false, balance: fromPaise(w.balancePaise) };
        });
        if (out.balance === undefined) out.balance = await balanceOf(uid);
        return out;
    } catch (err) {
        if (err instanceof StopMove) throw ApiError.badRequest('Insufficient wallet balance', { code: 'INSUFFICIENT_FUNDS' });
        if (err?.code === 11000) {
            // This gateway payment is already on a wallet.
            if (/providerPaymentId/.test(err.message || '')) {
                if (await Txn.exists({ userId: uid, referenceKey: key })) return { applied: false, duplicate: true, balance: await balanceOf(uid) };
                throw ApiError.conflict('This payment has already been added to a wallet', { code: 'PAYMENT_ALREADY_USED' });
            }
            return { applied: false, duplicate: true, balance: await balanceOf(uid) };
        }
        throw err;
    } finally {
        await session.endSession();
    }
};

/** Add money. `type` is 'addition' (top-up, gift) or 'refund' (money returned from an order). */
export const credit = (userId, amount, opts = {}) => move('credit', userId, amount, opts);

/** Spend money. Fails with 400 INSUFFICIENT_FUNDS rather than going negative. */
export const debit = (userId, amount, opts = {}) => move('debit', userId, amount, opts);

export const getBalance = (userId) => balanceOf(oid(userId));

/** Has this key been applied to this wallet? */
export const hasMove = async (userId, referenceKey) => Boolean(await Txn.exists({ userId: oid(userId), referenceKey }));

/** Balance, taxi refund balance and the referral total, in rupees. */
export const getSummary = async (userId) => {
    const w = await CustomerWallet.findOne({ userId: oid(userId) }).lean();
    return { balance: fromPaise(w?.balancePaise), refundBalance: fromPaise(w?.refundBalancePaise), referralEarnings: fromPaise(w?.referralEarningsPaise) };
};

/** The referral screen's running total. Only call when the reward credit really applied. */
export const addReferralEarnings = async (userId, amount) => {
    const uid = oid(userId);
    await ensureWallet(uid);
    await CustomerWallet.updateOne({ userId: uid }, { $inc: { referralEarningsPaise: validPaise(amount) } });
};

/**
 * History, newest first. `filter` is merged into the query (e.g. `{ 'metadata.source': 'cashback' }`, `{ type: 'refund' }`).
 * Returns { rows, total } with rows in the shape the apps read (see toRow).
 */
export const listMoves = async (userId, { skip = 0, limit = 20, filter = {} } = {}) => {
    const q = { userId: oid(userId), ...filter };
    const [docs, total] = await Promise.all([
        Txn.find(q).sort({ createdAt: -1, _id: -1 }).skip(Math.max(0, skip)).limit(Math.min(Math.max(limit, 1), 500)).lean(),
        Txn.countDocuments(q),
    ]);
    return { rows: docs.map(toRow), total };
};

/** Total rupees of the rows matching `filter` (e.g. all cashback ever earned). */
export const sumMoves = async (userId, filter = {}) => {
    const [r] = await Txn.aggregate([{ $match: { userId: oid(userId), ...filter } }, { $group: { _id: null, paise: { $sum: '$amountPaise' } } }]);
    return fromPaise(r?.paise ?? 0);
};
