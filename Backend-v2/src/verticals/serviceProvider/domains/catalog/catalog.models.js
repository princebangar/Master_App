import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Home-services catalogue (admin-owned). Workers never set a price: the admin sets one fixed price per service.
 *
 *   sv_zones       the areas where services are offered (a polygon, like the Food and QC zones)
 *   sv_categories  "AC Repair", "Plumbing" ...
 *   sv_services    "AC Gas Refill": fixed price, expected duration, the zones it is offered in
 *
 * Money is integer paise. A removed row keeps `deletedAt` so history that points at it still reads; a name is free again once removed.
 */
const zoneSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        nameNormalized: { type: String, trim: true },
        // Ring of { latitude, longitude }, same shape as Food/QC zones (core/zones/geo.js reads it)
        coordinates: {
            type: [new mongoose.Schema({ latitude: { type: Number, required: true, min: -90, max: 90 }, longitude: { type: Number, required: true, min: -180, max: 180 } }, { _id: false })],
            validate: { validator: (v) => Array.isArray(v) && v.length >= 3, message: 'A zone needs at least 3 points.' },
        },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'sv_zones', timestamps: true },
);

const categorySchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        nameNormalized: { type: String, trim: true },
        description: { type: String, trim: true, default: '' },
        image: { type: String, trim: true, default: '' },
        sortOrder: { type: Number, default: 0 },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'sv_categories', timestamps: true },
);

const serviceSchema = new mongoose.Schema(
    {
        categoryId: { type: ObjectId, ref: 'SVCategory', required: true, index: true },
        name: { type: String, required: true, trim: true },
        nameNormalized: { type: String, trim: true },
        description: { type: String, trim: true, default: '' },
        image: { type: String, trim: true, default: '' },
        // All pictures for the Service Details slider (max 8). The first one is also kept in `image` as the cover for cards.
        images: { type: [String], default: [] },
        // Fixed price for ONE unit, in paise. The booking multiplies it by the quantity.
        pricePaise: { type: Number, required: true, min: 0, validate: { validator: Number.isSafeInteger, message: 'Price must be whole paise.' } },
        // Optional MRP / original price before discount, in paise (0 = no strikethrough discount shown).
        originalPricePaise: { type: Number, default: 0, min: 0 },
        // Admin's choice: a popular service is listed under "Popular Services" on the customer app's Services home.
        isPopular: { type: Boolean, default: false, index: true },
        // Bullet list shown under "What's included" on the Service Details screen.
        inclusions: { type: [String], default: [] },
        // Customer rating (0 = hidden) and review count.
        rating: { type: Number, default: 0, min: 0, max: 5 },
        ratingCount: { type: Number, default: 0, min: 0 },
        // How long the job is expected to take: the scheduler uses it (plus the admin's buffer) to lock a worker's slot.
        durationMinutes: { type: Number, required: true, min: 5, max: 1440 },
        // Most units one booking may ask for (e.g. 3 ACs)
        maxQuantity: { type: Number, default: 10, min: 1, max: 100 },
        // Zones where it is offered. EMPTY means every zone.
        zoneIds: { type: [{ type: ObjectId, ref: 'SVZone' }], default: [] },
        sortOrder: { type: Number, default: 0 },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
        deletedAt: { type: Date, default: null },
    },
    { collection: 'sv_services', timestamps: true },
);

for (const s of [zoneSchema, categorySchema, serviceSchema]) {
    s.pre('validate', function normalise(next) {
        this.nameNormalized = String(this.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
        next();
    });
}

const live = { deletedAt: { $type: 'null' } };
zoneSchema.index({ nameNormalized: 1 }, { unique: true, partialFilterExpression: live });
categorySchema.index({ nameNormalized: 1 }, { unique: true, partialFilterExpression: live });
// The same service name may exist in two categories, not twice in one.
serviceSchema.index({ categoryId: 1, nameNormalized: 1 }, { unique: true, partialFilterExpression: live });
serviceSchema.index({ status: 1, deletedAt: 1, sortOrder: 1, name: 1 });

export const SVZone = mongoose.models.SVZone || mongoose.model('SVZone', zoneSchema);
export const SVCategory = mongoose.models.SVCategory || mongoose.model('SVCategory', categorySchema);
export const SVService = mongoose.models.SVService || mongoose.model('SVService', serviceSchema);
