import mongoose from 'mongoose';

/**
 * The ledger: an append-only, double-entry record of every rupee, in INTEGER PAISE.
 *
 * A posting is a group of legs that must balance (sum of debits == sum of credits). Each leg has a
 * deterministic `legKey` (`<postingKey>:<index>`) under a unique index, so posting the same business
 * event twice (a retried webhook, a double tap, a replayed job) writes nothing the second time.
 * Entries are never updated or deleted; a correction is a new, opposite posting.
 */

const entrySchema = new mongoose.Schema(
    {
        legKey: { type: String, required: true, unique: true },
        postingKey: { type: String, required: true, index: true },
        kind: { type: String, required: true, index: true }, // e.g. order.settlement, order.refund
        account: { type: String, required: true }, // escrow | restaurant | rider | platform | customer | cod_cash
        accountId: { type: mongoose.Schema.Types.ObjectId, default: null },
        direction: { type: String, enum: ['debit', 'credit'], required: true },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        orderId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
        meta: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    { collection: 'payment_ledger_entries', timestamps: { createdAt: true, updatedAt: false } },
);
entrySchema.index({ account: 1, accountId: 1, createdAt: -1 });

export const LedgerEntry = mongoose.models.LedgerEntry || mongoose.model('LedgerEntry', entrySchema);

/** Rupees (two decimals) to integer paise. */
export const toPaise = (rupees) => {
    const n = Number(rupees);
    return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) : 0;
};
export const fromPaise = (paise) => Math.round(Number(paise) || 0) / 100;

/**
 * Post a balanced group of legs once.
 * @param {string} postingKey  idempotency key of the business event
 * @param {string} kind
 * @param {Array<{account:string, accountId?:any, direction:'debit'|'credit', amountPaise:number}>} legs
 * @returns {Promise<{posted:boolean}>} posted:false when this posting already existed
 */
export const postEntries = async (postingKey, kind, legs, { orderId = null, meta = null, session } = {}) => {
    if (!postingKey) throw new Error('postingKey required');
    for (const l of legs) {
        if (!Number.isSafeInteger(l.amountPaise) || l.amountPaise < 0) throw new Error('ledger amounts must be non-negative integer paise');
    }
    const live = legs.filter((l) => l.amountPaise !== 0);
    const sum = (d) => live.filter((l) => l.direction === d).reduce((a, l) => a + l.amountPaise, 0);
    if (sum('debit') !== sum('credit')) throw new Error(`Unbalanced ledger posting ${postingKey}: debits ${sum('debit')} credits ${sum('credit')}`);
    if (!live.length) return { posted: false };

    const docs = live.map((l, i) => ({
        legKey: `${postingKey}:${i}`, postingKey, kind, account: l.account, accountId: l.accountId ?? null,
        direction: l.direction, amountPaise: l.amountPaise, orderId, meta,
    }));
    try {
        await LedgerEntry.insertMany(docs, { ordered: true, session });
        return { posted: true };
    } catch (err) {
        if (err?.code === 11000 || err?.writeErrors?.some?.((w) => w.code === 11000)) return { posted: false };
        throw err;
    }
};

/** Net balance of an account in paise (credits minus debits). */
export const accountBalance = async (account, accountId = null) => {
    const rows = await LedgerEntry.aggregate([
        { $match: { account, accountId } },
        { $group: { _id: '$direction', total: { $sum: '$amountPaise' } } },
    ]);
    const get = (d) => rows.find((r) => r._id === d)?.total ?? 0;
    return get('credit') - get('debit');
};
