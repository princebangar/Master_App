import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { logger } from '../../platform/logger/logger.js';
import { postEntries } from '../ledger/ledger.js';
import { creditWallet, debitWallet, getBalancePaise } from './wallet.js';

/**
 * Payout (withdrawal) requests from the earnings wallet of a restaurant or a rider. Integer paise throughout.
 *
 *   request  -> status `pending`: the amount LEAVES the wallet at once (so it cannot be spent or requested twice) and is
 *               parked in the ledger account `payout_pending`.
 *   approve  -> `approved` (admin accepted, bank transfer not yet made)
 *   process  -> `processed` (money sent; `reference` is the bank/UPI reference). Ledger: payout_pending -> bank.
 *   reject   -> `rejected`: the amount goes back to the wallet (and the ledger), once.
 *
 * Every step is one conditional update from the expected previous status, so two admins clicking at once, a retried
 * request and a replayed job each take effect once. Each wallet and ledger movement carries a key derived from the request
 * id, so replaying a step never moves money twice.
 *
 * ONE open request per owner at a time (a unique partial index on status `pending`): a double tap on "Withdraw" makes one
 * request and the second answers 409. The request row is written BEFORE the debit; if the process dies in between, the
 * row has no `debitedAt`, nothing was taken, and `reconcile()` either finishes the debit or cancels the row.
 */
const OWNER_ACCOUNT = Object.freeze({ RESTAURANT: 'restaurant', DELIVERY_PARTNER: 'rider', WORKER: 'worker' });
export const PAYOUT_STATUS = Object.freeze({ PENDING: 'pending', APPROVED: 'approved', PROCESSED: 'processed', REJECTED: 'rejected', CANCELLED: 'cancelled' });

