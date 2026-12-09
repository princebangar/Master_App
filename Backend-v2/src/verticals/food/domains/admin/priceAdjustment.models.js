import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * The audit trail of global menu price adjustments (collection `food_price_adjustments`, same collection as the old backend).
 *
 * A run is a REAL write to every matched dish (price, base price and every size), never a multiplier read at display time:
 * the menu, the cart, checkout and the invoice all read the stored price, so a read-time multiplier that any one of them missed
 * would show the customer one price and charge another.
 *
 * Rows from the old backend (`strategy` 'formulation' | 'markdown') stay readable in the history; this version writes
 * strategy 'scale', target 'price', and stores a snapshot of every dish it touched so a revert restores exactly.
 */
const adjustmentSchema = new mongoose.Schema(
    {
        /** Signed percent asked for, e.g. 10 for +10%, -15 for a 15% cut. */
        percent: { type: Number, required: true },
        /** The multiplier actually used (1 + percent / 100). */
        factor: { type: Number, required: true, min: 0 },
        target: { type: String, enum: ['formulation', 'price', 'otherPrice'], default: 'price' },
        strategy: { type: String, enum: ['formulation', 'scale', 'markdown'], default: 'scale' },
        /** Null means every restaurant (within the admin's zones). */
        restaurantId: { type: ObjectId, ref: 'FoodRestaurant', default: null },
        restaurantName: { type: String, trim: true, default: 'All restaurants' },
        /** Narrowing beyond the restaurant: a zone, a category. */
        zoneId: { type: ObjectId, default: null },
        zoneName: { type: String, trim: true, default: '' },
        categoryId: { type: ObjectId, default: null },
        categoryName: { type: String, trim: true, default: '' },
        itemsUpdated: { type: Number, default: 0 },
        /** Dishes left alone: edited while the run was writing, priced at 0, or the net adjustment would leave the allowed range. */
        itemsSkipped: { type: Number, default: 0 },
        itemsCappedByMrp: { type: Number, default: 0 },
        /** Set when this entry is itself the undo of an earlier adjustment. */
        revertsAdjustmentId: { type: ObjectId, ref: 'FoodPriceAdjustment', default: null },
        isReverted: { type: Boolean, default: false },
        revertedAt: { type: Date, default: null },
        /** applying | applied | failed. Rows from the old backend have none and read as applied. */
        status: { type: String, enum: ['applying', 'applied', 'failed'], default: 'applied' },
        failureReason: { type: String, default: '' },
        /** The client's key for this one request: a double click or a retry is the same run, never two. */
        idempotencyKey: { type: String, trim: true, maxlength: 120 },
        /** Fingerprint of the request body, so one key reused for a different adjustment is refused. */
        requestHash: { type: String, default: '' },
        appliedBy: { type: ObjectId, ref: 'User', default: null },
        appliedByName: { type: String, trim: true, default: '' },
    },
    { collection: 'food_price_adjustments', timestamps: true },
);
adjustmentSchema.index({ createdAt: -1 });
// One run per key. Partial so the old backend's rows (no key) never collide.
adjustmentSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });

const sizeBefore = new mongoose.Schema({ _id: ObjectId, price: Number, basePrice: { type: Number, default: null } }, { _id: false });

/**
 * What a dish was priced at immediately before a run, and what the run wrote (collection `food_price_adjustment_snapshots`).
 * Written BEFORE the update, so a crash midway leaves a snapshot that describes dishes never changed (restoring those is
 * harmless); the reverse, changing a dish with no snapshot, cannot happen.
 */
const snapshotSchema = new mongoose.Schema(
    {
        adjustmentId: { type: ObjectId, ref: 'FoodPriceAdjustment', required: true, index: true },
        itemId: { type: ObjectId, ref: 'FoodItem', required: true },
        // Before (names kept from the old backend). basePrice null is meaningful: the row predates basePrice.
        price: { type: Number, required: true },
        basePrice: { type: Number, default: null },
        discountPercent: { type: Number, default: 0 },
        otherPrice: { type: Number, default: 0 },
        formulationPercent: { type: Number, default: null },
        formulationPrice: { type: Number, default: null },
        formulationMarkupPercent: { type: Number, default: 0 },
        formulationDiscountPercent: { type: Number, default: 0 },
        variants: { type: [sizeBefore], default: [] },
        variantBases: { type: [{ _id: ObjectId, basePrice: { type: Number, default: null } }], default: [] },
        // What the run wrote. A revert restores only a dish that still holds exactly this, so an edit made since is never undone.
        after: {
            price: Number,
            basePrice: { type: Number, default: null },
            formulationMarkupPercent: { type: Number, default: 0 },
            formulationDiscountPercent: { type: Number, default: 0 },
            variants: { type: [sizeBefore], default: [] },
        },
    },
    { collection: 'food_price_adjustment_snapshots', timestamps: true },
);
snapshotSchema.index({ adjustmentId: 1, itemId: 1 });

export const FoodPriceAdjustment = mongoose.models.FoodPriceAdjustment || mongoose.model('FoodPriceAdjustment', adjustmentSchema);
export const FoodPriceAdjustmentSnapshot = mongoose.models.FoodPriceAdjustmentSnapshot || mongoose.model('FoodPriceAdjustmentSnapshot', snapshotSchema);
