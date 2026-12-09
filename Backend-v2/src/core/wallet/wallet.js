import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';

/**
 * Earnings wallets for restaurants, riders and home-services workers (customers have their own, wallet.model.js). Collection `wallets`), one per (ownerType, ownerId), balance in integer paise. Every movement
 * has a unique `key`, recorded in `payment_wallet_transactions`; replaying a key does nothing, so a retried
 * order, refund or settlement cannot pay twice. A debit succeeds only while the balance covers it.
 * Movement and record are written in one transaction.
 */
const walletSchema = new mongoose.Schema(
    {
        ownerType: { type: String, enum: ['RESTAURANT', 'DELIVERY_PARTNER', 'WORKER'], required: true },
        ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
        balancePaise: { type: Number, default: 0, min: 0 },
    },
    { collection: 'payment_wallets', timestamps: true },
);
walletSchema.index({ ownerType: 1, ownerId: 1 }, { unique: true });

const txnSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true },
        ownerType: String,
        ownerId: mongoose.Schema.Types.ObjectId,
        type: { type: String, enum: ['credit', 'debit'], required: true },
        amountPaise: { type: Number, required: true, min: 1 },
        reason: { type: String, default: '' },
        orderId: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'payment_wallet_transactions', timestamps: { createdAt: true, updatedAt: false } },
);
txnSchema.index({ ownerType: 1, ownerId: 1, createdAt: -1 });

export const Wallet = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
export const WalletTransaction = mongoose.models.WalletTransaction || mongoose.model('WalletTransaction', txnSchema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const check = (paise) => {
    if (!Number.isSafeInteger(paise) || paise <= 0) throw ApiError.badRequest('Amount must be a positive whole number of paise');
};

export const getBalancePaise = async (ownerType, ownerId) =>
    (await Wallet.findOne({ ownerType, ownerId: oid(ownerId) }).lean())?.balancePaise ?? 0;

const move = async (type, ownerType, ownerId, paise, { key, reason = '', orderId = null } = {}) => {
    check(paise);
    if (!key) throw new Error('wallet movement needs an idempotency key');
    const id = oid(ownerId);
    const session = await mongoose.startSession();
    try {
        let result = { applied: false };
        await session.withTransaction(async () => {
            result = { applied: false };
            const dup = await WalletTransaction.findOne({ key }).session(session).lean();
            if (dup) return; // already applied
            await WalletTransaction.create([{ key, ownerType, ownerId: id, type, amountPaise: paise, reason, orderId }], { session });
            if (type === 'credit') {
                await Wallet.updateOne({ ownerType, ownerId: id }, { $inc: { balancePaise: paise } }, { upsert: true, session });
            } else {
                const r = await Wallet.updateOne({ ownerType, ownerId: id, balancePaise: { $gte: paise } }, { $inc: { balancePaise: -paise } }, { session });
                if (!r.modifiedCount) throw ApiError.badRequest('Insufficient wallet balance', { code: 'INSUFFICIENT_FUNDS' });
            }
            result = { applied: true };
        });
        return result;
    } finally {
        await session.endSession();
    }
};

export const creditWallet = (ownerType, ownerId, paise, opts) => move('credit', ownerType, ownerId, paise, opts);
export const debitWallet = (ownerType, ownerId, paise, opts) => move('debit', ownerType, ownerId, paise, opts);