const schema = new mongoose.Schema(
    {
        ownerType: { type: String, enum: Object.keys(OWNER_ACCOUNT), required: true },
        ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        status: { type: String, enum: Object.values(PAYOUT_STATUS), default: 'pending', index: true },
        // The account the money goes to, copied at request time: changing the bank later does not redirect an old request.
        bank: { type: mongoose.Schema.Types.Mixed, default: null },
        debitedAt: { type: Date, default: null },
        approvedAt: { type: Date, default: null },
        processedAt: { type: Date, default: null },
        rejectedAt: { type: Date, default: null },
        reference: { type: String, default: '' },
        rejectionReason: { type: String, default: '' },
        resolvedBy: { type: String, default: '' },
    },
    { collection: 'payment_payout_requests', timestamps: true },
);
schema.index({ ownerType: 1, ownerId: 1, createdAt: -1 });
schema.index({ ownerType: 1, ownerId: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_per_owner' });

export const PayoutRequest = mongoose.models.PayoutRequest || mongoose.model('PayoutRequest', schema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));

const completeDebit = async (req) => {
    const key = `payout:${req._id}`;
    await debitWallet(req.ownerType, req.ownerId, req.amountPaise, { key: `${key}:debit`, reason: 'Withdrawal request' });
    await postEntries(`${key}:hold`, 'payout.requested', [
        { account: OWNER_ACCOUNT[req.ownerType], accountId: req.ownerId, direction: 'debit', amountPaise: req.amountPaise },
        { account: 'payout_pending', accountId: null, direction: 'credit', amountPaise: req.amountPaise },
    ]);
    await PayoutRequest.updateOne({ _id: req._id, debitedAt: null }, { $set: { debitedAt: new Date() } });
};

/**
 * @param {object} p
 * @param {'RESTAURANT'|'DELIVERY_PARTNER'|'WORKER'} p.ownerType
 * @param {number} p.amountPaise     whole paise
 * @param {number} [p.minPaise]      smallest request allowed
 * @param {number} [p.holdbackPaise] part of the balance that cannot be withdrawn (a rider's cash in hand)
 * @param {object} p.bank            the destination, copied onto the request
 */
export const requestPayout = async ({ ownerType, ownerId, amountPaise, minPaise = 1, holdbackPaise = 0, bank }) => {
    if (!OWNER_ACCOUNT[ownerType]) throw new Error('unknown payout owner');
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw ApiError.badRequest('Enter a valid amount');
    if (amountPaise < minPaise) throw ApiError.badRequest(`The smallest withdrawal is ₹${(minPaise / 100).toFixed(2)}`, { code: 'BELOW_MINIMUM' });
    if (!bank) throw ApiError.badRequest('Add your bank details first', { code: 'BANK_REQUIRED' });

    const balance = await getBalancePaise(ownerType, ownerId);
    const available = Math.max(0, balance - Math.max(0, holdbackPaise));
    if (amountPaise > available) {
        throw ApiError.badRequest(`You can withdraw up to ₹${(available / 100).toFixed(2)} right now`, { code: 'INSUFFICIENT_FUNDS', details: { availablePaise: available } });
    }

    let req;
    try {
        req = await PayoutRequest.create({ ownerType, ownerId: oid(ownerId), amountPaise, bank });
    } catch (err) {
        if (err?.code === 11000) throw ApiError.conflict('You already have a withdrawal waiting for review.', { code: 'PAYOUT_PENDING' });
        throw err;
    }
    try {
        await completeDebit(req);
    } catch (err) {
        // Nothing was taken (the debit is all-or-nothing): drop the row so the owner can try again.
        await PayoutRequest.deleteOne({ _id: req._id, debitedAt: null });
        if (err instanceof ApiError) throw ApiError.badRequest('Your balance changed. Check it and try again.', { code: 'INSUFFICIENT_FUNDS' });
        throw err;
    }
    return PayoutRequest.findById(req._id).lean();
};

const MOVES = {
    approve: { from: ['pending'], to: 'approved', stamp: 'approvedAt' },
    process: { from: ['pending', 'approved'], to: 'processed', stamp: 'processedAt' },
    reject: { from: ['pending', 'approved'], to: 'rejected', stamp: 'rejectedAt' },
};

/** Used by the admin screens. Returns { changed, request }; a repeat of a step that already happened is changed:false. */
export const resolvePayout = async (id, action, { by = '', reason = '', reference = '' } = {}) => {
    const move = MOVES[action];
    if (!move) throw ApiError.badRequest('Unknown action');
    if (action === 'reject' && !String(reason).trim()) throw ApiError.badRequest('Give a reason for rejecting');
    if (action === 'process' && !String(reference).trim()) throw ApiError.badRequest('Enter the bank reference of the transfer');

    const set = { status: move.to, [move.stamp]: new Date(), resolvedBy: String(by).slice(0, 80) };
    if (action === 'reject') set.rejectionReason = String(reason).slice(0, 500);
    if (action === 'process') set.reference = String(reference).slice(0, 120);
    // A request that was never debited must not be approved or paid: nothing was taken from the wallet.
    const req = await PayoutRequest.findOneAndUpdate({ _id: id, status: { $in: move.from }, debitedAt: { $ne: null } }, { $set: set }, { new: true }).lean();
    if (!req) {
        const current = await PayoutRequest.findById(id).lean();
        if (!current) throw ApiError.notFound('Withdrawal request not found');
        if (current.status === move.to) return { changed: false, request: current };
        throw ApiError.conflict(`This request is ${current.status} and cannot be ${move.to}.`);
    }
    const key = `payout:${req._id}`;
    if (action === 'process') {
        await postEntries(`${key}:paid`, 'payout.processed', [
            { account: 'payout_pending', accountId: null, direction: 'debit', amountPaise: req.amountPaise },
            { account: 'bank', accountId: null, direction: 'credit', amountPaise: req.amountPaise },
        ]);
    }
    if (action === 'reject') {
        await creditWallet(req.ownerType, req.ownerId, req.amountPaise, { key: `${key}:refund`, reason: 'Withdrawal rejected' });
        await postEntries(`${key}:returned`, 'payout.rejected', [
            { account: 'payout_pending', accountId: null, direction: 'debit', amountPaise: req.amountPaise },
            { account: OWNER_ACCOUNT[req.ownerType], accountId: req.ownerId, direction: 'credit', amountPaise: req.amountPaise },
        ]);
    }
    return { changed: true, request: req };
};

/** Sweep for requests that were written but never debited (a crash between the two steps). */
export const reconcilePayouts = async ({ olderThanMs = 60_000, now = Date.now } = {}) => {
    const rows = await PayoutRequest.find({ status: 'pending', debitedAt: null, createdAt: { $lt: new Date(now() - olderThanMs) } }).limit(50).lean();
    let fixed = 0;
    for (const r of rows) {
        try {
            await completeDebit(r);
            fixed += 1;
        } catch (err) {
            if (err instanceof ApiError) await PayoutRequest.updateOne({ _id: r._id, debitedAt: null, status: 'pending' }, { $set: { status: 'cancelled', rejectionReason: 'Balance was not available' } });
            else logger.error(`payout reconcile failed for ${r._id}: ${err.message}`);
        }
    }
    return fixed;
};

export const listPayouts = async (ownerType, ownerId, { page = 1, limit = 20 } = {}) => {
    const filter = { ownerType, ownerId: oid(ownerId) };
    const [rows, total] = await Promise.all([
        PayoutRequest.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        PayoutRequest.countDocuments(filter),
    ]);
    return { rows, total };
};
