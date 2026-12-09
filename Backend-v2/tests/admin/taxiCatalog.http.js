import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { TaxiZone, TaxiServiceLocation } from '../../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { TaxiVehicle } from '../../src/verticals/taxi/domains/catalog/models/vehicle.models.js';

const sq = (a, b, c, d) => [{ lat: a, lng: c }, { lat: a, lng: d }, { lat: b, lng: d }, { lat: b, lng: c }];
const BASE = '/taxi/admin';

describe('taxi catalog: zones, locations, airports, vehicles, fares, surge, insurance, goods, modules (real app, real replica set)', () => {
    let app; let boss; let reader; let writer; let foodAdmin; let userToken;

    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        boss = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
        reader = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_pricing.read'] });
        writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_pricing.write'] });
        foodAdmin = await app.makeAdmin({ adminLevel: 'food_superadmin' });
        const customer = await Customer.create({ phone: '9400000001', name: 'Asha' });
        userToken = (await sessions.issue({ userId: String(customer._id), role: 'USER' })).accessToken;
    });

    const as = (a) => (method, path, body) => app.call(method, `${BASE}${path}`, { token: a.token, body });
    const T = (method, path, body) => as(boss)(method, path, body);
    const mkLocation = async (name = 'Indore') => (await T('POST', '/service-locations', { name, country: 'India', currency_code: 'inr', currency_symbol: '₹', timezone: 'Asia/Kolkata' })).body.data;
    const mkZone = async (loc, name = 'Zone A') => (await T('POST', '/zones', { name, service_location_id: loc.id, boundary_mode: 'polygon', coordinates: sq(22.6, 22.8, 75.7, 75.9), unit: 'km' })).body.data;
    const mkVehicle = async (name = 'Sedan', over = {}) => (await T('POST', '/types/vehicle-types', { name, transport_type: 'taxi', icon_types: 'car', capacity: 4, ...over })).body.data;
    const fare = { base_price: '50', base_distance: '2', price_per_distance: '12', time_price: '1', waiting_charge: '1', service_tax: '5', admin_commision_type: '1', admin_commision: '10', payment_type: ['cash', 'online'] };

    describe('who may do what', () => {
        test('no token is 401; a food admin is 403; a read-only taxi admin can read and not write; a writer can write', async () => {
            assert.equal((await app.call('GET', `${BASE}/zones`)).status, 401);
            assert.equal((await as(foodAdmin)('GET', '/zones')).status, 403);
            assert.equal((await as(foodAdmin)('POST', '/service-locations', { name: 'X' })).status, 403);
            assert.equal((await as(reader)('GET', '/service-locations')).status, 200);
            assert.equal((await as(reader)('POST', '/service-locations', { name: 'Nope' })).status, 403);
            assert.equal((await as(writer)('POST', '/service-locations', { name: 'Yes City', country: 'India' })).status, 201);
        });
        test('every admin write route refuses a customer token', async () => {
            const loc = await mkLocation();
            for (const [m, p, b] of [['POST', '/zones', { name: 'Z' }], ['POST', '/service-locations', { name: 'Q' }], ['PATCH', `/service-locations/${loc.id}`, { name: 'Hack' }], ['DELETE', `/service-locations/${loc.id}`], ['POST', '/types/vehicle-types', { name: 'V', transport_type: 'taxi' }], ['POST', '/types/set-prices', {}], ['POST', '/goods-types', { name: 'G' }]]) {
                const r = await app.call(m, `${BASE}${p}`, { token: userToken, body: b });
                assert.equal(r.status, 403, `${m} ${p}`);
            }
            assert.equal((await TaxiServiceLocation.findById(loc.id)).name, 'Indore');
        });
        test('a taxi ride reader can read the plain lists but a sub-admin with no taxi permission cannot', async () => {
            const rides = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_rides.read'] });
            const none = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['orders.read'] });
            assert.equal((await as(rides)('GET', '/types/vehicle-types')).status, 200);
            assert.equal((await as(rides)('GET', '/zones')).status, 200);
            assert.equal((await as(none)('GET', '/zones')).status, 403);
            assert.equal((await as(rides)('POST', '/zones', { name: 'No' })).status, 403);
        });
    });

    describe('service locations', () => {
        test('create, list, update, duplicate refused, bad input refused, audited', async () => {
            const loc = await mkLocation('Bhopal');
            assert.equal(loc.currency_code, 'INR');
            assert.equal(loc.location.coordinates.length, 2);
            assert.equal((await T('POST', '/service-locations', { name: 'bhopal', country: 'India' })).status, 409);
            assert.equal((await T('POST', '/service-locations', { name: 'Bad TZ', timezone: 'Mars/Base' })).status, 400);
            assert.equal((await T('POST', '/service-locations', { name: 'Bad cur', currency_code: 'RUPEES' })).status, 400);
            assert.equal((await T('POST', '/service-locations', { name: 'A', country: 'India' })).status, 400);
            const upd = await T('PATCH', `/service-locations/${loc.id}`, { name: 'Bhopal City', status: 'inactive' });
            assert.equal(upd.status, 200);
            assert.equal(upd.body.data.active, false);
            const list = await T('GET', '/service-locations');
            assert.equal(list.body.data.results.length, 1);
            assert.equal(list.body.data.results[0].name, 'Bhopal City');
            assert.ok(await AuditLog.countDocuments({ action: 'taxi.service_location.update' }));
        });
        test('delete is refused while a zone uses it', async () => {
            const loc = await mkLocation();
            await mkZone(loc);
            const del = await T('DELETE', `/service-locations/${loc.id}`);
            assert.equal(del.status, 409);
            assert.match(del.body.message, /still used/);
        });
        test('nearby needs coordinates and returns only active places, nearest first', async () => {
            const a = await mkLocation('Indore');
            await T('POST', '/service-locations', { name: 'Delhi', country: 'India', latitude: 28.6, longitude: 77.2 });
            await T('PATCH', `/service-locations/${a.id}`, { status: 'inactive' });
            assert.equal((await app.call('GET', `${BASE}/service-locations/nearby`)).status, 400);
            const r = await app.call('GET', `${BASE}/service-locations/nearby?latitude=28.5&longitude=77.1&maxDistance=500000`);
            assert.equal(r.status, 200);
            assert.deepEqual(r.body.data.results.map((x) => x.name), ['Delhi']);
        });
    });

    describe('zones', () => {
        test('polygon and circle zones, GeoJSON stored with a 2dsphere index, closed ring, partial update keeps the shape', async () => {
            const loc = await mkLocation();
            const z = await mkZone(loc);
            assert.equal(z.coordinates.length, 5); // closed ring sent back
            const stored = await TaxiZone.findById(z.id).lean();
            assert.equal(stored.geometry.type, 'Polygon');
            const hit = await TaxiZone.findOne({ geometry: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [75.8, 22.7] } } } });
            assert.ok(hit, 'a point inside is found with $geoIntersects');
            const circle = await T('POST', '/zones', { name: 'Round', boundary_mode: 'circle', circle_center: { lat: 28.6, lng: 77.2 }, circle_radius_meters: 3000 });
            assert.equal(circle.status, 201);
            assert.equal(circle.body.data.circle_radius_meters, 3000);
            const upd = await T('PATCH', `/zones/${z.id}`, { name: 'Zone A2', peak_zone_radius: '', ride_surge_enabled: true });
            assert.equal(upd.status, 200);
            assert.equal(upd.body.data.coordinates.length, 5);
            assert.equal(upd.body.data.ride_surge_enabled, true);
            assert.equal(upd.body.data.peak_zone_radius, null);
            const tog = await T('PATCH', `/zones/${z.id}/toggle-status`);
            assert.equal(tog.body.data.status, 'inactive');
        });
        test('bad shapes are refused: too few points, bow-tie, flat, bad circle, unknown location', async () => {
            const loc = await mkLocation();
            const post = (b) => T('POST', '/zones', { name: 'Bad', boundary_mode: 'polygon', ...b });
            assert.equal((await post({ coordinates: [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }] })).status, 400);
            assert.equal((await post({ coordinates: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }, { lat: 0, lng: 1 }] })).status, 400); // bow-tie
            assert.equal((await post({ coordinates: [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }, { lat: 3, lng: 3 }] })).status, 400); // flat
            assert.equal((await post({ coordinates: [{ lat: 95, lng: 1 }, { lat: 2, lng: 2 }, { lat: 3, lng: 9 }] })).status, 400);
            assert.equal((await T('POST', '/zones', { name: 'C', boundary_mode: 'circle', circle_center: { lat: 1, lng: 1 }, circle_radius_meters: 5 })).status, 400);
            assert.equal((await post({ coordinates: sq(1, 2, 1, 2), service_location_id: '665f1f77bcf86cd799439011' })).status, 400);
            assert.equal(await TaxiZone.countDocuments(), 0);
            void loc;
        });
        test('the panel can send empty strings for blank numbers', async () => {
            const r = await T('POST', '/zones', { name: 'Blanky', unit: '', peak_zone_ride_count: '', maximum_distance_for_regular_rides: '', service_location_id: '', boundary_mode: 'polygon', coordinates: sq(10, 11, 10, 11), popular_places: [] });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.unit, 'km');
        });
        test('a customer token reads zones as a safe projection (no admin tuning); an anonymous caller is refused', async () => {
            const loc = await mkLocation();
            const z = await mkZone(loc);
            await T('PATCH', `/zones/${z.id}`, { peak_zone_surge_percentage: 50 });
            const hidden = await mkZone(loc, 'Hidden');
            await T('PATCH', `/zones/${hidden.id}/toggle-status`);
            assert.equal((await app.call('GET', `${BASE}/zones`)).status, 401);
            const r = await app.call('GET', `${BASE}/zones`, { token: userToken });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.results.length, 1);
            assert.equal(r.body.data.results[0].name, 'Zone A');
            assert.equal(r.body.data.results[0].peak_zone_surge_percentage, undefined);
            assert.equal(r.body.data.results[0].ride_surge_enabled, undefined);
        });
        test('delete is refused while a fare rule uses the zone; allowed once it is gone', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle();
            const rule = await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare });
            assert.equal(rule.status, 201, rule.text);
            assert.equal((await T('DELETE', `/zones/${z.id}`)).status, 409);
            assert.equal((await T('DELETE', `/types/set-prices/${rule.body.data.id}`)).status, 200);
            assert.equal((await T('DELETE', `/zones/${z.id}`)).status, 200);
        });
    });

    describe('airports', () => {
        test('CRUD with boundary, both coordinates or neither, validation', async () => {
            const loc = await mkLocation();
            const ok = await T('POST', '/airports', { name: 'Devi Ahilya', code: 'idr', service_location_id: loc.id, latitude: 22.72, longitude: 75.8, airport_surge: '20', support_airport_fee: '', boundary_coordinates: sq(22.71, 22.73, 75.79, 75.81) });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.code, 'IDR');
            assert.equal(ok.body.data.boundary_coordinates.length, 5);
            const id = ok.body.data.id;
            assert.equal((await T('POST', '/airports', { name: 'No loc' })).status, 400);
            assert.equal((await T('POST', '/airports', { name: 'Half', service_location_id: loc.id, latitude: 22.7 })).status, 400);
            assert.equal((await T('POST', '/airports', { name: 'Neg', service_location_id: loc.id, airport_surge: -5 })).status, 400);
            const off = await T('PATCH', `/airports/${id}`, { status: 'inactive' });
            assert.equal(off.body.data.active, false);
            const list = await T('GET', '/airports');
            assert.equal(list.body.data.airports.length, 1);
            assert.equal((await T('DELETE', `/airports/${id}`)).status, 200);
            assert.equal((await T('DELETE', `/airports/${id}`)).status, 404);
        });
    });

    describe('vehicle types', () => {
        test('create, duplicate name refused per transport type, update, bad input, catalog shapes', async () => {
            const v = await mkVehicle('Mini', { dispatch_type: 'bidding', bid_step_amount: 10, bid_step_count: 4 });
            assert.equal(v.icon_types, 'car');
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'mini', transport_type: 'taxi' })).status, 409);
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'Mini', transport_type: 'delivery' })).status, 201); // another transport type
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'X' })).status, 400); // transport type is required
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'Odd', transport_type: 'taxi', icon_types: 'rocket' })).status, 400);
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'Odd', transport_type: 'taxi', capacity: -1 })).status, 400);
            assert.equal((await T('POST', '/types/vehicle-types', { name: 'Odd', transport_type: 'taxi', app_modules: ['665f1f77bcf86cd799439011'] })).status, 400);
            const upd = await T('PATCH', `/types/vehicle-types/${v.id}`, { status: 0 });
            assert.equal(upd.status, 200);
            assert.equal(upd.body.data.active, false);
            const catalog = await T('GET', '/types/vehicle-types');
            assert.equal(catalog.body.data.results.length, 2);
            const list = await T('GET', '/types/vehicle-types/list?transport_type=delivery');
            assert.deepEqual(list.body.data.results.map((x) => x.transport_type), ['delivery']);
        });
        test('a vehicle cannot support itself; delete is blocked while a fare rule uses it', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle();
            assert.equal((await T('PATCH', `/types/vehicle-types/${v.id}`, { supported_other_vehicle_types: [v.id] })).status, 400);
            await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare });
            const del = await T('DELETE', `/types/vehicle-types/${v.id}`);
            assert.equal(del.status, 409);
            assert.ok(await TaxiVehicle.findById(v.id));
        });
        test('the public catalog: anonymous and customer see active vehicles only, with bidding numbers resolved and no admin fields', async () => {
            const a = await mkVehicle('Alpha', { dispatch_type: 'both', bid_step_amount: 20, bid_step_count: 3 });
            const b = await mkVehicle('Beta');
            await T('PATCH', `/types/vehicle-types/${b.id}`, { status: 0 });
            for (const token of [undefined, userToken]) {
                const r = await app.call('GET', `${BASE}/types/vehicle-types`, { token });
                assert.equal(r.status, 200);
                assert.deepEqual(r.body.data.results.map((x) => x.name), ['Alpha']);
                assert.equal(r.body.data.results[0].bidMaxIncrease, 60);
                assert.equal(r.body.data.results[0].bidding_enabled, true);
                assert.equal(r.body.data.results[0].createdAt, undefined);
            }
            const viaUsers = await app.call('GET', '/taxi/users/vehicle-types');
            assert.deepEqual(viaUsers.body.data.results.map((x) => x.name), ['Alpha']);
            void a;
        });
        test('the catalog can be narrowed to a zone: only vehicles priced there (and by a live rule)', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const z2 = await mkZone(loc, 'Zone B');
            const a = await mkVehicle('Alpha'); await mkVehicle('Beta');
            await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: a.id, transport_type: 'taxi', ...fare });
            const inZone = await app.call('GET', `/taxi/users/vehicle-types?zoneId=${z.id}`);
            assert.deepEqual(inZone.body.data.results.map((x) => x.name), ['Alpha']);
            const other = await app.call('GET', `/taxi/users/vehicle-types?zoneId=${z2.id}`);
            assert.deepEqual(other.body.data.results, []);
            const byPoint = await app.call('GET', '/taxi/users/vehicle-types?lat=22.7&lng=75.8');
            assert.deepEqual(byPoint.body.data.results.map((x) => x.name), ['Alpha']);
            assert.equal((await app.call('GET', '/taxi/users/vehicle-types?zoneId=nope')).status, 400);
        });
    });

    describe('fare rules (set-price)', () => {
        test('create, flat list with names, update, one rule per zone + vehicle + transport, validation', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle('Prime');
            const body = { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare };
            const created = await T('POST', '/types/set-prices', body);
            assert.equal(created.status, 201, created.text);
            assert.equal(created.body.data.base_price, 50);
            assert.equal(String(created.body.data.service_location_id), loc.id); // taken from the zone
            assert.equal((await T('POST', '/types/set-prices', body)).status, 409);
            const list = await app.call('GET', `${BASE}/types/set-prices?scope=ride`, { token: boss.token });
            assert.equal(list.body.results.length, 1); // the panel reads `results` at the top too
            assert.equal(list.body.data.results[0].zone_name, 'Zone A');
            assert.equal(list.body.data.results[0].vehicle_type_name, 'Prime');
            assert.equal(list.body.data.paginator.data.length, 1);
            const id = created.body.data.id;
            const upd = await T('PATCH', `/types/set-prices/${id}`, { base_price: '75', customer_commission: 12, eta_sequence: 3, active: 0 });
            assert.equal(upd.status, 200);
            assert.equal(upd.body.data.base_price, 75);
            assert.equal(upd.body.data.admin_commision, 12);
            assert.equal(upd.body.data.order_number, 3);
            assert.equal(upd.body.data.status, 'inactive');
            for (const bad of [{ base_price: -1 }, { service_tax: 150 }, { admin_commision: 120 }, { payment_type: ['bitcoin'] }, { user_cancellation_fee_type: 'percentage', user_cancellation_fee: 101 }, { price_per_distance: 'abc' }]) {
                assert.equal((await T('PATCH', `/types/set-prices/${id}`, bad)).status, 400, JSON.stringify(bad));
            }
            assert.equal((await T('POST', '/types/set-prices', { zone_id: z.id, ...fare })).status, 400); // no vehicle
            assert.equal((await T('POST', '/types/set-prices', { vehicle_type: v.id, ...fare })).status, 400); // no zone
            const del = await mkVehicle('Cargo', { transport_type: 'delivery' });
            assert.equal((await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: del.id, transport_type: 'taxi', ...fare })).status, 400); // wrong transport
        });
        test('a fixed commission may exceed 100 but a percentage may not; the audit trail records the change', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle();
            const r = await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare, admin_commision_type: '0', admin_commision: '150' });
            assert.equal(r.status, 201, r.text);
            assert.ok(await AuditLog.countDocuments({ action: 'taxi.set_price.create' }));
            await T('PATCH', `/types/set-prices/${r.body.data.id}`, { base_price: 99 });
            const log = await AuditLog.findOne({ action: 'taxi.set_price.update' }).lean();
            assert.equal(log.after.base_price, 99);
        });
        test('a customer token reads live rules with fare inputs only (no commissions); inactive rules are hidden; writes are refused', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle();
            const rule = (await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare })).body.data;
            const r = await app.call('GET', `${BASE}/types/set-prices?scope=ride`, { token: userToken });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.results.length, 1);
            const p = r.body.data.results[0];
            assert.equal(p.base_price, 50);
            assert.equal(p.admin_commision, undefined);
            assert.equal(p.admin_commission_from_driver, undefined);
            assert.equal((await app.call('GET', '/taxi/users/set-prices')).body.data.results.length, 1);
            await T('PATCH', `/types/set-prices/${rule.id}`, { active: 0 });
            assert.equal((await app.call('GET', `${BASE}/types/set-prices`, { token: userToken })).body.data.results.length, 0);
            assert.equal((await app.call('PATCH', `${BASE}/types/set-prices/${rule.id}`, { token: userToken, body: { base_price: 1 } })).status, 403);
        });
    });

    describe('surge slots', () => {
        test('create, overlap refused, validation, toggle with a full record, delete', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc); const v = await mkVehicle();
            const slot = { name: 'Evening', zone_ids: [z.id], all_vehicles: true, days: [1, 2, 3], start_time: '18:00', end_time: '21:00', percent: 25 };
            const a = await T('POST', '/types/surge-slots', slot);
            assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.all_vehicles, true);
            const clash = await T('POST', '/types/surge-slots', { ...slot, name: 'Clash', vehicle_type_ids: [v.id], all_vehicles: false, start_time: '20:00', end_time: '22:00' });
            assert.equal(clash.status, 409);
            assert.equal((await T('POST', '/types/surge-slots', { ...slot, days: [4], start_time: '20:00', end_time: '22:00' })).status, 201); // other day
            for (const bad of [{ zone_ids: [] }, { days: [] }, { start_time: '25:00' }, { end_time: '18:00' }, { percent: 0 }, { percent: 301 }, { all_vehicles: false, vehicle_type_ids: [] }, { zone_ids: ['665f1f77bcf86cd799439011'] }]) {
                assert.equal((await T('POST', '/types/surge-slots', { ...slot, days: [6], ...bad })).status, 400, JSON.stringify(bad));
            }
            const off = await T('PATCH', `/types/surge-slots/${a.body.data.id}`, { ...a.body.data, active: false });
            assert.equal(off.status, 200, off.text);
            assert.equal(off.body.data.active, false);
            // an overnight slot (Sat 23:00 -> Sun 01:00) clashes with a Sunday early-morning slot
            assert.equal((await T('POST', '/types/surge-slots', { name: 'Night', zone_ids: [z.id], all_vehicles: true, days: [6], start_time: '23:00', end_time: '01:00', percent: 30 })).status, 201);
            assert.equal((await T('POST', '/types/surge-slots', { name: 'Early', zone_ids: [z.id], all_vehicles: true, days: [0], start_time: '00:30', end_time: '02:00', percent: 30 })).status, 409);
            assert.equal((await T('DELETE', `/types/surge-slots/${a.body.data.id}`)).status, 200);
        });
        test('a surge slot blocks deleting its zone', async () => {
            const loc = await mkLocation(); const z = await mkZone(loc);
            await T('POST', '/types/surge-slots', { zone_ids: [z.id], all_vehicles: true, days: [1], start_time: '08:00', end_time: '10:00', percent: 10 });
            assert.equal((await T('DELETE', `/zones/${z.id}`)).status, 409);
        });
    });

    describe('ride insurance', () => {
        test('create, validation, update, delete', async () => {
            const v = await mkVehicle();
            const plan = { name: 'Safe Ride', provider: 'Acme', premium_type: 'flat', premium_value: 5, cover_amount: 100000, all_vehicles: true };
            const a = await T('POST', '/types/ride-insurance', plan);
            assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.all_zones, true);
            for (const bad of [{ name: '' }, { premium_value: 0 }, { premium_type: 'percent', premium_value: 60 }, { premium_type: 'gold' }, { all_vehicles: false, vehicle_type_ids: [] }, { zone_ids: ['665f1f77bcf86cd799439011'] }, { cover_amount: -1 }]) {
                assert.equal((await T('POST', '/types/ride-insurance', { ...plan, ...bad })).status, 400, JSON.stringify(bad));
            }
            const upd = await T('PATCH', `/types/ride-insurance/${a.body.data.id}`, { ...a.body.data, premium_value: 7, vehicle_type_ids: [v.id], all_vehicles: false });
            assert.equal(upd.status, 200, upd.text);
            assert.equal(upd.body.data.premium_value, 7);
            assert.equal(upd.body.data.all_vehicles, false);
            assert.equal((await T('DELETE', `/types/ride-insurance/${a.body.data.id}`)).status, 200);
            assert.equal((await T('GET', '/types/ride-insurance')).body.data.results.length, 0);
        });
    });

    describe('goods types', () => {
        test('create with weight slots (blank rows dropped, bad range refused), duplicate refused, toggle, public sees active only', async () => {
            const g = await T('POST', '/goods-types', { name: 'Documents', goods_type_for: 'taxi,delivery', active: 1, weight_slots: [{ label: '', min_kg: 0, max_kg: 5, price: 20 }, { min_kg: '', max_kg: '', price: '' }] });
            assert.equal(g.status, 201, g.text);
            assert.equal(g.body.data.weight_slots.length, 1);
            assert.equal(g.body.data.weight_slots[0].label, '0 - 5 kg');
            assert.equal((await T('POST', '/goods-types', { name: 'documents' })).status, 409);
            assert.equal((await T('POST', '/goods-types', { name: 'Bad', weight_slots: [{ min_kg: 5, max_kg: 2, price: 1 }] })).status, 400);
            assert.equal((await T('POST', '/goods-types', { name: 'Bad2', weight_slots: [{ min_kg: 0, max_kg: 2, price: -1 }] })).status, 400);
            const hidden = (await T('POST', '/goods-types', { name: 'Hidden', active: 0 })).body.data;
            assert.equal(hidden.status, 'inactive');
            const pub = await app.call('GET', '/taxi/users/goods-types');
            assert.deepEqual(pub.body.data.results.map((x) => x.name), ['Documents']);
            assert.equal(pub.body.data.results[0].translation_dataset, undefined);
            const slotId = g.body.data.weight_slots[0].id;
            const upd = await T('PATCH', `/goods-types/${g.body.data.id}`, { weight_slots: [{ _id: slotId, min_kg: 0, max_kg: 5, price: 30 }] });
            assert.equal(upd.body.data.weight_slots[0].id, slotId); // a cached band id keeps resolving
            assert.equal(upd.body.data.weight_slots[0].price, 30);
            assert.equal((await T('DELETE', `/goods-types/${g.body.data.id}`)).status, 200);
        });
    });

    describe('app modules and transport types', () => {
        test('modules: create, duplicate, update, in-use delete blocked, public list hides inactive', async () => {
            const m = await T('POST', '/common/app-modules', { name: 'Cab', transport_type: 'taxi', service_type: 'normal', order_by: 1 });
            assert.equal(m.status, 201, m.text);
            assert.equal((await T('POST', '/common/app-modules', { name: 'cab', transport_type: 'taxi', service_type: 'normal' })).status, 409);
            assert.equal((await T('POST', '/common/app-modules', { name: 'Odd', transport_type: 'rocket' })).status, 400);
            const off = (await T('POST', '/common/app-modules', { name: 'Parked', transport_type: 'taxi', service_type: 'bid', active: false })).body.data;
            assert.equal(off.active, 0);
            const pub = await app.call('GET', '/taxi/users/app-modules');
            assert.deepEqual(pub.body.data.results.map((x) => x.name), ['Cab']);
            await mkVehicle('Uses', { app_modules: [m.body.data.id] });
            const del = await T('DELETE', `/common/app-modules/${m.body.data.id}`);
            assert.equal(del.status, 409);
            const upd = await T('PATCH', `/common/app-modules/${off.id}`, { active: true });
            assert.equal(upd.body.data.active, 1);
        });
        test('transport types are seeded on first read; ride modules always answer', async () => {
            const r = await T('GET', '/types/transport-types');
            assert.deepEqual(r.body.data.results.map((x) => x.name).sort(), ['both', 'delivery', 'pooling', 'taxi']);
            assert.equal((await T('GET', '/types/transport-types')).body.data.results.length, 4); // idempotent
            const rm = await app.call('GET', '/taxi/common/ride_modules');
            assert.equal(rm.status, 200);
            assert.ok(rm.body.data.results.length >= 1);
        });
    });

    describe('public reads for the apps', () => {
        test('service locations (user and driver paths), popular places, and vehicle types by location', async () => {
            const loc = await mkLocation('Indore'); const z = await mkZone(loc); const v = await mkVehicle('Prime');
            await T('PATCH', `/zones/${z.id}`, { popular_places: [{ name: 'Rajwada', location: { lat: 22.718, lng: 75.855 } }, { name: '', location: { lat: 1, lng: 1 } }, { name: 'Null island', lat: 0, lng: 0 }] });
            await mkLocation('Closed');
            const closed = await TaxiServiceLocation.findOne({ name: 'Closed' }); closed.status = 'inactive'; closed.active = false; await closed.save();
            for (const path of ['/taxi/users/service-locations', '/taxi/drivers/service-locations']) {
                const r = await app.call('GET', path);
                assert.equal(r.status, 200);
                assert.deepEqual(r.body.data.results.map((x) => x.name), ['Indore']);
                assert.equal(r.body.data.results[0].legacy_id, undefined);
            }
            const pp = await app.call('GET', '/taxi/users/popular-places?lat=22.7&lng=75.8');
            assert.deepEqual(pp.body.data.places.map((p) => p.name), ['Rajwada']); // blank and 0,0 landmarks were dropped on save
            assert.deepEqual((await app.call('GET', '/taxi/users/popular-places?lat=1&lng=1')).body.data.places, []);
            assert.deepEqual((await app.call('GET', '/taxi/users/popular-places')).body.data.places, []);
            await T('POST', '/types/set-prices', { zone_id: z.id, vehicle_type: v.id, transport_type: 'taxi', ...fare });
            await mkVehicle('Unpriced');
            const t = await app.call('GET', `/taxi/types/${loc.id}?transport_type=taxi`);
            assert.equal(t.status, 200);
            assert.deepEqual(t.body.data.results.map((x) => x.name), ['Prime']);
            assert.equal((await app.call('GET', '/taxi/types/not-an-id')).status, 400);
            assert.equal((await app.call('GET', `/taxi/types/${closed._id}`)).status, 404);
        });
    });

    test('data written before the rebuild (old collections, old spellings) still reads and edits', async () => {
        const db = TaxiVehicle.db;
        const old = await db.collection('taxivehicles').insertOne({ name: 'Legacy Auto', transport_type: 'taxi', icon_types: 'auto', status: 1, createdAt: new Date(), updatedAt: new Date() });
        const list = await T('GET', '/types/vehicle-types');
        assert.equal(list.body.data.results.find((x) => x.name === 'Legacy Auto').active, true);
        const upd = await T('PATCH', `/types/vehicle-types/${old.insertedId}`, { capacity: 3 });
        assert.equal(upd.status, 200, upd.text);
        const pub = await app.call('GET', '/taxi/users/vehicle-types');
        assert.ok(pub.body.data.results.some((x) => x.name === 'Legacy Auto'));
    });
});
