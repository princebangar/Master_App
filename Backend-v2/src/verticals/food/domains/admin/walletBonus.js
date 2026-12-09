import mongoose from 'mongoose';
import { credit } from '../../../../core/wallet/customerWallet.js';
import { postEntries, toPaise, fromPaise } from '../../../../core/ledger/ledger.js';
import { FoodWalletBonus } from './adminPages.models.js';

/**
 * Wallet top-up bonus (the admin's "Wallet Bonus" page). When a customer adds money and a live bonus applies, the bonus
 * is credited to the wallet as a separate row keyed `topup-bonus:<paymentId>`, and the platform pays it (ledger: platform
 * debit, customer credit). The old backend had no bonus, so this is new behaviour, off until the admin creates one.
 *
 * Which bonus: of the enabled, in-date bonuses whose minimum the top-up reaches, the one that gives the customer most.
 * Amounts are rounded DOWN to the paisa.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const computeBonusPaise = (b, amountPaise) => {
    const amount = Number(amountPaise) || 0;
    if (!b || amount <= 0 || amount < toPaise(b.minAddMoney || 0)) return 0;
    const value = Number(b.bonusAmount) || 0;
    if (value <= 0) return 0;
    let paise = b.bonusType === 'flat' ? toPaise(value) : Math.floor((amount * value) / 100);
    const cap = toPaise(b.maxBonus || 0);
    if (b.bonusType === 'percentage' && cap > 0) paise = Math.min(paise, cap);
    return Math.max(0, Math.floor(paise));
};

export const liveBonuses = (at = new Date()) => FoodWalletBonus.find({
    isActive: true, isEnabled: true,
    $and: [{ $or: [{ startDate: null }, { startDate: { $lte: at } }] }, { $or: [{ expireDate: null }, { expireDate: { $gte: at } }] }],
}).sort({ createdAt: -1 }).limit(50).lean();

export const bestBonus = async (amountPaise, at = new Date()) => {
    let best = null;
    for (const b of await liveBonuses(at)) {
        const paise = computeBonusPaise(b, amountPaise);
        if (paise > (best?.paise || 0)) best = { bonus: b, paise };
    }
    return best;
};

/** The `onCredited` hook for core/wallet/walletTopup.js. Idempotent by payment id. */
export const applyTopupBonus = async ({ userId, amountPaise, paymentId }) => {
    const best = await bestBonus(amountPaise);
    if (!best) return null;
    const key = `topup-bonus:${paymentId}`;
    const rupees = fromPaise(best.paise);
    const moved = await credit(userId, rupees, {
        referenceKey: key, type: 'addition', title: best.bonus.bonusTitle || 'Wallet bonus', description: `Bonus on adding money${best.bonus.bonusTitle ? `: ${best.bonus.bonusTitle}` : ''}`,
        metadata: { source: 'wallet_bonus', bonusId: String(best.bonus._id), paymentId },
    });
    await postEntries(key, 'customer.topup_bonus', [
        { account: 'platform', accountId: null, direction: 'debit', amountPaise: best.paise },
        { account: 'customer', accountId: oid(userId), direction: 'credit', amountPaise: best.paise },
    ], { meta: { bonusId: String(best.bonus._id), paymentId } });
    return { bonus: { amount: rupees, title: best.bonus.bonusTitle, bonusId: String(best.bonus._id), alreadyCredited: moved.duplicate }, balance: moved.balance };
};
