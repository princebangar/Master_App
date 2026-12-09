import mongoose from 'mongoose';

/**
 * Taxi geography. Model names and collections are the old backend's (taxiservicelocations, taxizones,
 * taxiairports), so existing data keeps working. Zones and airports hold GeoJSON with a 2dsphere index: ride
 * dispatch finds a pickup's zone with $geoIntersects.
 */

const { ObjectId } = mongoose.Schema.Types;

const serviceLocationSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        legacy_id: { type: String, default: '', trim: true, index: true },
        company_key: { type: String, default: null, trim: true },
        service_location_name: { type: String, required: true, trim: true },
        address: { type: String, default: '', trim: true },
        country: { type: mongoose.Schema.Types.Mixed, default: 'India' },
        translation_dataset: { type: String, default: '', trim: true },
        currency_name: { type: String, default: 'Indian Rupee', trim: true },
        currency_symbol: { type: String, default: '₹', trim: true },
        currency_code: { type: String, default: 'INR', trim: true, uppercase: true },
        timezone: { type: String, default: 'Asia/Kolkata', trim: true },
        currency_pointer: { type: String, default: 'ltr', trim: true },
        unit: { type: String, default: 'km', trim: true },
        latitude: { type: Number, default: 22.7196 },
        longitude: { type: Number, default: 75.8577 },
        location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: { type: [Number], default: [75.8577, 22.7196] },
        },
        status: { type: String, enum: ['active', 'inactive'], default: 'active' },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
serviceLocationSchema.index({ location: '2dsphere' });
serviceLocationSchema.index({ name: 1 });
serviceLocationSchema.index({ country: 1, status: 1 });

export const TaxiServiceLocation = mongoose.models.TaxiServiceLocation || mongoose.model('TaxiServiceLocation', serviceLocationSchema);

const zoneSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null },
        unit: { type: String, default: 'km', trim: true },
        peak_zone_ride_count: { type: Number, default: null },
        peak_zone_radius: { type: Number, default: null },
        peak_zone_selection_duration: { type: Number, default: null },
        peak_zone_duration: { type: Number, default: null },
        peak_zone_surge_percentage: { type: Number, default: null },
        ride_surge_enabled: { type: Boolean, default: false },
        maximum_distance_for_regular_rides: { type: Number, default: null },
        maximum_distance_for_outstation_rides: { type: Number, default: null },
        active: { type: Boolean, default: true },
        status: { type: String, default: 'active', trim: true },
        boundary_mode: { type: String, enum: ['polygon', 'circle'], default: 'polygon', trim: true },
        circle_center: { lat: { type: Number, default: null }, lng: { type: Number, default: null } },
        circle_radius_meters: { type: Number, default: null },
        // Landmarks the rider app offers as destinations inside this zone, in the order the admin arranged them.
        popular_places: [
            {
                name: { type: String, trim: true, default: '' },
                image: { type: String, trim: true, default: '' },
                address: { type: String, trim: true, default: '' },
                location: { lat: { type: Number, default: null }, lng: { type: Number, default: null } },
                active: { type: Boolean, default: true },
            },
        ],
        geometry: {
            type: { type: String, enum: ['Polygon'], required: true },
            coordinates: { type: [[[Number]]], required: true },
        },
    },
    { timestamps: true },
);
zoneSchema.index({ geometry: '2dsphere' });
zoneSchema.index({ service_location_id: 1, active: 1 });

export const TaxiZone = mongoose.models.TaxiZone || mongoose.model('TaxiZone', zoneSchema);

const pointSchema = new mongoose.Schema({ type: { type: String, enum: ['Point'], required: true }, coordinates: { type: [Number], required: true } }, { _id: false });
const polygonSchema = new mongoose.Schema({ type: { type: String, enum: ['Polygon'], required: true }, coordinates: { type: [[[Number]]], required: true } }, { _id: false });

const airportSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        code: { type: String, default: '', trim: true, uppercase: true },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null },
        zone_id: { type: ObjectId, ref: 'TaxiZone', default: null },
        terminal: { type: String, default: '', trim: true },
        address: { type: String, default: '', trim: true },
        contact_number: { type: String, default: '', trim: true },
        latitude: { type: Number, default: null },
        longitude: { type: Number, default: null },
        location: { type: pointSchema, default: undefined },
        boundary: { type: polygonSchema, default: undefined },
        airport_surge: { type: Number, default: 0, min: 0 },
        support_airport_fee: { type: Number, default: 0, min: 0 },
        status: { type: String, enum: ['active', 'inactive'], default: 'active' },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
airportSchema.index({ name: 1 });
airportSchema.index({ code: 1 });
airportSchema.index({ service_location_id: 1, status: 1 });
airportSchema.index({ location: '2dsphere' });
airportSchema.index({ boundary: '2dsphere' });

export const TaxiAirport = mongoose.models.TaxiAirport || mongoose.model('TaxiAirport', airportSchema);
