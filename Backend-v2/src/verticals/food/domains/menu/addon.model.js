import mongoose from 'mongoose';

/**
 * A restaurant's add-on (collection `food_addons`): "extra raita", "extra cheese".
 *
 * `draft` is what the restaurant is editing and what admin approves or rejects; `published` is what
 * the customer app sees and what is charged, kept while a new draft is pending. Charging from the
 * draft would sell an unapproved price.
 */
const payloadSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true, default: '' },
        price: { type: Number, required: true, min: 0 },
        image: { type: String, trim: true, default: '' },
        images: { type: [String], default: [] },
    },
    { _id: false },
);

const addonSchema = new mongoose.Schema(
    {
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', required: true, index: true },
        draft: { type: payloadSchema, required: true },
        published: { type: payloadSchema, default: null },
        approvalStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
        rejectionReason: { type: String, trim: true, default: '' },
        requestedAt: { type: Date, default: null, index: true },
        approvedAt: { type: Date, default: null },
        rejectedAt: { type: Date, default: null },
        isAvailable: { type: Boolean, default: true, index: true }, // operational toggle; the customer app filters on it
        isDeleted: { type: Boolean, default: false, index: true }, // soft delete, for safety and audit
    },
    { collection: 'food_addons', timestamps: true },
);

addonSchema.index({ restaurantId: 1, isDeleted: 1, createdAt: -1 });
addonSchema.index({ approvalStatus: 1, isDeleted: 1, requestedAt: -1 });
addonSchema.index({ restaurantId: 1, approvalStatus: 1, isDeleted: 1, requestedAt: -1 });

export const FoodAddon = mongoose.models.FoodAddon || mongoose.model('FoodAddon', addonSchema);
