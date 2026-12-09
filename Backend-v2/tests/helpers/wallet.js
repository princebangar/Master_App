import mongoose from 'mongoose';
import { CustomerWallet, CustomerWalletTransaction } from '../../src/core/wallet/wallet.model.js';

/**
 * Test helpers for the customer wallet (balance in integer paise, history in its own collection). Rupees in, rupees out.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));

/** Put the wallet at exactly `rupees` (creating it), without writing a history row: a seeded starting balance. */
export const setWalletBalance = (userId, rupees) =>
    CustomerWallet.updateOne({ userId: oid(userId) }, { $set: { balancePaise: Math.round(rupees * 100) } }, { upsert: true });

/**
 * A wallet with a balance AND history rows, as it would look after those moves. `rows` are in rupees:
 * `{ type, amount, description?, title?, metadata?, referenceKey }`.
 */
export const seedWallet = async (userId, rupees, rows = []) => {
    await setWalletBalance(userId, rupees);
    let running = 0;
    for (const r of rows) {
        const kind = r.kind || (r.type === 'deduction' ? 'debit' : 'credit');
        running += (kind === 'credit' ? 1 : -1) * Math.round(r.amount * 100);
        await CustomerWalletTransaction.create({
            userId: oid(userId), type: r.type, kind, amountPaise: Math.round(r.amount * 100), balanceAfterPaise: Math.max(0, running),
            description: r.description || '', title: r.title || '', metadata: r.metadata || {}, referenceKey: r.referenceKey,
        });
    }
};

/** The wallet's balance in rupees (0 when it has none). */
export const walletBalance = async (userId) => ((await CustomerWallet.findOne({ userId: oid(userId) }).lean())?.balancePaise ?? 0) / 100;

/** The wallet as the tests read it: rupees, plus its history rows oldest first. null when there is no wallet. */
export const walletOf = async (userId) => {
    const w = await CustomerWallet.findOne({ userId: oid(userId) }).lean();
    if (!w) return null;
    const rows = await CustomerWalletTransaction.find({ userId: oid(userId) }).sort({ createdAt: 1, _id: 1 }).lean();
    return {
        ...w, balance: w.balancePaise / 100, referralEarnings: (w.referralEarningsPaise ?? 0) / 100, refundWallet: (w.refundBalancePaise ?? 0) / 100,
        transactions: rows.map((t) => ({ ...t, amount: t.amountPaise / 100, razorpayPaymentId: t.providerPaymentId || null, razorpayOrderId: t.providerOrderId || null })),
    };
};

/** Does this customer have a wallet document at all? */
export const hasWallet = async (userId) => Boolean(await CustomerWallet.exists({ userId: oid(userId) }));

/** How many wallets hold a positive balance among these users (or all, with no ids). */
export const fundedWallets = (userIds = null) =>
    CustomerWallet.countDocuments({ ...(userIds ? { userId: { $in: userIds.map(oid) } } : {}), balancePaise: { $gt: 0 } });
