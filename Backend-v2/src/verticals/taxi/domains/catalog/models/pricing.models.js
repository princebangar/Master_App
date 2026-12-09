import mongoose from 'mongoose';

/**
 * Fare rules (set-price), time-slot surge and ride insurance plans. Model names and collections are the old backend's
 * (taxisetprices, taxisurgeslots, taxirideinsuranceplans).
 *
 * These are RULES for future rides. A ride copies the numbers it was priced with at booking time, so editing a rule
 * never changes the agreed fare of a ride that already exists (rides are built in a later slice and never read
 * these documents again after booking).
 */

const { ObjectId } = mongoose.Schema.Types;
const num = (def = 0) => ({ type: Number, default: def });

const setPriceSchema = new mongoose.Schema(
    {
        zone_id: { type: ObjectId, ref: 'TaxiZone', default: null },
        service_location_id: { type: ObjectId, ref: 'TaxiServiceLocation', default: null },
        pricing_scope: { type: String, default: 'ride', trim: true },
        transport_type: { type: String, default: 'taxi', trim: true },
        vehicle_type: { type: ObjectId, ref: 'TaxiVehicle', default: null },
        payment_type: { type: [String], default: ['cash'] },

        // The fare: base + per-km beyond base_distance + per-minute (+ waiting), then tax, then the platform fee.
        base_price: { type: Number, default: null },
        base_distance: { type: Number, default: null },
        price_per_distance: { type: Number, default: null },
        time_price: { type: Number, default: null },
        waiting_charge: { type: Number, default: null },
        free_waiting_before: { type: Number, default: null },
        free_waiting_after: { type: Number, default: null },
        service_tax: num(),
        ride_surge_amount: num(),
        eta_sequence: { type: Number, default: null },

        // Commission. *_type: 1 = percentage, 0 = fixed (the old spelling "commision" is kept: the panel sends it).
        admin_commision_type: num(1),
        admin_commision: num(),
        admin_commission_type_from_driver: num(1),
        admin_commission_from_driver: num(),
        admin_commission_type_for_owner: num(1),
        admin_commission_for_owner: num(),

        // Outstation and airport.
        outstation_base_price: num(),
        outstation_base_distance: num(),
        outstation_price_per_distance: num(),
        outstation_time_price: num(),
        // Round trips: the fewest km billed for every day away, and what the driver is paid per day for food and stay.
        outstation_min_km_per_day: num(),
        outstation_driver_allowance_per_day: num(),
        enable_airport_ride: { type: Boolean, default: false },
        enable_outstation_ride: { type: Boolean, default: false },
        airport_surge: num(),
        support_airport_fee: num(),
        support_outstation: num(),

        // Cancellation.
        enable_cancellation_charge: { type: Boolean, default: true },
        user_cancellation_fee_type: { type: String, default: 'percentage', trim: true },
        user_cancellation_fee: { type: Number, default: null },
        driver_cancellation_fee_type: { type: String, default: 'percentage', trim: true },
        driver_cancellation_fee: { type: Number, default: null },
        cancellation_fee_goes_to: { type: String, default: 'admin', trim: true },
        free_cancellation_time: num(2),
        fixed_cancellation_charge: num(),
        percentage_cancellation_charge: num(),
        charge_after_driver_accepted: { type: Boolean, default: true },
        charge_after_driver_reached_pickup: { type: Boolean, default: true },
        charge_after_otp: { type: Boolean, default: false },
        max_cancellation_fee: num(),
        enable_cancellation_reasons: { type: Boolean, default: true },
        cancellation_policy_message: { type: String, default: '' },

        // Shared rides.
        enable_ride_sharing: { type: Boolean, default: false },
        enable_shared_ride: num(),
        price_per_seat: num(),
        shared_price_per_distance: num(),
        shared_cancel_fee: num(),

        order_number: num(1),
        bill_status: num(1),
        status: { type: String, default: 'active', trim: true },
        active: num(1),
    },
    { timestamps: true },
);
setPriceSchema.index({ zone_id: 1, transport_type: 1, vehicle_type: 1 });
setPriceSchema.index({ status: 1, active: 1 });
setPriceSchema.index({ pricing_scope: 1, vehicle_type: 1 });

export const TaxiSetPrice = mongoose.models.TaxiSetPrice || mongoose.model('TaxiSetPrice', setPriceSchema);

// A time-slot surge: in these zones, on these weekdays, between these wall-clock times, rides cost `percent` more for
// every vehicle (vehicle_type_ids empty) or only those listed.
const surgeSlotSchema = new mongoose.Schema(
    {
        name: { type: String, trim: true, default: '' },
        zone_ids: [{ type: ObjectId, ref: 'TaxiZone' }],
        vehicle_type_ids: [{ type: ObjectId, ref: 'TaxiVehicle' }],
        days: [{ type: Number, min: 0, max: 6 }],
        start_time: { type: String, required: true, trim: true },
        end_time: { type: String, required: true, trim: true },
        percent: { type: Number, required: true, min: 0 },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
surgeSlotSchema.index({ zone_ids: 1, active: 1 });

export const TaxiSurgeSlot = mongoose.models.TaxiSurgeSlot || mongoose.model('TaxiSurgeSlot', surgeSlotSchema);

// A ride insurance plan a rider can add when booking. Empty vehicle_type_ids / zone_ids mean every vehicle / every zone.
const insurancePlanSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true, default: '' },
        provider: { type: String, trim: true, default: '' },
        terms_url: { type: String, trim: true, default: '' },
        cover_amount: { type: Number, min: 0, default: 0 },
        premium_type: { type: String, enum: ['flat', 'percent'], default: 'flat' },
        premium_value: { type: Number, min: 0, required: true },
        vehicle_type_ids: [{ type: ObjectId, ref: 'TaxiVehicle' }],
        zone_ids: [{ type: ObjectId, ref: 'TaxiZone' }],
        sort_order: { type: Number, default: 0 },
        active: { type: Boolean, default: true },
    },
    { timestamps: true },
);
insurancePlanSchema.index({ active: 1 });

export const TaxiRideInsurancePlan = mongoose.models.TaxiRideInsurancePlan || mongoose.model('TaxiRideInsurancePlan', insurancePlanSchema);
