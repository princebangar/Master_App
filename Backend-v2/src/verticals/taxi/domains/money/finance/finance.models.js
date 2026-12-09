import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * A driver's request to take money out of the wallet (collection `taxiwithdrawalrequests`, the old model's collection).
 *
 *   status   pending -> approved -> paid; pending | approved -> rejected; pending -> cancelled (by the driver).
 *            The old backend wrote `completed` (approved and deducted at once) and `cancelled`; those still read: see finance.util.js `canonicalStatus`.
 *   amountPaise  what the driver asked for, chosen once at the edge from the rupee amount; `amount` (rupees) is the copy the old screens read.
 *   holdPosted   the ledger HOLD (driver wallet -> `taxi_withdrawal`) has been written. `ledgerSyncedAt` is set once the ledger matches the
 *                request's status (hold for pending/approved, hold + paid for paid, hold + release for rejected/cancelled); a request without it
 *                is finished by the sweep, so a crash between a status change and its ledger posting loses nothing.
 *   paymentDetails   what the driver typed for the payout method, masked: the full number never leaves the request's creation.
 */
const historySchema = new mongoose.Schema({
    status: { type: String, required: true }, at: { type: Date, default: Date.now }, by: { type: String, default: '' }, byType: { type: String, default: 'admin' }, reason: { type: String, default: '' },
}, { _id: false });

const withdrawalSchema = new mongoose.Schema(
    {
        transactionId: { type: String, default: '' },
        driver_id: { type: ObjectId, ref: 'TaxiDriver', required: true, index: true },
        owner_id: { type: ObjectId, default: null },
        amount: { type: Number, required: true }, // rupees (what the screens read)
        amountPaise: { type: Number, default: 0 },
        requested_currency: { type: String, default: 'INR' },
        payment_method: { type: String, default: 'bank_transfer', trim: true },
        paymentDetails: { type: Mixed, default: null },
        status: { type: String, enum: ['pending', 'approved', 'paid', 'rejected', 'cancelled', 'completed'], default: 'pending' },
        idempotencyKey: { type: String, default: undefined },
        holdPosted: { type: Boolean, default: false },
        ledgerSyncedAt: { type: Date, default: null },
        payoutReference: { type: String, default: '' },
        payoutNote: { type: String, default: '' },
        reason: { type: String, default: '' },
        approvedAt: { type: Date, default: null },
        paidAt: { type: Date, default: null },
        rejectedAt: { type: Date, default: null },
        history: { type: [historySchema], default: [] },
    },
    { timestamps: true },
);
withdrawalSchema.index({ driver_id: 1, status: 1, createdAt: -1 });
withdrawalSchema.index({ status: 1, createdAt: -1 });
withdrawalSchema.index({ ledgerSyncedAt: 1, createdAt: 1 });
// A retried request (same Idempotency-Key from the same driver) is the same request.
withdrawalSchema.index({ driver_id: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });

export const TaxiWithdrawalRequest = mongoose.models.TaxiWithdrawalRequest || mongoose.model('TaxiWithdrawalRequest', withdrawalSchema);

/**
 * One short lock per driver while a withdrawal is created, so two requests at the same moment cannot both read the same balance
 * (collection `payment_taxi_withdrawal_locks`, `_id` = the driver). A lock left by a crash expires by itself.
 */
const lockSchema = new mongoose.Schema({ _id: { type: ObjectId, required: true }, until: { type: Date, required: true } }, { collection: 'payment_taxi_withdrawal_locks' });
export const TaxiWithdrawalLock = mongoose.models.TaxiWithdrawalLock || mongoose.model('TaxiWithdrawalLock', lockSchema);

/**
 * A payout method an admin defines (collection `taxipaymentmethods`, the old model's collection): a name and the fields a driver fills in
 * for it ("Bank transfer": account holder, account number, IFSC...). The panel's Payment Methods page edits these.
 */
const methodFieldSchema = new mongoose.Schema({
    type: { type: String, default: 'text' }, name: { type: String, required: true }, placeholder: { type: String, default: '' }, is_required: { type: Boolean, default: false },
}, { _id: false });

const methodSchema = new mongoose.Schema(
    { name: { type: String, required: true, trim: true }, fields: { type: [methodFieldSchema], default: [] }, active: { type: Boolean, default: true } },
    { timestamps: true },
);
methodSchema.index({ name: 1 });

export const TaxiPaymentMethod = mongoose.models.TaxiPaymentMethod || mongoose.model('TaxiPaymentMethod', methodSchema);
