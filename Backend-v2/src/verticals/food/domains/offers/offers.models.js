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
        restaurantId: { type: ObjectId, ref: 'FoodRestaurant' },
        // An owner's coupon for SEVERAL of their outlets (restaurantScope 'selected'): the outlets it works in. Empty = just `restaurantId`.
        restaurantIds: { type: [ObjectId], default: undefined },
        // A coupon for particular dishes: it applies only when the cart holds one of them, and takes the discount off those lines only. Empty = the whole cart.
        itemIds: { type: [ObjectId], default: undefined },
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
    { collection: 'food_offers', timestamps: true },
);
offerSchema.index({ restaurantId: 1, createdAt: -1 });
offerSchema.index({ status: 1, showInCart: 1, endDate: 1 }); // the live offers every customer's cart and deals list reads

const offerUsageSchema = new mongoose.Schema(
    {
        offerId: { type: ObjectId, ref: 'FoodOffer', index: true, required: true },
        userId: { type: ObjectId, ref: 'Customer', index: true, required: true },
        count: { type: Number, default: 0, min: 0 },
        lastUsedAt: { type: Date, default: null },
    },
    { collection: 'food_offer_usages', timestamps: true },
);
offerUsageSchema.index({ offerId: 1, userId: 1 }, { unique: true });

const bogoItemSchema = new mongoose.Schema(
    {
        itemId: { type: ObjectId, ref: 'FoodItem', required: true },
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
        restaurantId: { type: ObjectId, ref: 'FoodRestaurant', required: true, unique: true, index: true },
        // A restaurant that switched the promotion off keeps its rows, so turning it back on does not mean rebuilding.
        isActive: { type: Boolean, default: true, index: true },
        offers: { type: [bogoItemSchema], default: [] },
        updatedByRole: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'RESTAURANT' },
    },
    { collection: 'food_bogo_offers', timestamps: true },
);

const freebieTierSchema = new mongoose.Schema(
    {
        minOrderValue: { type: Number, required: true, min: 0 }, // item subtotal, before fees and the reward itself
        rewardType: { type: String, enum: ['item', 'addon', 'manual'], default: 'item' },
        rewardItemId: { type: ObjectId, ref: 'FoodItem', default: null },
        rewardAddonId: { type: ObjectId, ref: 'FoodAddon', default: null },
        // rewardType 'manual' only: free text for a reward that is not one of the restaurant's own rows.
        rewardName: { type: String, trim: true, default: '' },
    },
    { _id: true },
);

const freebieOfferSchema = new mongoose.Schema(
    {
        restaurantId: { type: ObjectId, ref: 'FoodRestaurant', required: true, unique: true, index: true },
        isActive: { type: Boolean, default: true, index: true },
        tiers: { type: [freebieTierSchema], default: [] },
        updatedByRole: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'RESTAURANT' },
    },
    { collection: 'food_freebie_offers', timestamps: true },
);

export const FoodOffer = mongoose.models.FoodOffer || mongoose.model('FoodOffer', offerSchema);
export const FoodOfferUsage = mongoose.models.FoodOfferUsage || mongoose.model('FoodOfferUsage', offerUsageSchema);
export const FoodBogoOffer = mongoose.models.FoodBogoOffer || mongoose.model('FoodBogoOffer', bogoOfferSchema);
export const FoodFreebieOffer = mongoose.models.FoodFreebieOffer || mongoose.model('FoodFreebieOffer', freebieOfferSchema);
