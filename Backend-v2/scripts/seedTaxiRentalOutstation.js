import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { TaxiZone } from '../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiSetPrice } from '../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiServiceStore, TaxiRentalVehicleType } from '../src/verticals/taxi/domains/rental/rental.models.js';

/**
 * Dev-only, run AFTER scripts/seedTaxi.js: gives Outstation and Rental something to try on a phone.
 *   node scripts/seedTaxiRentalOutstation.js
 * Outstation: the Indore zone allows trips up to 600 km, every vehicle's fare rule has outstation on, and driver Suresh Patel (8000000103)
 *   also takes Outstation. Rental: store "Vijay Nagar Rental Store" with staff Ramesh Verma (8000000101, sign in to the delivery app with it),
 *   and two vehicles (an Activa with 4 / 8 hour packages, a Swift Dzire) collected from that store, 20% advance.
 * Safe to run twice (everything is matched by name or phone and updated in place).
 */
const ZONE = 'Indore Taxi Zone';
await connectMongo();
try {
    const zone = await TaxiZone.findOne({ name: ZONE });
    if (!zone) throw new Error('Run scripts/seedTaxi.js first (no Indore zone).');
    await TaxiZone.updateOne({ _id: zone._id }, { $set: { maximum_distance_for_outstation_rides: 600 } });
    const rules = await TaxiSetPrice.updateMany(
        { zone_id: zone._id, pricing_scope: 'ride' },
        { $set: { enable_outstation_ride: true, outstation_base_price: 1500, outstation_base_distance: 100, outstation_price_per_distance: 12, outstation_min_km_per_day: 250, outstation_driver_allowance_per_day: 300 } },
    );
    const drv = await TaxiDriver.updateOne({ phone: '8000000103' }, { $set: { serviceCapabilities: ['taxi', 'outstation'] } });

    const store = await TaxiServiceStore.findOneAndUpdate(
        { name: 'Vijay Nagar Rental Store' },
        {
            $set: {
                address: 'Vijay Nagar, Indore', owner_name: 'Raju Store', owner_phone: '8000000900', zone_id: zone._id, latitude: 22.7533, longitude: 75.8937,
                location: { type: 'Point', coordinates: [75.8937, 22.7533] }, geofenceRadiusMeters: 25000, status: 'active', active: true,
                staff: [{ name: 'Ramesh Verma', phone: '8000000101', active: true }],
            },
        },
        { upsert: true, new: true },
    );
    const advancePayment = { enabled: true, paymentMode: 'percentage', amount: 20, label: 'Advance booking payment', notes: '' };
    const vehicles = [
        { name: 'Activa Scooter', vehicleCategory: 'Scooter', capacity: 2, luggageCapacity: 1, pricing: [
            { id: 'pkg-4h', label: '4 hours', durationHours: 4, price: 400, includedKm: 40, extraHourPrice: 80, extraKmPrice: 5, active: true },
            { id: 'pkg-8h', label: '8 hours', durationHours: 8, price: 600, includedKm: 80, extraHourPrice: 80, extraKmPrice: 5, active: true }] },
        { name: 'Swift Dzire', vehicleCategory: 'Car', capacity: 5, luggageCapacity: 2, pricing: [
            { id: 'pkg-12h', label: '12 hours', durationHours: 12, price: 2200, includedKm: 120, extraHourPrice: 200, extraKmPrice: 12, active: true }] },
    ];
    for (const v of vehicles) {
        await TaxiRentalVehicleType.findOneAndUpdate({ name: v.name }, { $set: { ...v, serviceStoreIds: [store._id], advancePayment, status: 'active', active: true } }, { upsert: true, new: true });
    }
    console.log(`Seeded: outstation on for ${rules.modifiedCount} fare rules (zone limit 600 km), driver Suresh outstation=${drv.modifiedCount ? 'on' : 'already'}, store "${store.name}" with staff 8000000101, ${vehicles.length} rental vehicles.`);
} finally {
    await disconnectMongo();
}
