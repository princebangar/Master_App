import mongoose from 'mongoose';

/**
 * The promotion collections: coupons and their per-customer usage, buy-one-get-one, and the
 * spend-threshold freebie ladder. Field names, collections and indexes match the live data.
 *
 * BOGO and freebie are ONE document per restaurant holding every row: both panels edit the whole
 * list as a single form, so saving is one atomic write instead of a create/update/delete
 * reconciliation that can half-apply. Kept out of the menu item on purpose: a dish on offer this
 * fortnight is a promotion with its own lifecycle, and the menu forms, bulk uploader and approval
 * workflow should not have to learn a field none of them own.
 */
const { ObjectId } = mongoose.Schema.Types;

const offerSchema = new mongoose.Schema(
    {
        couponCode: { type: String, required: true, trim: true, uppercase: true, unique: true },
        discountType: { type: String, enum: ['percentage', 'flat-price'], default: 'percentage', index: true },
        discountValue: { type: Number, required: true, min: 0 },
        customerScope: { type: String, enum: ['all', 'first-time'], default: 'all', index: true },
        restaurantScope: { type: String, enum: ['all', 'selected'], default: 'all', index: true },
        restaurantId: { type: ObjectId, ref: 'QCSeller' },
        minOrderValue: { type: Number, default: 0, min: 0 },
        maxDiscount: { type: Number, default: null, min: 0 },
        usageLimit: { type: Number, default: null, min: 0 }, // 0 / null = unlimited
        perUserLimit: { type: Number, default: null, min: 0 },
        usedCount: { type: Number, default: 0, min: 0 },
        startDate: { type: Date },
        isFirstOrderOnly: { type: Boolean, default: false },
        endDate: { type: Date },
        status: { type: String, enum: ['active', 'paused', 'inactive'], default: 'active', index: true },
        showInCart: { type: Boolean, default: true },
        // Who created it decides who PAYS for it: ADMIN means the platform funded it.
        createdByRole: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'ADMIN', index: true },
    },
    { collection: 'qc_offers', timestamps: true },
);
offerSchema.index({ restaurantId: 1, createdAt: -1 });

const offerUsageSchema = new mongoose.Schema(
    {
        offerId: { type: ObjectId, ref: 'QCOffer', index: true, required: true },
        userId: { type: ObjectId, ref: 'Customer', index: true, required: true },
        count: { type: Number, default: 0, min: 0 },
        lastUsedAt: { type: Date, default: null },
    },
    { collection: 'qc_offer_usages', timestamps: true },
);
offerUsageSchema.index({ offerId: 1, userId: 1 }, { unique: true });

const bogoItemSchema = new mongoose.Schema(
    {
        itemId: { type: ObjectId, ref: 'QCItem', required: true },
        buyQty: { type: Number, default: 1, min: 1 }, // buy N, get M: defaults are the classic offer
        getQty: { type: Number, default: 1, min: 1 },
        // Free units this dish may give away on one order across every variant of it. Null means
        // uncapped; the cap exists so one 40-unit order cannot empty a kitchen.
        maxFreeUnitsPerOrder: { type: Number, default: null, min: 1 },
        startDate: { type: Date, default: null }, // absent means always on; the end is exclusive
        endDate: { type: Date, default: null },
    },
    { _id: true },
);

const bogoOfferSchema = new mongoose.Schema(
    {
        restaurantId: { type: ObjectId, ref: 'QCSeller', required: true, unique: true, index: true },
        // A restaurant that switched the promotion off keeps its rows, so turning it back on does not mean rebuilding.
        isActive: { type: Boolean, default: true, index: true },
        offers: { type: [bogoItemSchema], default: [] },
        updatedByRole: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'RESTAURANT' },
    },
    { collection: 'qc_bogo_offers', timestamps: true },
);

const freebieTierSchema = new mongoose.Schema(
    {
        minOrderValue: { type: Number, required: true, min: 0 }, // item subtotal, before fees and the reward itself
        rewardType: { type: String, enum: ['item', 'addon', 'manual'], default: 'item' },
        rewardItemId: { type: ObjectId, ref: 'QCItem', default: null },
        rewardAddonId: { type: ObjectId, ref: 'QCAddon', default: null },
        // rewardType 'manual' only: free text for a reward that is not one of the restaurant's own rows.
        rewardName: { type: String, trim: true, default: '' },
    },
    { _id: true },
);

const freebieOfferSchema = new mongoose.Schema(
    {
        restaurantId: { type: ObjectId, ref: 'QCSeller', required: true, unique: true, index: true },
        isActive: { type: Boolean, default: true, index: true },
        tiers: { type: [freebieTierSchema], default: [] },
        updatedByRole: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'RESTAURANT' },
    },
    { collection: 'qc_freebie_offers', timestamps: true },
);

export const QCOffer = mongoose.models.QCOffer || mongoose.model('QCOffer', offerSchema);
export const QCOfferUsage = mongoose.models.QCOfferUsage || mongoose.model('QCOfferUsage', offerUsageSchema);
export const QCBogoOffer = mongoose.models.QCBogoOffer || mongoose.model('QCBogoOffer', bogoOfferSchema);
export const QCFreebieOffer = mongoose.models.QCFreebieOffer || mongoose.model('QCFreebieOffer', freebieOfferSchema);
