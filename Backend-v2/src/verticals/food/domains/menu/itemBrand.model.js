import mongoose from 'mongoose';

/**
 * An ITEM brand (collection `food_item_brands`): the make a dish is sold under, e.g. "Amul", "Coca-Cola", "Lay's", "Kurkure". A dish
 * (`food_items`) points at one with an optional `itemBrandId`, chosen from a dropdown on the dish form (admin and partner app), and the
 * customer app can show "Shop by brand".
 *
 * This is NOT the restaurant brand in brand.model.js ("Domino's" the business that owns several outlets). That one groups restaurants; this
 * one labels dishes. They never reference each other.
 */
const itemBrandSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        // lower-cased, single-spaced: the uniqueness key among brands that are not removed
        nameNormalized: { type: String, trim: true },
        description: { type: String, trim: true, default: '' },
        logo: { type: String, trim: true, default: '' },
        // lower number first in dropdowns and on the customer app; ties by name
        sortOrder: { type: Number, default: 0 },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'food_item_brands', timestamps: true },
);

itemBrandSchema.pre('validate', function normalise(next) {
    this.nameNormalized = String(this.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    next();
});

// Two live brands cannot share a name; a removed brand frees its name.
itemBrandSchema.index({ nameNormalized: 1 }, { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } });
itemBrandSchema.index({ status: 1, deletedAt: 1, sortOrder: 1, name: 1 });

export const FoodItemBrand = mongoose.models.FoodItemBrand || mongoose.model('FoodItemBrand', itemBrandSchema);
