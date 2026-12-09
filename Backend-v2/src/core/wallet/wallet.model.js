import mongoose from 'mongoose';

/**
 * A customer's wallet. One per person, whichever app they use it from: food, quick-commerce and taxi customers are the same `users`
 * documents, so one balance. Every vertical imports THESE models and moves money only through customerWallet.js.
 *
 *   payment_customer_wallets              the BALANCE ONLY, in integer paise. Small and fixed in size.
 *   payment_customer_wallet_transactions  one row per credit or debit, with the balance after it. Rows are never updated or deleted;
 *                                         a correction is a new, opposite row.
 *
 * Why two collections: history used to live inside the wallet document, and a long-lived customer's document grows without limit
 * (MongoDB stops a document at 16 MB) while every read of the balance dragged the whole history along.
 *
 * The amount on a row is always positive; the direction is `type` (food: addition/deduction/refund) and `kind` (taxi: credit/debit).
 * Both are filled on every row, so each side's screen can read every row.
 */
const walletSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
        balancePaise: { type: Number, default: 0, min: 0, validate: { validator: Number.isSafeInteger, message: 'balancePaise must be an integer' } },
        // Taxi's refund balance: money returned from a ride, kept apart from money the customer topped up (a product decision, not a storage one).
        refundBalancePaise: { type: Number, default: 0, min: 0 },
        // The running total the referral screen shows. Not spendable money: the reward itself is a normal credit row.
        referralEarningsPaise: { type: Number, default: 0, min: 0 },
    },
    { collection: 'payment_customer_wallets', timestamps: true },
);

const KIND_OF_TYPE = Object.freeze({ addition: 'credit', refund: 'credit', deduction: 'debit' });
const TYPE_OF_KIND = Object.freeze({ credit: 'addition', debit: 'deduction' });

/** A row with BOTH direction fields set. */
export const withBothDirections = (tx = {}) => {
    const out = { ...tx };
    if (!out.kind && out.type) out.kind = KIND_OF_TYPE[out.type];
    if (!out.type && out.kind) out.type = TYPE_OF_KIND[out.kind];
    return out;
};

const transactionSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, required: true },
        type: { type: String, enum: ['addition', 'deduction', 'refund'], required: true },
        kind: { type: String, enum: ['credit', 'debit'], required: true },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger, message: 'amountPaise must be an integer' } },
        balanceAfterPaise: { type: Number, required: true, min: 0 },
        status: { type: String, default: 'Completed' },
        title: { type: String, default: '', trim: true },
        description: { type: String, default: '' },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        provider: { type: String, default: '', trim: true },
        providerOrderId: { type: String, default: '', trim: true },
        providerPaymentId: { type: String, default: '', trim: true },
        counterpartyPhone: { type: String, default: '', trim: true },
        // How one credit or debit is refused a second time: a move with a reference that is already on the wallet does nothing.
        referenceKey: { type: String, required: true, trim: true },
    },
    { collection: 'payment_customer_wallet_transactions', timestamps: true },
);
transactionSchema.index({ userId: 1, referenceKey: 1 }, { unique: true });
transactionSchema.index({ userId: 1, createdAt: -1, _id: -1 });
transactionSchema.index({ userId: 1, 'metadata.source': 1, createdAt: -1 });
// A gateway payment credits ONE wallet, ever, however it is replayed. (Rows with no payment id are not indexed.)
transactionSchema.index({ providerPaymentId: 1 }, { unique: true, partialFilterExpression: { providerPaymentId: { $gt: '' } } });

export const CustomerWallet = mongoose.models.CustomerWallet || mongoose.model('CustomerWallet', walletSchema);
export const CustomerWalletTransaction = mongoose.models.CustomerWalletTransaction || mongoose.model('CustomerWalletTransaction', transactionSchema);
