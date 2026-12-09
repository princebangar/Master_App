import mongoose from 'mongoose';

/**
 * One favourited restaurant or dish (collection `food_user_favorites`).
 *
 * Its own collection rather than arrays on the customer, so a favourite is added or removed
 * with a single atomic write and rapid taps cannot interleave into a lost update, and the
 * list can grow without bloating the customer document.
 */
const wishlistSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
        entityType: { type: String, enum: ['restaurant', 'food'], required: true },
        entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    },
    { collection: 'food_user_favorites', timestamps: true },
);

// The duplicate guard: a double-tapped heart fires two adds, and the second collides here
// and is treated as "already favourited", which is the correct outcome.
wishlistSchema.index({ userId: 1, entityType: 1, entityId: 1 }, { unique: true });
// Serves the listing: everything a user favourited, newest first.
wishlistSchema.index({ userId: 1, entityType: 1, createdAt: -1 });

export const FoodWishlist = mongoose.models.FoodWishlist || mongoose.model('FoodWishlist', wishlistSchema);
