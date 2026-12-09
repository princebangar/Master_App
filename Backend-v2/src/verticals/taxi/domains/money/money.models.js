import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * One payment attempt that moves real money (collection `payment_taxi_payments`).
 *
 *   purpose   ride (the final fare, plus an optional tip riding with it) | tip (a tip alone, after the ride) | driver_topup
 *   via       razorpay | wallet (a passenger's wallet)
 *   amountPaise = farePaise + tipPaise, chosen by the SERVER when the order is created; a later "I paid" can never change it.
 *   status    created -> paid (only after the gateway itself says captured for exactly this order and amount, or the wallet debit applied)
 *   finishedAt  set when everything that follows a payment (ride marked paid, ledger, settlement) is done. A paid payment without it is
 *               finished again by the sweep, so a crash between "paid" and "finished" loses nothing.
 *   refunds   what has been given back, each with its own idempotency key; the sum never exceeds what was captured.
 */
const refundSchema = new mongoose.Schema({
    key: { type: String, required: true }, amountPaise: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['pending', 'processed', 'failed'], default: 'pending' }, refundId: { type: String, default: '' },
    reason: { type: String, default: '' }, at: { type: Date, default: Date.now },
}, { _id: false });

const paymentSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true }, // one logical payment: `ride:<id>:razorpay:<orderId>`, `ride:<id>:wallet`, ...
        purpose: { type: String, enum: ['ride', 'tip', 'driver_topup'], required: true },
        via: { type: String, enum: ['razorpay', 'wallet'], required: true },
        rideId: { type: ObjectId, default: null, index: true },
        userId: { type: ObjectId, default: null },
        driverId: { type: ObjectId, default: null },
        amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isSafeInteger } },
        farePaise: { type: Number, default: 0, min: 0 },
        tipPaise: { type: Number, default: 0, min: 0 },
        razorpayOrderId: { type: String, default: undefined },
        razorpayPaymentId: { type: String, default: undefined },
        status: { type: String, enum: ['created', 'paid', 'failed'], default: 'created' },
        verifiedBy: { type: String, default: '' }, // verify | webhook | wallet
        paidAt: { type: Date, default: null },
        finishedAt: { type: Date, default: null },
        refunds: { type: [refundSchema], default: [] },
        meta: { type: Mixed, default: null },
    },
    { collection: 'payment_taxi_payments', timestamps: true },
);
paymentSchema.index({ razorpayOrderId: 1 }, { unique: true, partialFilterExpression: { razorpayOrderId: { $type: 'string' } } });
// A gateway payment id sits on ONE payment, ever.
paymentSchema.index({ razorpayPaymentId: 1 }, { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } });
paymentSchema.index({ status: 1, finishedAt: 1 });

export const TaxiPayment = mongoose.models.TaxiPayment || mongoose.model('TaxiPayment', paymentSchema);

/**
 * Money work that must happen even if the process dies right after the event that caused it (collection `taximoneytasks`).
 * The event handler writes the task FIRST (keyed, so once), runs it, and marks it done; the sweep runs whatever is still
 * pending. Every task body is itself idempotent (ledger and wallet moves are keyed), so running one twice is harmless.
 *   kind: cancel_fee_to_driver | driver_cancel_fee | refund_ride_payment
 */
const taskSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true },
        kind: { type: String, required: true },
        rideId: { type: ObjectId, default: null },
        payload: { type: Mixed, default: {} },
        status: { type: String, enum: ['pending', 'done', 'failed'], default: 'pending' },
        attempts: { type: Number, default: 0 },
        lastError: { type: String, default: '' },
        doneAt: { type: Date, default: null },
    },
    { collection: 'taximoneytasks', timestamps: true },
);
taskSchema.index({ status: 1, createdAt: 1 });

export const TaxiMoneyTask = mongoose.models.TaxiMoneyTask || mongoose.model('TaxiMoneyTask', taskSchema);
