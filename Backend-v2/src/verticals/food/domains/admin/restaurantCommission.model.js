import mongoose from 'mongoose';

/**
 * The commission the platform takes on one restaurant's food (collection `food_restaurant_commissions`, one per
 * restaurant). Settlement reads `commissionPercent` on the restaurant, which the admin routes keep in step with the
 * ACTIVE rule here; only percentages are supported because that is all settlement can apply.
 */
const schema = new mongoose.Schema(
    {
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', required: true, unique: true },
        defaultCommission: {
            type: { type: String, enum: ['percentage'], default: 'percentage' },
            value: { type: Number, required: true, min: 0, max: 100 },
        },
        notes: { type: String, trim: true, default: '', maxlength: 500 },
        isActive: { type: Boolean, default: true },
        createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'food_restaurant_commissions', timestamps: true },
);

export const FoodRestaurantCommission = mongoose.models.FoodRestaurantCommission || mongoose.model('FoodRestaurantCommission', schema);
