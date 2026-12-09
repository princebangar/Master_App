import mongoose from 'mongoose';

/**
 * Food's fee settings (collection `food_fee_settings`): the active document with the newest
 * createdAt is the one in force. Field names match the live data. Master settings (core/settings)
 * override the platform fee, its GST and the delivery tables when set.
 */
const { ObjectId } = mongoose.Schema.Types;

const feeSettingsSchema = new mongoose.Schema(
    {
        // No defaults here: the admin must explicitly configure values.
        deliveryFee: { type: Number, min: 0 },
        deliveryFeeRanges: {
            type: [new mongoose.Schema({ min: { type: Number, required: true, min: 0 }, max: { type: Number, required: true, min: 0 }, fee: { type: Number, required: true, min: 0 } }, { _id: false })],
            default: [],
        },
        deliveryFeeComputationMode: { type: String, enum: ['order_value_range', 'distance_order_value'], default: 'distance_order_value' },
        distanceOrderDeliveryFeeRules: {
            type: [new mongoose.Schema(
                {
                    distanceRuleId: { type: ObjectId, ref: 'FoodDeliveryCommissionRule', required: true },
                    priceSlabs: {
                        type: [new mongoose.Schema(
                            {
                                minOrderValue: { type: Number, required: true, min: 0 },
                                maxOrderValue: { type: Number, required: true, min: 0 },
                                deliveryFee: { type: Number, required: true, min: 0 },
                                isActive: { type: Boolean, default: true },
                            },
                            { _id: false },
                        )],
                        default: [],
                    },
                },
                { _id: false },
            )],
            default: [],
        },
        distanceSlabAdminDeliveryCommission: {
            type: [new mongoose.Schema(
                {
                    distanceRuleId: { type: ObjectId, ref: 'FoodDeliveryCommissionRule', required: true },
                    isEnabled: { type: Boolean, default: false },
                    adminDeliveryCommissionPercent: { type: Number, min: 0, max: 100, default: 0 },
                },
                { _id: false },
            )],
            default: [],
        },
        deliveryPartnerIncentiveRule: {
            type: new mongoose.Schema(
                {
                    isEnabled: { type: Boolean, default: false },
                    minOrderAmount: { type: Number, min: 0, default: 0 },
                    incentivePercent: { type: Number, min: 0, max: 100, default: 0 },
                },
                { _id: false },
            ),
            default: { isEnabled: false, minOrderAmount: 0, incentivePercent: 0 },
        },
        /** Older field: editable but never read by pricing. Replaced by `freeDeliveryRule`, which is opt-in. */
        freeDeliveryThreshold: { type: Number, min: 0 },
        // Platform-funded free delivery: within maxDistanceKm of the customer AND at or above
        // minOrderAmount the fee is waived. Admin-only: the rider is still paid in full and the
        // platform absorbs the difference. Off by default.
        freeDeliveryRule: {
            isEnabled: { type: Boolean, default: false },
            maxDistanceKm: { type: Number, min: 0, default: 3 },
            minOrderAmount: { type: Number, min: 0, default: 300 },
        },
        platformFee: { type: Number, min: 0 },
        gstRate: { type: Number, min: 0, max: 100 },
        // GST on the platform fee (a service charge, taxed separately from the food). Unset falls
        // back to 18%, not zero: a platform fee is taxable whether or not anyone filled this in.
        platformFeeGstRate: { type: Number, min: 0, max: 100 },
        codOrderLimit: { type: Number, min: 0 },
        // Platform-wide ceiling on how many of one item may be in a single order. An item's own
        // maxOrderQuantity still applies and is the tighter. Unset means 99.
        maxOrderQuantityCeiling: { type: Number, min: 1, max: 9999 },
        // Who owns the packaging charge, and how much when admin owns it. RESTAURANT mode reads the
        // per-unit charge off each menu item instead.
        packagingCharge: {
            type: new mongoose.Schema(
                {
                    isEnabled: { type: Boolean, default: false },
                    mode: { type: String, enum: ['ADMIN', 'RESTAURANT'], default: 'ADMIN' },
                    adminChargePerOrder: { type: Number, min: 0, default: 0 }, // flat, once per order, in ADMIN mode
                    adminItemsPerCharge: { type: Number, min: 0, max: 999, default: 0 }, // 5 = items 1-5 pay one charge; 0 = once per order
                },
                { _id: false },
            ),
            default: () => ({}),
        },
        // The struck-through "what you'd pay elsewhere" figure as a markup over our price, derived
        // on read so it follows a global price adjustment.
        otherPlatformPrice: {
            type: new mongoose.Schema(
                {
                    isEnabled: { type: Boolean, default: false },
                    markupPercent: { type: Number, min: 0, max: 300, default: 0 },
                    label: { type: String, trim: true, default: 'Other platforms' },
                },
                { _id: false },
            ),
            default: () => ({}),
        },
        // How the platform earns from restaurants, for all of them at once. 'commission' charges
        // each its own rate per order; 'plan' charges nothing per order (a recurring fee instead).
        // One platform-wide switch: a restaurant on a plan AND paying commission is double-charged.
        // What an order is billed under is stamped on the order itself, so changing this never
        // re-prices one that exists.
        monetizationMode: { type: String, enum: ['commission', 'plan'], default: 'commission' },
        isActive: { type: Boolean, default: true, index: true },
    },
    { collection: 'food_fee_settings', timestamps: true },
);

feeSettingsSchema.index({ isActive: 1, createdAt: -1 });

export const FoodFeeSettings = mongoose.models.FoodFeeSettings || mongoose.model('FoodFeeSettings', feeSettingsSchema);
