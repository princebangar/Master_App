import { sessions } from '../../src/core/auth/sessions.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { TaxiZone } from '../../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiVehicle } from '../../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { TaxiSetPrice, TaxiSurgeSlot, TaxiRideInsurancePlan } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { distanceBetweenMeters } from '../../src/verticals/taxi/domains/rides/trip.js';

/**
 * Fixtures for the taxi ride tests: a fake clock, a deterministic distance resolver, a zone over Indore, a vehicle with a
 * fare rule, and passengers / drivers with tokens. Everything is created through the models (not the API) so a test
 * states exactly the situation it is about.
 *
 * Geography: the zone covers lat 22.60-22.80, lng 75.70-75.90. PICKUP is 22.72 / 75.86 and DROP is about 5.5 km away.
 * Drivers are placed by metres north of the pickup (see `at`).
 */
export const PICKUP = [75.86, 22.72]; // [lng, lat]
export const DROP = [75.86, 22.77];
export const OUTSIDE = [77.5, 28.6];
const METERS_PER_DEG_LAT = 111_320;

/** A point `north` metres north of the pickup, as [lng, lat]. */
export const at = (north = 0, base = PICKUP) => [base[0], base[1] + north / METERS_PER_DEG_LAT];

export const makeClock = (start = Date.UTC(2026, 0, 5, 10, 0, 0)) => { // a Monday, 15:30 in Kolkata
    const clock = { t: start, now: () => clock.t, advance: (ms) => { clock.t += ms; }, date: () => new Date(clock.t) };
    return clock;
};

/** Road distance = 1.3 x the straight line, always 'road': deterministic, never shorter than the straight line. */
export const stubDistance = () => ({
    resolveDeliveryDistanceKm: async (a, b) => ({ km: (distanceBetweenMeters(a, b) * 1.3) / 1000, source: 'road' }),
});

/** A settings double with the typed readers the ride engine uses; `cfg` is mutable so a test can switch dispatch mode. */
export const makeSettings = (over = {}) => {
    const cfg = { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300, crossZone: true, batchSize: 3, maxRadiusKm: 15, expandSeconds: 45, maxGpsAccuracyM: 100, etaSort: true, etaCandidates: 6, suggestAlternative: true, alternativeAfterSeconds: 20, ...over };
    return { cfg, transportRide: async () => ({ ...cfg }), tip: async () => ({ enabled: true }), bidRide: async () => ({}), outstation: async () => ({ roundTripEnabled: cfg.roundTripEnabled !== false }) };
};

export const rect = (a, b, c, d) => [[[c, a], [d, a], [d, b], [c, b], [c, a]]]; // lat a..b, lng c..d

export const makeWorld = async () => {
    const zone = await TaxiZone.create({ name: 'Indore', geometry: { type: 'Polygon', coordinates: rect(22.6, 22.8, 75.7, 75.9) }, active: true, status: 'active', ride_surge_enabled: false });
    const sedan = await TaxiVehicle.create({ name: 'Sedan', transport_type: 'taxi', icon_types: 'car', status: 1, active: true });
    const bike = await TaxiVehicle.create({ name: 'Bike', transport_type: 'taxi', icon_types: 'bike', status: 1, active: true });
    const unpriced = await TaxiVehicle.create({ name: 'Auto', transport_type: 'taxi', icon_types: 'auto', status: 1, active: true });
    const rule = await makeRule({ zone, vehicle: sedan });
    await makeRule({ zone, vehicle: bike, over: { base_price: 20, price_per_distance: 5 } });
    return { zone, sedan, bike, unpriced, rule };
};

export const makeRule = ({ zone, vehicle, over = {} }) => TaxiSetPrice.create({
    zone_id: zone._id, vehicle_type: vehicle._id, transport_type: 'taxi', pricing_scope: 'ride',
    base_price: 50, base_distance: 2, price_per_distance: 10, time_price: 1, service_tax: 5, admin_commision_type: 1, admin_commision: 2,
    waiting_charge: 2, free_waiting_before: 3, payment_type: ['cash', 'online'],
    enable_cancellation_charge: true, free_cancellation_time: 2, fixed_cancellation_charge: 20, percentage_cancellation_charge: 0, charge_after_driver_accepted: true, charge_after_driver_reached_pickup: true, max_cancellation_fee: 0,
    active: 1, status: 'active', ...over,
});
export { TaxiSurgeSlot, TaxiRideInsurancePlan };

let n = 0;
export const makePassenger = async (over = {}) => {
    n += 1;
    const user = await Customer.create({ name: `Passenger ${n}`, phone: `90000${String(n).padStart(5, '0')}`, isVerified: true, ...over });
    const pair = await sessions.issue({ userId: String(user._id), role: 'USER' });
    return { user, token: pair.accessToken, id: String(user._id) };
};

export const makeDriver = async ({ world, clock, north = 300, vehicle, over = {} }) => {
    n += 1;
    const veh = vehicle || world.sedan;
    const driver = await TaxiDriver.create({
        name: `Driver ${n}`, phone: `80000${String(n).padStart(5, '0')}`, status: 'approved', approve: true, isOnline: true, isOnRide: false,
        vehicleNumber: `MP09AB${String(1000 + n)}`, vehicleTypeId: veh._id, vehicleIconType: veh.icon_types || 'car', zoneId: world.zone._id,
        location: { type: 'Point', coordinates: at(north) }, lastLocationAt: new Date(clock.now()), serviceCapabilities: ['taxi'], workMode: 'all', ...over,
    });
    const pair = await sessions.issue({ userId: String(driver._id), role: 'DRIVER' });
    return { driver, token: pair.accessToken, id: String(driver._id) };
};
