import mongoose from 'mongoose';
import { LedgerEntry, postEntries, accountBalance } from '../../../../core/ledger/ledger.js';
import { ACCOUNT } from './money.util.js';

/**
 * Post a balanced group of ledger legs once, AND heal a half-written posting.
 *
 * core `postEntries` inserts the legs one after another without a transaction (the live Mongo may be a standalone server):
 * a crash after leg 0 would leave a posting that exists, is unbalanced, and answers "already posted" forever. So when the
 * posting already exists, this fills in any missing legs (the leg keys are deterministic, so the insert of a leg that is
 * there fails with a duplicate-key error that is ignored). Replaying a complete posting writes nothing.
 *
 * `meta` carries the business ids (rideId, driverId, paymentId...); the ledger's own `orderId` column is food-named and unused.
 */
export const postOnce = async (postingKey, kind, legs, { meta = null } = {}) => {
    const out = await postEntries(postingKey, kind, legs, { meta });
    if (out.posted) return { posted: true };
    const live = legs.filter((l) => l.amountPaise !== 0);
    if (!live.length) return { posted: false };
    const have = new Set((await LedgerEntry.find({ postingKey }).select('legKey').lean()).map((e) => e.legKey));
    const missing = live.map((l, i) => ({
        legKey: `${postingKey}:${i}`, postingKey, kind, account: l.account, accountId: l.accountId ?? null, direction: l.direction, amountPaise: l.amountPaise, orderId: null, meta,
    })).filter((d) => !have.has(d.legKey));
    if (missing.length) {
        try { await LedgerEntry.insertMany(missing, { ordered: false }); } catch (err) {
            if (!(err?.code === 11000 || err?.writeErrors?.every?.((w) => w.code === 11000))) throw err;
        }
    }
    return { posted: false, repaired: missing.length };
};

/** A driver's wallet balance in paise, from the ledger (the source of truth). Negative = he owes the platform. */
export const driverBalancePaise = (driverId) => accountBalance(ACCOUNT.DRIVER, new mongoose.Types.ObjectId(String(driverId))); // an aggregation does not cast the id
