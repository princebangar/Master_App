import mongoose from 'mongoose';

/**
 * An outlet (collection `food_outlets`): one physical place a restaurant serves from. The restaurant is the business
 * (identity, owner, tax papers, bank); the outlet is where it cooks: its address and map pin, zone, hours, menu photos,
 * food type, delivery settings and contact.
 *
 * Today every restaurant has ONE outlet (`isPrimary`). Orders, menu, wallet, rider dispatch and the customer listing still
 * hang off the restaurant record, so saving the primary outlet also projects the operational fields onto it (see
 * partnerOutlet.service.js). More outlets per restaurant fit this shape; making orders and menus outlet-aware is the next step.
 */
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

const pointSchema = new mongoose.Schema(
    {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number], default: undefined, validate: { validator: (v) => !v || (Array.isArray(v) && v.length === 2 && v.every(isNum)), message: 'location.coordinates must be [lng, lat]' } },
        latitude: { type: Number },
        longitude: { type: Number },
    },
    { _id: false },
);

const outletSchema = new mongoose.Schema(
    {
        restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodRestaurant', required: true },
        isPrimary: { type: Boolean, default: true },
        name: { type: String, required: true, trim: true },
        logo: { type: String, default: '', trim: true },
        images: { type: [String], default: [] },
        description: { type: String, default: '', trim: true, maxlength: 500 },
        openingTime: { type: String, trim: true },
        closingTime: { type: String, trim: true },
        openDays: { type: [String], default: [] },
        addressLine1: { type: String, trim: true },
        addressLine2: { type: String, trim: true },
        area: { type: String, trim: true },
        landmark: { type: String, trim: true },
        city: { type: String, trim: true },
        state: { type: String, trim: true },
        pincode: { type: String, trim: true },
        formattedAddress: { type: String, trim: true },
        location: { type: pointSchema, default: undefined },
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodZone', index: true },
        isVeg: { type: Boolean },
        menuImages: { type: [String], default: [] },
        cuisines: { type: [String], default: [] },
        estimatedDeliveryTimeMinutes: { type: Number, min: 1 },
        preparationTimeMinutes: { type: Number, min: 1 },
        deliveryRadiusKm: { type: Number, min: 0 },
        contactNumber: { type: String, trim: true },
        email: { type: String, default: '', trim: true },
        // What this outlet offers. Pickup is a setting for now: the customer app places delivery orders only.
        fulfilment: {
            delivery: { type: Boolean, default: true },
            pickup: { type: Boolean, default: false },
        },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'food_outlets', timestamps: true },
);

outletSchema.index({ location: '2dsphere' });
// One primary outlet per restaurant (a removed outlet gives up `isPrimary`).
outletSchema.index({ restaurantId: 1 }, { name: 'primary_outlet_per_restaurant', unique: true, partialFilterExpression: { isPrimary: true } });
outletSchema.index({ restaurantId: 1, createdAt: 1 }, { name: 'outlets_by_restaurant' });

export const FoodOutlet = mongoose.models.FoodOutlet || mongoose.model('FoodOutlet', outletSchema);
