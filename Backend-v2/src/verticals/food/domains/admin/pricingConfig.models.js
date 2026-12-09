import mongoose from 'mongoose';

/**
 * The small admin-configured collections pricing reads: delivery slabs, per-zone surge, and the
 * delivery zones themselves. Field names, collections and indexes match the live data.
 */
const { ObjectId } = mongoose.Schema.Types;

const deliveryCommissionRuleSchema = new mongoose.Schema(
    {
        name: { type: String, trim: true, default: '' },
        minDistance: { type: Number, required: true, min: 0 },
        maxDistance: { type: Number, default: null },
        userDeliveryFee: { type: Number, required: true, min: 0, default: 0 },
        commissionPerKm: { type: Number, required: true, min: 0 },
        basePayout: { type: Number, required: true, min: 0 },
        status: { type: Boolean, default: true, index: true },
    },
    { collection: 'food_delivery_commission_rules', timestamps: true },
);
deliveryCommissionRuleSchema.index({ createdAt: -1 });

const deliverySurgeZoneSchema = new mongoose.Schema(
    {
        zoneId: { type: ObjectId, ref: 'FoodZone', required: true, unique: true, index: true },
        isEnabled: { type: Boolean, default: false, index: true },
        surgeAmount: { type: Number, default: 0, min: 0 },
        updatedBy: { type: ObjectId, ref: 'Customer', default: null },
    },
    { collection: 'food_delivery_surge_zones', timestamps: true },
);
deliverySurgeZoneSchema.index({ createdAt: -1 });

const coordinateSchema = new mongoose.Schema(
    { latitude: { type: Number, required: true }, longitude: { type: Number, required: true } },
    { _id: false },
);

const zoneSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true, index: true },
        zoneName: { type: String, trim: true },
        country: { type: String, required: true, trim: true, default: 'India', index: true },
        serviceLocation: { type: String, trim: true }, // display label, e.g. city or area
        unit: { type: String, enum: ['kilometer', 'miles'], default: 'kilometer' },
        boundary_mode: { type: String, enum: ['polygon', 'circle'], default: 'polygon' },
        circle_center: { lat: { type: Number }, lng: { type: Number } },
        circle_radius_meters: { type: Number },
        coordinates: {
            type: [coordinateSchema],
            required() { return this.boundary_mode === 'polygon'; },
            validate: {
                validator(v) {
                    if (this.boundary_mode === 'circle') return true;
                    return Array.isArray(v) && v.length >= 3;
                },
                message: 'Zone must have at least 3 coordinates (polygon).',
            },
        },
        isActive: { type: Boolean, default: true, index: true },
        // A zone an OWNER asked for (see partner/partnerZones.service.js): switched off and `pending` until an admin approves it. Zones made in the
        // panel, and every zone that existed before this, are approved.
        approvalStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'approved', index: true },
        ownerRestaurantId: { type: ObjectId, ref: 'FoodRestaurant', default: undefined, index: true },
        rejectionReason: { type: String, trim: true, default: '' },
        requestedAt: { type: Date },
        // A change the owner made to their LIVE zone, waiting for an admin: { status, changes, submittedAt, reviewedAt, rejectionReason }.
        pendingEdit: { type: mongoose.Schema.Types.Mixed, default: undefined },
    },
    { collection: 'food_zones', timestamps: true },
);
zoneSchema.index({ isActive: 1, name: 1 });
zoneSchema.index({ country: 1, name: 1 });

// The platform ceiling on a restaurant's delivery radius: ONE document keyed 'default'. Kept out of the
// fee settings on purpose: those are versioned by createdAt and replaced wholesale by the fee page, and a
// ceiling that silently reset whenever someone saved a delivery slab would start refusing saves nobody touched.
const serviceRadiusSettingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'default', unique: true },
        maxRadiusKm: { type: Number, min: 1, max: 100, default: 20 },
    },
    { collection: 'food_service_radius_settings', timestamps: true },
);

export const FoodServiceRadiusSettings = mongoose.models.FoodServiceRadiusSettings
    || mongoose.model('FoodServiceRadiusSettings', serviceRadiusSettingsSchema);
export const FoodDeliveryCommissionRule = mongoose.models.FoodDeliveryCommissionRule
    || mongoose.model('FoodDeliveryCommissionRule', deliveryCommissionRuleSchema);
export const FoodDeliverySurgeZone = mongoose.models.FoodDeliverySurgeZone
    || mongoose.model('FoodDeliverySurgeZone', deliverySurgeZoneSchema);
export const FoodZone = mongoose.models.FoodZone || mongoose.model('FoodZone', zoneSchema);
