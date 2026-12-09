import mongoose from 'mongoose';

/**
 * A restaurant brand (collection `food_restaurant_brands`): the business that owns several outlets, e.g. "Spice Garden" with outlets in
 * Vijay Nagar and Palasia. An OUTLET is an ordinary `food_restaurants` document with a `brandId` and an `outletName`: it keeps its own
 * address, zone, menu, wallet, orders and approval, which is why customers, riders and every existing screen need no change. A restaurant
 * with no `brandId` is a standalone restaurant, exactly as before.
 *
 * The brand itself carries only what is shared: its name, logo, owner contact and an active/inactive flag. Money stays per outlet.
 */
const brandSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        // lower-cased, single-spaced: the uniqueness key among brands that are not removed
        nameNormalized: { type: String, trim: true },
        description: { type: String, trim: true, default: '' },
        logo: { type: String, trim: true, default: '' },
        ownerName: { type: String, trim: true, default: '' },
        ownerPhone: { type: String, trim: true, default: '' },
        ownerPhoneLast10: { type: String, trim: true, default: '' },
        ownerEmail: { type: String, trim: true, default: '' },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'food_restaurant_brands', timestamps: true },
);

brandSchema.pre('validate', function normalise(next) {
    this.nameNormalized = String(this.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const digits = String(this.ownerPhone || '').replace(/\D/g, '');
    this.ownerPhoneLast10 = digits ? digits.slice(-10) : '';
    next();
});

// Two live brands cannot share a name; a removed brand frees its name.
brandSchema.index({ nameNormalized: 1 }, { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } });
brandSchema.index({ ownerPhoneLast10: 1 });

export const FoodBrand = mongoose.models.FoodBrand || mongoose.model('FoodBrand', brandSchema);
