import mongoose from 'mongoose';

/**
 * What a taxi platform offers: vehicle types, goods types for parcels, the home-screen modules and the transport types.
 * Model names and collections are the old backend's (taxivehicles is also read directly by food rider onboarding).
 */

const { ObjectId } = mongoose.Schema.Types;

export const VEHICLE_ICON_TYPES = ['car', 'bike', 'auto', 'truck', 'ehcb', 'HCV', 'LCV', 'MCV', 'Luxary', 'premium', 'suv'];
export const TRANSPORT_TYPES = ['taxi', 'delivery', 'pooling', 'both'];
export const DELIVERY_CATEGORIES = ['', 'trucks', '2wheeler', 'movers'];

const vehicleSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        short_description: { type: String, default: '', trim: true },
        description: { type: String, default: '', trim: true },
        transport_type: { type: String, enum: TRANSPORT_TYPES, required: true, trim: true },
        dispatch_type: { type: String, enum: ['normal', 'bidding', 'both'], default: 'normal', trim: true },
        // A rider on a bidding vehicle is offered bid_step_count buttons of bid_step_amount each, and may not go past
        // bid_max_increase in total (0 = step x count).
        bid_step_amount: { type: Number, default: 10, min: 1 },
        bid_step_count: { type: Number, default: 4, min: 1, max: 10 },
        bid_max_increase: { type: Number, default: 0, min: 0 },
        icon_types: { type: String, enum: VEHICLE_ICON_TYPES, default: 'car', trim: true },
        capacity: { type: Number, default: 0 },
        ride_surge_amount: { type: Number, default: 0, min: 0 },
        size: { type: String, default: '' },
        is_taxi: { type: String, enum: TRANSPORT_TYPES, default: 'taxi' },
        is_accept_share_ride: { type: Number, enum: [0, 1], default: 0 },
        delivery_category: { type: String, enum: DELIVERY_CATEGORIES, default: '', trim: true },
        delivery_distance_pricing: {
            enabled: { type: Boolean, default: false },
            base_price: { type: Number, default: 0 },
            free_distance: { type: Number, default: 0 },
            distance_price: { type: Number, default: 0 },
            free_time: { type: Number, default: 0 },
            time_price: { type: Number, default: 0 },
        },
        image: { type: String, default: '', trim: true },
        icon: { type: String, default: '', trim: true },
        map_icon: { type: String, default: '', trim: true },
        status: { type: Number, enum: [0, 1], default: 1 },
        active: { type: Boolean, default: true },
        // The home-screen modules that offer this vehicle. EMPTY MEANS EVERY MODULE (data that predates the field).
        app_modules: { type: [ObjectId], ref: 'TaxiAppModule', default: [], index: true },
        supported_other_vehicle_types: { type: [ObjectId], ref: 'TaxiVehicle', default: [] },
        vehicle_preference: { type: [ObjectId], ref: 'TaxiPreference', default: [] },
    },
    { timestamps: true },
);
vehicleSchema.pre('save', function syncActiveStatus() {
    if (this.isModified('status')) this.active = this.status === 1;
    else if (this.isModified('active')) this.status = this.active ? 1 : 0;
});
vehicleSchema.index({ name: 1 });
vehicleSchema.index({ transport_type: 1, status: 1 });

export const TaxiVehicle = mongoose.models.TaxiVehicle || mongoose.model('TaxiVehicle', vehicleSchema);

const goodsTypeSchema = new mongoose.Schema(
    {
        goods_type_name: { type: String, required: true, trim: true },
        name: { type: String, default: '', trim: true },
        translation_dataset: { type: String, default: '' },
        goods_types_for: { type: String, default: 'both', trim: true },
        company_key: { type: String, default: null },
        external_id: { type: Number, default: null },
        active: { type: Number, default: 1 },
        status: { type: String, default: 'active', trim: true },
        goods_type_translation_words: { type: [mongoose.Schema.Types.Mixed], default: [] },
        icon: { type: String, default: '', trim: true },
        // Weight bands a customer picks from. The price is an EXTRA on top of the vehicle's parcel fare; each band's own
        // _id is what the apps send back, so the amount is always re-read here.
        weight_slots: {
            type: [new mongoose.Schema({
                label: { type: String, trim: true, default: '' },
                min_kg: { type: Number, min: 0, default: 0 },
                max_kg: { type: Number, min: 0, default: 0 },
                price: { type: Number, min: 0, default: 0 },
                active: { type: Boolean, default: true },
            })],
            default: [],
        },
    },
    { timestamps: true },
);
goodsTypeSchema.index({ name: 1 });
goodsTypeSchema.index({ goods_types_for: 1, status: 1 });

export const TaxiGoodsType = mongoose.models.TaxiGoodsType || mongoose.model('TaxiGoodsType', goodsTypeSchema);

const appModuleSchema = new mongoose.Schema(
    {
        name: { type: String, required: true },
        transport_type: { type: String, required: true }, // taxi, delivery
        service_type: { type: String, required: true }, // normal, rental, outstation, pooling
        icon_types_for: { type: String, default: null },
        order_by: { type: Number, default: 1 },
        short_description: { type: String, default: '' },
        description: { type: String, default: '' },
        mobile_menu_icon: { type: String, default: '' },
        mobile_menu_cover_image: { type: String, default: null },
        active: { type: Number, default: 1 }, // 1 active, 0 inactive
        company_key: { type: String, default: null },
    },
    { timestamps: true },
);

export const TaxiAppModule = mongoose.models.TaxiAppModule || mongoose.model('TaxiAppModule', appModuleSchema);

const transportTypeSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, unique: true },
        display_name: { type: String, required: true },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);

export const TaxiTransportType = mongoose.models.TaxiTransportType || mongoose.model('TaxiTransportType', transportTypeSchema);

const rideModuleSchema = new mongoose.Schema({ transport_type: String, active: { type: Boolean, default: true } }, { timestamps: true });

export const TaxiRideModule = mongoose.models.TaxiRideModule || mongoose.model('TaxiRideModule', rideModuleSchema);
