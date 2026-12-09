import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { FoodDeliveryPartner } from '../../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { QCDeliveryPartner } from '../../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { createDriverServices } from '../../src/core/riders/driverServices.js';
import { AuditLog } from '../../src/core/audit/audit.js';

describe('driver services: an admin adds or removes Food, QC, Rides, Parcel for one driver (real app, real replica set)', () => {
    let app; let boss; let reader; let loc; let veh;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        boss = await app.makeAdmin({ adminLevel: 'platform_superadmin', role: 'Superadmin' });
        reader = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['delivery.read'] });
        loc = (await app.call('POST', '/taxi/admin/service-locations', { token: boss.token, body: { name: 'Indore', country: 'India', currency_code: 'inr', currency_symbol: 'Rs', timezone: 'Asia/Kolkata' } })).body.data;
        veh = (await app.call('POST', '/taxi/admin/types/vehicle-types', { token: boss.token, body: { name: 'Bike', transport_type: 'taxi', icon_types: 'bike', capacity: 1 } })).body.data;
    });
    const food = (m, p, body, as = boss) => app.call(m, `/food/admin/delivery${p}`, { token: as.token, body });
    const taxi = (m, p, body, as = boss) => app.call(m, `/taxi/admin/drivers${p}`, { token: as.token, body });
    const mkRider = (over = {}) => FoodDeliveryPartner.create({ phone: '9611111111', name: 'Raju', status: 'approved', city: 'Indore', vehicleNumber: 'MP09AB1234', vehicleType: 'bike', profilePhoto: 'p.webp', drivingLicenseNumber: 'DL1', deliveryType: 'food', ...over });

    test('adding a service never replaces the vehicle or the city a driver already has', async () => {
        const r = await mkRider({ phone: '9633333333' });
        assert.equal((await food('POST', `/${r._id}/services`, { service: 'rides', vehicleTypeId: veh.id, serviceLocationId: loc.id })).status, 200);
        const truck = (await app.call('POST', '/taxi/admin/types/vehicle-types', { token: boss.token, body: { name: 'Mini Truck', transport_type: 'delivery', icon_types: 'truck', capacity: 1 } })).body.data;
        // the admin form sends a vehicle with Parcel: the Bike driver keeps taking Bike rides
        const parcel = await food('POST', `/${r._id}/services`, { service: 'parcel', vehicleTypeId: truck.id, serviceLocationId: loc.id });
        assert.equal(parcel.status, 200, parcel.text);
        const t = await TaxiDriver.findOne({ phone: '9633333333' });
        assert.equal(String(t.vehicleTypeId), veh.id, 'still the Bike');
        assert.deepEqual([...t.serviceCapabilities].sort(), ['parcel', 'taxi']);
        const out = await food('POST', `/${r._id}/services`, { service: 'outstation', vehicleTypeId: truck.id });
        assert.equal(out.status, 200, out.text);
        assert.equal(String((await TaxiDriver.findOne({ phone: '9633333333' })).vehicleTypeId), veh.id, 'still the Bike after Outstation too');
    });

    test('Outstation is a service of its own on the taxi account: added, listed, offered to nobody else, removed without touching Rides', async () => {
        const r = await mkRider({ phone: '9622222222' });
        const outstation = await food('POST', `/${r._id}/services`, { service: 'outstation', vehicleTypeId: veh.id, serviceLocationId: loc.id });
        assert.equal(outstation.status, 200, outstation.text);
        const t = await TaxiDriver.findOne({ phone: '9622222222' });
        assert.deepEqual([...t.serviceCapabilities], ['outstation'], 'only Outstation: he is not a city-ride driver');
        assert.equal(t.status, 'approved');
        const listed = (await food('GET', `/${r._id}/services`)).body.data.services;
        assert.ok(listed.outstation, 'listed'); assert.equal(listed.rides, null); assert.equal(listed.parcel, null);
        assert.equal((await food('POST', `/${r._id}/services`, { service: 'outstation' })).body.data.changed, false, 'second time changes nothing');
        // Rides can be added on top (the taxi account already has a vehicle and a city), and one removal leaves the other
        assert.equal((await food('POST', `/${r._id}/services`, { service: 'rides' })).status, 200);
        assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9622222222' })).serviceCapabilities].sort(), ['outstation', 'taxi']);
        assert.equal((await food('DELETE', `/${r._id}/services/outstation`)).status, 200);
        assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9622222222' })).serviceCapabilities], ['taxi']);
    });

    test('a Food rider: reads services, adds QC (copied and approved), adds Rides and Parcel on one taxi account, then removes them', async () => {
        const r = await mkRider();
        const s0 = (await food('GET', `/${r._id}/services`)).body.data.services;
        assert.equal(s0.food.status, 'approved'); assert.equal(s0.qc, null); assert.equal(s0.rides, null);

        const qc = await food('POST', `/${r._id}/services`, { service: 'qc' });
        assert.equal(qc.status, 200, qc.text);
        const qcDoc = await QCDeliveryPartner.findOne({ phone: '9611111111' });
        assert.equal(qcDoc.status, 'approved'); assert.equal(qcDoc.name, 'Raju'); assert.equal(qcDoc.vehicleNumber, 'MP09AB1234'); assert.equal(qcDoc.deliveryType, 'both');
        assert.equal((await FoodDeliveryPartner.findById(r._id)).deliveryType, 'both');
        assert.equal((await food('POST', `/${r._id}/services`, { service: 'qc' })).body.data.changed, false, 'second time changes nothing');

        // Rides needs a vehicle type and a city
        const bad = await food('POST', `/${r._id}/services`, { service: 'rides' });
        assert.equal(bad.status, 400, bad.text);
        assert.equal(await TaxiDriver.countDocuments({ phone: '9611111111' }), 0);
        const rides = await food('POST', `/${r._id}/services`, { service: 'rides', vehicleTypeId: veh.id, serviceLocationId: loc.id });
        assert.equal(rides.status, 200, rides.text);
        const parcel = await food('POST', `/${r._id}/services`, { service: 'parcel' });
        assert.equal(parcel.status, 200, 'the taxi account already has a vehicle and a city');
        const t = await TaxiDriver.findOne({ phone: '9611111111' });
        assert.equal(t.status, 'approved'); assert.equal(t.approve, true); assert.deepEqual([...t.serviceCapabilities].sort(), ['parcel', 'taxi']);
        assert.equal(String(t.vehicleTypeId), veh.id);
        const all = (await food('GET', `/${r._id}/services`)).body.data.services;
        assert.ok(all.food && all.qc && all.rides && all.parcel);

        assert.equal((await food('DELETE', `/${r._id}/services/parcel`)).status, 200);
        assert.deepEqual([...(await TaxiDriver.findOne({ phone: '9611111111' })).serviceCapabilities], ['taxi']);
        assert.equal((await food('DELETE', `/${r._id}/services/rides`)).status, 200);
        assert.equal(await TaxiDriver.findOne({ phone: '9611111111', deletedAt: null }), null, 'no service left on the taxi side: the account is closed');
        assert.equal((await food('DELETE', `/${r._id}/services/qc`)).status, 200);
        assert.equal((await FoodDeliveryPartner.findById(r._id)).deliveryType, 'food');
        const last = await food('DELETE', `/${r._id}/services/food`);
        assert.equal(last.status, 409, 'the last service cannot be removed');
        assert.ok(await AuditLog.countDocuments({ action: /delivery\.service_/ }) >= 5);
    });

    test('a taxi-only driver (Rides and Parcel): the admin adds Food and QC from the taxi panel, copied from the taxi profile', async () => {
        const d = await TaxiDriver.create({ name: 'Meena', phone: '9622222222', status: 'approved', approve: true, serviceCapabilities: ['taxi', 'parcel'], city: 'Indore', vehicleNumber: 'MP09CD5678', vehicleColor: 'Red', vehicleMake: 'Honda', profile_picture: 'm.webp', vehicleTypeId: veh.id, service_location_id: loc.id });
        const f = await taxi('POST', `/${d._id}/services`, { service: 'food' });
        assert.equal(f.status, 200, f.text);
        const rider = await FoodDeliveryPartner.findOne({ phone: '9622222222' });
        assert.equal(rider.status, 'approved'); assert.equal(rider.name, 'Meena'); assert.equal(rider.vehicleNumber, 'MP09CD5678'); assert.equal(rider.vehicleBrand, 'Honda');
        assert.equal((await taxi('POST', `/${d._id}/services`, { service: 'qc' })).status, 200);
        const s = (await taxi('GET', `/${d._id}/services`)).body.data.services;
        assert.ok(s.food && s.qc && s.rides && s.parcel);
        assert.equal((await taxi('POST', `/${d._id}/services`, { service: 'nope' })).status, 400);
    });

    test('sign-up with Rides and Parcel ticked opens a PENDING taxi application; the admin approves it after choosing a vehicle and a city', async () => {
        const r = await mkRider({ phone: '9644444444', status: 'pending' });
        const svc = createDriverServices();
        assert.equal(await svc.requestTaxi(r, ['rides', 'parcel', 'bogus']), true);
        assert.equal(await svc.requestTaxi(r, ['rides']), false, 'a second request for the same phone does nothing');
        assert.equal(await svc.requestTaxi(r, []), false, 'nothing ticked: no taxi application');
        const t = await TaxiDriver.findOne({ phone: '9644444444' });
        assert.equal(t.status, 'pending'); assert.equal(t.approve, false); assert.deepEqual([...t.serviceCapabilities].sort(), ['parcel', 'taxi']);
        const s0 = (await food('GET', `/${r._id}/services`)).body.data.services;
        assert.equal(s0.rides.status, 'pending'); assert.equal(s0.parcel.status, 'pending');
        const need = await food('POST', `/${r._id}/services`, { service: 'rides' });
        assert.equal(need.status, 400); assert.equal(need.body.code, 'TAXI_SETUP_REQUIRED');
        const ok = await food('POST', `/${r._id}/services`, { service: 'rides', vehicleTypeId: veh.id, serviceLocationId: loc.id });
        assert.equal(ok.status, 200, ok.text);
        const after = await TaxiDriver.findOne({ phone: '9644444444' });
        assert.equal(after.status, 'approved'); assert.equal(after.approve, true);
    });

    test('permissions: no token 401, a read-only admin may read but not add or remove, an unknown driver is 404', async () => {
        const r = await mkRider({ phone: '9633333333' });
        assert.equal((await app.call('GET', `/food/admin/delivery/${r._id}/services`)).status, 401);
        assert.equal((await food('GET', `/${r._id}/services`, undefined, reader)).status, 200);
        assert.equal((await food('POST', `/${r._id}/services`, { service: 'qc' }, reader)).status, 403);
        assert.equal((await food('DELETE', `/${r._id}/services/food`, undefined, reader)).status, 403);
        assert.equal(await QCDeliveryPartner.countDocuments({}), 0);
        assert.equal((await food('GET', '/64b000000000000000000000/services')).status, 404);
    });
});
