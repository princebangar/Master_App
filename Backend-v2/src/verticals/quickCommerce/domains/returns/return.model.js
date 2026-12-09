import mongoose from 'mongoose';
import { nextSequence } from '../../../../core/counters/counter.js';

/**
 * A return of items from a delivered Quick Commerce order (collection `qc_returns`).
 *
 *   requested -> approved -> pickup_assigned -> picked_up -> at_store -> refunded
 *   requested -> rejected                    (the store says no)
 *   requested | approved | pickup_assigned -> cancelled   (the customer changes their mind before pickup)
 *
 * `open` is true until the return ends; a unique index on it allows one open return per order, so a double tap cannot file two.
 */
const { ObjectId } = mongoose.Schema.Types;

export const RETURN_STATUS = Object.freeze({
    REQUESTED: 'requested', APPROVED: 'approved', REJECTED: 'rejected', PICKUP_ASSIGNED: 'pickup_assigned',
    PICKED_UP: 'picked_up', AT_STORE: 'at_store', REFUNDED: 'refunded', CANCELLED: 'cancelled',
});

const lineSchema = new mongoose.Schema(
    {
        lineIndex: { type: Number, required: true, min: 0 },
        itemId: { type: String, required: true },
        variantId: { type: String, default: '' },
        name: { type: String, required: true },
        variantName: { type: String, default: '' },
        image: { type: String, default: '' },
        unitPrice: { type: Number, default: 0 },
        quantity: { type: Number, required: true, min: 1 },
    },
    { _id: false },
);

const returnSchema = new mongoose.Schema(
    {
        returnNumber: { type: String, unique: true, sparse: true },
        orderId: { type: ObjectId, ref: 'QCOrder', required: true },
        orderNumber: { type: String, default: '' },
        userId: { type: ObjectId, ref: 'Customer', required: true },
        restaurantId: { type: ObjectId, ref: 'QCSeller', required: true },
        items: { type: [lineSchema], required: true },
        reason: { type: String, required: true, trim: true, maxlength: 500 },
        photos: { type: [String], default: [] },
        status: { type: String, enum: Object.values(RETURN_STATUS), default: RETURN_STATUS.REQUESTED },
        open: { type: Boolean, default: true },
        // Copied from the order when asked, so the rider's pickup point never moves under them.
        pickupAddress: { type: mongoose.Schema.Types.Mixed, default: null },
        customerName: { type: String, default: '' },
        customerPhone: { type: String, default: '' },
        money: {
            itemsValue: { type: Number, default: 0 }, discount: { type: Number, default: 0 }, tax: { type: Number, default: 0 },
            refund: { type: Number, default: 0 }, storeShare: { type: Number, default: 0 },
            // What the store's wallet could not cover (already withdrawn): the platform paid it and can recover it by hand.
            storeShortfall: { type: Number, default: 0 },
            riderPay: { type: Number, default: 0 },
        },
        rejectionReason: { type: String, default: '' },
        // The customer's code the rider must enter at pickup. Never selected by default, so it cannot reach the rider or the store.
        pickupOtp: { type: String, default: '', select: false },
        otpAttempts: { type: Number, default: 0 },
        riderId: { type: ObjectId, ref: 'QCDeliveryPartner', default: null },
        offeredTo: { type: [{ partnerId: { type: ObjectId }, at: Date, rejected: { type: Boolean, default: false }, _id: false }], default: [] },
        restockRequested: { type: Boolean, default: false },
        restocked: { type: Boolean, default: false },
        receivedBy: { type: String, enum: ['store', 'system', ''], default: '' },
        // Closed by the 48-hour sweep without the store ever looking at the goods: refunded and charged to the seller, never restocked. Kept as a flag so it can be reviewed.
        autoClosed: { type: Boolean, default: false },
        approvedAt: Date,
        rejectedAt: Date,
        assignedAt: Date,
        pickedUpAt: Date,
        atStoreAt: Date,
        refundedAt: Date,
        cancelledAt: Date,
    },
    { collection: 'qc_returns', timestamps: true },
);

returnSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { open: true } });
returnSchema.index({ orderId: 1, createdAt: -1 });
returnSchema.index({ restaurantId: 1, status: 1, createdAt: -1 });
returnSchema.index({ riderId: 1, status: 1 });
returnSchema.index({ autoClosed: 1, refundedAt: -1 }, { partialFilterExpression: { autoClosed: true } });
returnSchema.index({ status: 1, 'offeredTo.partnerId': 1 });

returnSchema.pre('save', async function assignNumber(next) {
    try {
        if (!this.returnNumber) this.returnNumber = `QCR-${await nextSequence('return:qc_returns', { start: 100_000 })}`;
        next();
    } catch (err) { next(err); }
});

export const QCReturn = mongoose.models.QCReturn || mongoose.model('QCReturn', returnSchema);

/**
 * How many photos a customer has uploaded for one order (before any return uses them). The upload endpoint counts here so unused pictures cannot pile up in
 * public storage without limit. The row disappears 30 days after the first upload.
 */
const uploadSchema = new mongoose.Schema(
    { orderId: { type: ObjectId, required: true }, count: { type: Number, default: 0 }, expiresAt: { type: Date, required: true } },
    { collection: 'qc_return_photo_uploads' },
);
uploadSchema.index({ orderId: 1 }, { unique: true });
uploadSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const QCReturnPhotoUpload = mongoose.models.QCReturnPhotoUpload || mongoose.model('QCReturnPhotoUpload', uploadSchema);

/** Returns a rider is physically working on: they get no other delivery work meanwhile. */
export const RIDER_ACTIVE_RETURNS = Object.freeze([RETURN_STATUS.PICKUP_ASSIGNED, RETURN_STATUS.PICKED_UP]);
