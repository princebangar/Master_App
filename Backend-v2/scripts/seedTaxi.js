import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { TaxiServiceLocation, TaxiZone } from '../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiVehicle } from '../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { TaxiSetPrice } from '../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';

/**
 * Dev-only: gives Taxi something to book in Indore, so the customer app can be tried end to end.
 *   node scripts/seedTaxi.js            adds an Indore service area and zone, 4 vehicle types with fares, and 4 online drivers
 *   node scripts/seedTaxi.js --remove   takes exactly those back out
 * Safe to run twice: every record is matched by name and updated in place. Customers see these names in the app, so they carry
 * no tag: the vehicles are marked by their description and the drivers by their phone numbers (8000000101 to 8000000104).
 */
const ZONE = 'Indore Taxi Zone';
const AREA = 'Indore';
const MARK = 'Seeded for development (scripts/seedTaxi.js)';
const rect = (south, north, west, east) => [[[west, south], [east, south], [east, north], [west, north], [west, south]]]; // [lng, lat] ring

const VEHICLES = [
    { name: 'Bike', icon: 'bike', capacity: 1, base: 20, baseKm: 2, perKm: 6, perMin: 0.5 },
    { name: 'Auto', icon: 'auto', capacity: 3, base: 30, baseKm: 2, perKm: 9, perMin: 0.8 },
    { name: 'Cab Economy', icon: 'car', capacity: 4, base: 45, baseKm: 2, perKm: 11, perMin: 1 },
    { name: 'Cab Premium', icon: 'premium', capacity: 4, base: 60, baseKm: 2, perKm: 14, perMin: 1.2 },
];

const DRIVERS = [
    { name: 'Ramesh Verma', phone: '8000000101', plate: 'MP09TX1001', v: 'Bike', lat: 22.7245, lng: 75.8835 },
    { name: 'Imran Khan', phone: '8000000102', plate: 'MP09TX1002', v: 'Auto', lat: 22.7231, lng: 75.8812 },
    { name: 'Suresh Patel', phone: '8000000103', plate: 'MP09TX1003', v: 'Cab Economy', lat: 22.7219, lng: 75.8841 },
    { name: 'Deepak Joshi', phone: '8000000104', plate: 'MP09TX1004', v: 'Cab Premium', lat: 22.7262, lng: 75.8798 },
];
const PHONES = DRIVERS.map((d) => d.phone);

const remove = async () => {
    const zones = await TaxiZone.find({ name: ZONE }).select('_id').lean();
    const vehicles = await TaxiVehicle.find({ description: MARK }).select('_id').lean();
    const out = {
        drivers: (await TaxiDriver.deleteMany({ phone: { $in: PHONES } })).deletedCount,
        prices: (await TaxiSetPrice.deleteMany({ zone_id: { $in: zones.map((z) => z._id) } })).deletedCount,
        vehicles: (await TaxiVehicle.deleteMany({ _id: { $in: vehicles.map((v) => v._id) } })).deletedCount,
        zones: (await TaxiZone.deleteMany({ name: ZONE })).deletedCount,
        areas: (await TaxiServiceLocation.deleteMany({ name: AREA })).deletedCount,
    };
    console.log('Removed', out);
};

const add = async () => {
    const area = await TaxiServiceLocation.findOneAndUpdate(
        { name: AREA },
        { $set: { service_location_name: AREA, address: 'Indore, Madhya Pradesh', latitude: 22.7196, longitude: 75.8577, location: { type: 'Point', coordinates: [75.8577, 22.7196] }, status: 'active', active: true } },
        { upsert: true, new: true },
    );
    const zone = await TaxiZone.findOneAndUpdate(
        { name: ZONE },
        { $set: { geometry: { type: 'Polygon', coordinates: rect(22.55, 22.9, 75.7, 76.05) }, active: true, status: 'active', ride_surge_enabled: false, service_location_id: area._id } },
        { upsert: true, new: true },
    );
    const byName = {};
    for (const v of VEHICLES) {
        const veh = await TaxiVehicle.findOneAndUpdate(
            { name: v.name, description: MARK },
            { $set: { transport_type: 'taxi', icon_types: v.icon, capacity: v.capacity, status: 1, active: true, short_description: `${v.capacity} seat${v.capacity > 1 ? 's' : ''}` } },
            { upsert: true, new: true },
        );
        byName[v.name] = veh;
        await TaxiSetPrice.findOneAndUpdate(
            { zone_id: zone._id, vehicle_type: veh._id, pricing_scope: 'ride' },
            {
                $set: {
                    transport_type: 'taxi', base_price: v.base, base_distance: v.baseKm, price_per_distance: v.perKm, time_price: v.perMin, service_tax: 5,
                    admin_commision_type: 1, admin_commision: 5, admin_commission_type_from_driver: 1, admin_commission_from_driver: 5, waiting_charge: 2, free_waiting_before: 3, payment_type: ['cash', 'online'],
                    enable_cancellation_charge: true, free_cancellation_time: 2, fixed_cancellation_charge: 20, percentage_cancellation_charge: 0, cancellation_fee_goes_to: 'driver', driver_cancellation_fee_type: 'fixed', driver_cancellation_fee: 10,
                    charge_after_driver_accepted: true, charge_after_driver_reached_pickup: true, active: 1, status: 'active',
                },
            },
            { upsert: true, new: true },
        );
    }
    for (const d of DRIVERS) {
        const veh = byName[d.v];
        await TaxiDriver.findOneAndUpdate(
            { phone: d.phone },
            {
                $set: {
                    name: d.name, status: 'approved', approve: true, isOnline: true, isOnRide: false, vehicleNumber: d.plate,
                    vehicleTypeId: veh._id, vehicleIconType: veh.icon_types, zoneId: zone._id, location: { type: 'Point', coordinates: [d.lng, d.lat] },
                    lastLocationAt: new Date(), serviceCapabilities: ['taxi'], workMode: 'all',
                },
            },
            { upsert: true, new: true },
        );
    }
    console.log(`Seeded: 1 service area, 1 zone (Indore), ${VEHICLES.length} vehicle types with fares, ${DRIVERS.length} online drivers.`);
};

await connectMongo();
try {
    if (process.argv.includes('--remove')) await remove();
    else await add();
} finally {
    await disconnectMongo();
}
