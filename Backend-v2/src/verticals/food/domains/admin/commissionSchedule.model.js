import mongoose from 'mongoose';

/**
 * A commission rate that applies only for a period: a festive week, a launch promotion, a renegotiated month
 * (collection `food_commission_schedules`, same fields as the old backend).
 *
 * Separate from FoodRestaurantCommission, which holds ONE standing rate per restaurant. A restaurant has one default and any
 * number of dated overrides. `restaurantId: null` means every restaurant, so a platform-wide festive rate is one row. A
 * restaurant's own schedule beats a platform-wide one for the same dates (orders/commissionRate.js owns that rule).
 */
const schema = new mongoose.Schema(
    {
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', default: null, index: true },
        /** Shown in the admin list and stamped on the order, so a rate can be explained later. */
        label: { type: String, trim: true, default: '' },
        commission: {
            type: { type: String, enum: ['percentage', 'amount'], default: 'percentage' },
            value: { type: Number, default: 0, min: 0 },
        },
        startsAt: { type: Date, required: true, index: true },
        endsAt: { type: Date, required: true, index: true },
        status: { type: Boolean, default: true, index: true },
        notes: { type: String, trim: true, default: '' },
        createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'food_commission_schedules', timestamps: true },
);
schema.index({ status: 1, startsAt: 1, endsAt: 1 });
schema.index({ restaurantId: 1, status: 1, startsAt: 1, endsAt: 1 });

export const FoodCommissionSchedule = mongoose.models.FoodCommissionSchedule || mongoose.model('FoodCommissionSchedule', schema);
