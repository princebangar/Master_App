import mongoose from 'mongoose';

/**
 * A menu category (collection `food_categories`), with an optional second level.
 *
 * SUB-CATEGORIES. A sub-category is a category with a `parentId`: "Biryani" under "Rice".
 * One optional pointer rather than a separate collection, because a sub-category is a
 * category in every other respect and splitting them would fork the approval, zone and
 * scope rules that already work. Unset means top level, which is every existing category,
 * so the live data needs no migration. Two levels only (quick commerce made the same
 * choice); a category whose parent is itself a child is treated as top level.
 *
 * Scope:
 *   restaurantId missing -> an admin/global category, shared across restaurants.
 *   restaurantId set     -> private to that restaurant.
 * Approval is for admin moderation; approving a restaurant's own category does not make it
 * globally reusable. Categories created before approval existed are treated as approved.
 *
 * zoneId set -> visible only in that zone; missing -> visible everywhere.
 */
const categorySchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true, index: true },
        image: { type: String, trim: true, default: '' },
        type: { type: String, trim: true, default: '' },
        foodTypeScope: { type: String, enum: ['Veg', 'Non-Veg', 'Both'], default: 'Both', index: true },
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', index: true, default: undefined },
        createdByRestaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', index: true, default: undefined },
        approvalStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'approved', index: true },
        isApproved: { type: Boolean, default: true, index: true },
        rejectionReason: { type: String, trim: true, default: '' },
        requestedAt: { type: Date },
        approvedAt: { type: Date },
        rejectedAt: { type: Date },
        globalizedAt: { type: Date },
        // An owner's change to this LIVE category, waiting for an admin (see menu/pendingEdit.js).
        pendingEdit: { type: mongoose.Schema.Types.Mixed, default: undefined },
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodZone', index: true, default: undefined },
        parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodCategory', index: true, default: undefined },
        isActive: { type: Boolean, default: true, index: true },
        sortOrder: { type: Number, default: 0, index: true },
    },
    { collection: 'food_categories', timestamps: true },
);

categorySchema.index({ isApproved: 1, createdAt: -1 });
categorySchema.index({ restaurantId: 1, isApproved: 1, createdAt: -1 });
categorySchema.index({ approvalStatus: 1, createdAt: -1 });
categorySchema.index({ createdByRestaurantId: 1, createdAt: -1 });

export const FoodCategory = mongoose.models.FoodCategory || mongoose.model('FoodCategory', categorySchema);
