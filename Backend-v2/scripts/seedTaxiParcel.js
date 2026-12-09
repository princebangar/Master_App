import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { TaxiZone } from '../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiVehicle, TaxiGoodsType } from '../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { TaxiSetPrice } from '../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiDriver } from '../src/verticals/taxi/domains/people/drivers/driver.model.js';

/**
 * Dev-only: gives Parcel delivery something to book, on top of `scripts/seedTaxi.js` (run that first: it makes the Indore zone).
 *   node scripts/seedTaxiParcel.js            adds 3 delivery vehicles with fares, 5 goods types with weight bands, 3 online parcel drivers
 *   node scripts/seedTaxiParcel.js --remove   takes exactly those back out
 * Safe to run twice: every record is matched by name and updated in place. Vehicles are marked by their description, goods types
 * by their `company_key`, and the drivers by their phone numbers (8000000201 to 8000000203).
 */
const ZONE = 'Indore Taxi Zone';
const MARK = 'Seeded for development (scripts/seedTaxiParcel.js)';
const KEY = 'seed-parcel';

const VEHICLES = [
    { name: 'Bike Parcel', icon: 'bike', category: '2wheeler', capacity: 1, size: 'Up to 10 kg', base: 25, baseKm: 3, perKm: 7, perMin: 0.4 },
    { name: 'Tempo', icon: 'truck', category: 'trucks', capacity: 1, size: 'Up to 500 kg', base: 120, baseKm: 3, perKm: 16, perMin: 0.8 },
    { name: 'Mini Truck', icon: 'truck', category: 'trucks', capacity: 1, size: 'Up to 1 tonne', base: 220, baseKm: 3, perKm: 24, perMin: 1 },
];

const GOODS = [
    { name: 'Documents', slots: [['Up to 1 kg', 0, 1, 0], ['1 to 3 kg', 1, 3, 15]] },
    { name: 'Food and groceries', slots: [['Up to 5 kg', 0, 5, 0], ['5 to 15 kg', 5, 15, 30], ['15 to 30 kg', 15, 30, 70]] },
    { name: 'Clothes and shoes', slots: [['Up to 5 kg', 0, 5, 0], ['5 to 15 kg', 5, 15, 30]] },
    { name: 'Electronics', slots: [['Up to 5 kg', 0, 5, 20], ['5 to 15 kg', 5, 15, 50], ['15 to 40 kg', 15, 40, 120]] },
    { name: 'Furniture and household', slots: [['Up to 50 kg', 0, 50, 100], ['50 to 200 kg', 50, 200, 250], ['200 to 500 kg', 200, 500, 500]] },
];

const DRIVERS = [
    { name: 'Mukesh Rathore', phone: '8000000201', plate: 'MP09PX2001', v: 'Bike Parcel', lat: 22.7245, lng: 75.8835 },
    { name: 'Salim Qureshi', phone: '8000000202', plate: 'MP09PX2002', v: 'Tempo', lat: 22.7231, lng: 75.8812 },
    { name: 'Kailash Yadav', phone: '8000000203', plate: 'MP09PX2003', v: 'Mini Truck', lat: 22.7219, lng: 75.8841 },
];
const PHONES = DRIVERS.map((d) => d.phone);

const remove = async () => {
    const vehicles = await TaxiVehicle.find({ description: MARK }).select('_id').lean();
    const out = {
        drivers: (await TaxiDriver.deleteMany({ phone: { $in: PHONES } })).deletedCount,
        prices: (await TaxiSetPrice.deleteMany({ vehicle_type: { $in: vehicles.map((v) => v._id) } })).deletedCount,
        vehicles: (await TaxiVehicle.deleteMany({ _id: { $in: vehicles.map((v) => v._id) } })).deletedCount,
        goods: (await TaxiGoodsType.deleteMany({ company_key: KEY })).deletedCount,
    };
    console.log('Removed', out);
};

const add = async () => {
    const zone = await TaxiZone.findOne({ name: ZONE }).lean();
    if (!zone) throw new Error(`The zone "${ZONE}" is missing: run "node scripts/seedTaxi.js" first.`);
    const byName = {};
    for (const v of VEHICLES) {
        const veh = await TaxiVehicle.findOneAndUpdate(
            { name: v.name, description: MARK },
            { $set: { transport_type: 'delivery', delivery_category: v.category, icon_types: v.icon, capacity: v.capacity, size: v.size, status: 1, active: true, short_description: v.size } },
            { upsert: true, new: true },
        );
        byName[v.name] = veh;
        await TaxiSetPrice.findOneAndUpdate(
            { zone_id: zone._id, vehicle_type: veh._id, pricing_scope: 'ride' },
            {
                $set: {
                    transport_type: 'delivery', base_price: v.base, base_distance: v.baseKm, price_per_distance: v.perKm, time_price: v.perMin, service_tax: 5,
                    admin_commision_type: 1, admin_commision: 5, admin_commission_type_from_driver: 1, admin_commission_from_driver: 5, waiting_charge: 2, free_waiting_before: 5, payment_type: ['cash', 'online'],
                    enable_cancellation_charge: true, free_cancellation_time: 2, fixed_cancellation_charge: 20, percentage_cancellation_charge: 0, cancellation_fee_goes_to: 'driver', driver_cancellation_fee_type: 'fixed', driver_cancellation_fee: 10,
                    charge_after_driver_accepted: true, charge_after_driver_reached_pickup: true, active: 1, status: 'active',
                },
            },
            { upsert: true, new: true },
        );
    }
    for (const g of GOODS) {
        await TaxiGoodsType.findOneAndUpdate(
            { goods_type_name: g.name, company_key: KEY },
            { $set: { name: g.name, goods_types_for: 'both', status: 'active', active: 1, weight_slots: g.slots.map(([label, min, max, price]) => ({ label, min_kg: min, max_kg: max, price, active: true })) } },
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
                    lastLocationAt: new Date(), serviceCapabilities: ['parcel'], workMode: 'all',
                },
            },
            { upsert: true, new: true },
        );
    }
    console.log(`Seeded: ${VEHICLES.length} delivery vehicles with fares, ${GOODS.length} goods types with weight bands, ${DRIVERS.length} online parcel drivers.`);
};

await connectMongo();
try {
    if (process.argv.includes('--remove')) await remove();
    else await add();
} finally {
    await disconnectMongo();
}
