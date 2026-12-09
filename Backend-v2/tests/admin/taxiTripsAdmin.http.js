import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP, at } from '../helpers/taxiRideFixtures.js';

const DAY = 86_400_000;
const JAN = Date.UTC(2026, 0, 5, 10, 0, 0);

describe('taxi admin trips: lists, detail, cancel / reassign, live maps (real app, real replica set)', () => {
    let app; let engine; let world; let root; let readOnly;
    const clock = makeClock(); const settings = makeSettings();
    const seen = [];
    let n = 0;

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        for (const name of ['ride.status', 'ride.cancelled', 'ride.reopened', 'ride.offered']) engine.events.on(name, (p) => seen.push({ name, ...p }));
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(settings.cfg, { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300 });
        seen.length = 0;
        world = await makeWorld();
        root = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
        readOnly = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_rides.read'] });
    });

    const adm = (method, path, token, body) => app.call(method, `/taxi/admin${path}`, { token, body });
    const as = (a) => (method, path, body) => adm(method, path, a.token, body);

    /** A ride written straight to the database, in whatever state a test needs (createdAt can be set). */
    const mk = async ({ user, driver = null, status = 'completed', createdAt = new Date(JAN), pay = 'cash', vehicle = world.sedan, zone = world.zone, pickup = PICKUP, extra = {} } = {}) => {
        n += 1;
        const liveStatus = { searching: 'searching', accepted: 'accepted', ongoing: 'started', completed: 'completed', cancelled: 'cancelled' }[status];
        const r = await TaxiRide.create({
            request_id: `TX-T${String(n).padStart(4, '0')}`, userId: user._id, driverId: driver ? driver._id : null, vehicleTypeId: vehicle._id, zoneId: zone._id, paymentMethod: pay,
            pickupLocation: { type: 'Point', coordinates: pickup }, dropLocation: { type: 'Point', coordinates: DROP }, fare: 150, baseFare: 150, status, liveStatus, otp: '4821',
            statusHistory: [{ from: '', to: 'searching', actorRole: 'user', at: createdAt }, { from: 'searching', to: liveStatus, actorRole: 'system', at: createdAt, reason: 'test' }],
            fareSnapshot: { agreed_fare: 150, fare: { total: 150 }, inputs: { distanceMeters: 5600, durationMinutes: 14 }, rule: { admin_commision: 2 } }, ...extra,
        });
        await TaxiRide.collection.updateOne({ _id: r._id }, { $set: { createdAt } }); // createdAt is immutable in mongoose: write it natively
        return r;
    };
    const seed = async () => {
        const [pa, pb] = [await makePassenger({ name: 'Asha Verma', phone: '9811111111' }), await makePassenger({ name: 'Bhavesh Jain', phone: '9822222222' })];
        const [dx, dy] = [await makeDriver({ world, clock, over: { name: 'Xavier Driver', phone: '9733333333' } }), await makeDriver({ world, clock, north: 700, over: { name: 'Yash Driver', phone: '9744444444' } })];
        const r = {
            done: await mk({ user: pa.user, driver: dx.driver, status: 'completed', createdAt: new Date(JAN) }),
            old: await mk({ user: pb.user, driver: dy.driver, status: 'completed', createdAt: new Date(JAN - 200 * DAY), pay: 'online' }),
            cancelled: await mk({ user: pa.user, status: 'cancelled', createdAt: new Date(JAN + DAY) }),
            ongoing: await mk({ user: pb.user, driver: dy.driver, status: 'ongoing', createdAt: new Date(JAN + 2 * DAY), vehicle: world.bike }),
            accepted: await mk({ user: pa.user, driver: dx.driver, status: 'accepted', createdAt: new Date(JAN + 3 * DAY) }),
            searching: await mk({ user: pb.user, status: 'searching', createdAt: new Date(JAN + 4 * DAY) }),
        };
        return { pa, pb, dx, dy, r };
    };

    // =============================================================================================== permissions
    describe('who may see and change trips', () => {
        test('no token 401; a food admin, a pricing-only admin, a passenger and a driver are 403; a rides reader and a taxi admin may read', async () => {
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' }); const pricing = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_pricing.write'] });
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            for (const path of ['/ride-requests', '/trips', '/ongoing-rides', '/deliveries', '/geo/gods-eye', '/geo/heat-map']) {
                assert.equal((await adm('GET', path)).status, 401, path);
                for (const [who, token, status] of [['food', food.token, 403], ['pricing', pricing.token, 403], ['passenger', p.token, 403], ['driver', d.token, 403], ['reader', readOnly.token, 200], ['taxi admin', root.token, 200]]) {
                    assert.equal((await adm('GET', path, token)).status, status, `${path} as ${who}`);
                }
            }
        });
        test('a rides reader cannot cancel or reassign', async () => {
            const { r } = await seed();
            const id = String(r.accepted._id);
            for (const [method, path] of [['DELETE', `/ongoing-rides/${id}`], ['POST', `/ride-requests/${id}/cancel`], ['POST', `/trips/${id}/reassign`]]) {
                assert.equal((await adm(method, path, readOnly.token, { reason: 'because', confirm: true })).status, 403, `${method} ${path}`);
            }
            assert.equal((await TaxiRide.findById(id).lean()).liveStatus, 'accepted');
        });
        test('the Deliveries list is a real list: empty when there are no parcels, and no longer flagged as not built', async () => {
            const out = await adm('GET', '/deliveries', root.token);
            assert.equal(out.body.data.total, 0); assert.equal(out.body.notImplemented, undefined); assert.equal(out.body.data.notImplemented, undefined);
        });
    });

    // =============================================================================================== lists
    describe('lists', () => {
        test('every ride, with the counts per status and the flat keys the panel pages read', async () => {
            const { r } = await seed();
            const out = (await adm('GET', '/ride-requests?limit=50', root.token)).body.data;
            assert.equal(out.total, 6);
            assert.deepEqual(out.stats, { searching: 1, accepted: 1, ongoing: 1, completed: 2, cancelled: 1, all: 6 });
            const row = out.results.find((x) => x.id === String(r.done._id));
            assert.equal(row.requestId, r.done.request_id); assert.equal(row.userName, 'Asha Verma'); assert.equal(row.driverName, 'Xavier Driver');
            assert.equal(row.tripStatus, 'COMPLETED'); assert.equal(row.paymentOption, 'CASH'); assert.equal(row.transportType, 'taxi'); assert.ok(row.date);
            assert.equal(out.results[0].requestId, r.searching.request_id, 'newest first');
            assert.equal(out.paginator.total, 6);
        });
        test('tabs and the status filter', async () => {
            await seed();
            const total = async (q) => (await adm('GET', `/ride-requests?${q}`, root.token)).body.data.total;
            assert.equal(await total('tab=completed'), 2); assert.equal(await total('tab=cancelled'), 1); assert.equal(await total('tab=on%20trip'), 1);
            assert.equal(await total('tab=upcoming'), 0, 'scheduled rides are not built');
            assert.equal(await total('status=accepted'), 1); assert.equal(await total('status=searching'), 1);
            assert.equal((await adm('GET', '/ride-requests?status=nonsense', root.token)).status, 400);
        });
        test('the ongoing list holds only accepted and under-way rides, with its own counts', async () => {
            const { r } = await seed();
            const out = (await adm('GET', '/ongoing-rides', root.token)).body.data;
            assert.deepEqual(out.results.map((x) => x.id).sort(), [String(r.accepted._id), String(r.ongoing._id)].sort());
            assert.equal(out.stats.all, 2);
            assert.equal((await adm('GET', '/ongoing-rides?tab=accepted', root.token)).body.data.total, 1);
            assert.equal((await adm('GET', '/ongoing-rides?tab=upcoming', root.token)).body.data.total, 0);
        });
        test('filters: request id, passenger phone and name, driver name, payment, vehicle, zone, dates, passenger and driver id', async () => {
            const { pa, dy, r } = await seed();
            const ids = async (q) => (await adm('GET', `/trips?limit=50&${q}`, root.token)).body.data.results.map((x) => x.id);
            assert.deepEqual(await ids(`search=${r.done.request_id}`), [String(r.done._id)]);
            assert.equal((await ids('search=TX-T')).length, 6);
            assert.equal((await ids('search=98111')).length, 3, 'passenger phone fragment');
            assert.equal((await ids('search=Bhavesh')).length, 3, 'passenger name');
            assert.equal((await ids('search=Yash')).length, 2, 'driver name');
            assert.equal((await ids('search=zzzz')).length, 0);
            assert.equal((await ids('payment_method=online')).length, 1);
            assert.deepEqual(await ids(`vehicle_type_id=${world.bike._id}`), [String(r.ongoing._id)]);
            assert.equal((await ids(`zone_id=${world.zone._id}`)).length, 6);
            assert.equal((await ids(`from=${new Date(JAN - DAY).toISOString()}&to=${new Date(JAN + DAY).toISOString()}`)).length, 2);
            assert.equal((await ids(`user_id=${pa.id}`)).length, 3);
            assert.equal((await ids(`driver_id=${dy.id}`)).length, 2);
        });
        test('bad input is a 400, and paging is bounded', async () => {
            await seed();
            for (const q of ['driver_id=nope', 'user_id=12', 'vehicle_type_id=x', 'zone_id=y', 'from=notadate', 'to=2026-99-99']) assert.equal((await adm('GET', `/ride-requests?${q}`, root.token)).status, 400, q);
            const big = (await adm('GET', '/ride-requests?limit=100000&page=1', root.token)).body.data;
            assert.equal(big.paginator.per_page, 100);
            const second = (await adm('GET', '/ride-requests?limit=4&page=2', root.token)).body.data;
            assert.equal(second.results.length, 2); assert.equal(second.paginator.last_page, 2);
            assert.equal((await adm('GET', '/ride-requests?limit=0&page=-5', root.token)).body.data.paginator.per_page, 10);
        });
    });

    // =============================================================================================== detail + masking
    describe('detail and what an admin may see', () => {
        test('one ride with its timeline, fare lines, driver, offers; no PIN anywhere', async () => {
            const { r, dx } = await seed();
            await TaxiRideOffer.create({ rideId: r.done._id, driverId: dx.driver._id, round: 1, status: 'accepted', offeredAt: new Date(JAN), expiresAt: new Date(JAN + 10000) });
            const out = (await adm('GET', `/ride-requests/${r.done._id}`, root.token)).body.data;
            assert.equal(out.statusHistory.length, 2); assert.equal(out.statusHistory[1].to, 'completed');
            assert.equal(out.pricingSnapshot.agreed_fare, 150); assert.equal(out.pricingSnapshot.inputs.distanceMeters, 5600);
            assert.equal(out.driver.name, 'Xavier Driver'); assert.equal(out.offers.length, 1);
            assert.ok(!/"otp"\s*:/.test(JSON.stringify(out)) && !JSON.stringify(out).includes('4821'));
            assert.equal(JSON.stringify(out).includes('admin_commision'), false, 'no commission internals in the detail');
            assert.equal((await adm('GET', '/ride-requests/665f1f77bcf86cd799439011', root.token)).status, 404);
            assert.equal((await adm('GET', '/ride-requests/not-an-id', root.token)).status, 404);
        });
        test('phones are masked unless the admin may read people', async () => {
            const { r } = await seed();
            const id = String(r.done._id);
            const masked = (await adm('GET', `/trips/${id}`, readOnly.token)).body.data;
            assert.equal(masked.user.phone, '******1111'); assert.equal(masked.driver.phone, '******3333');
            const list = (await adm('GET', '/trips', readOnly.token)).body.data.results.find((x) => x.id === id);
            assert.equal(list.user.phone, '******1111');
            const users = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_rides.read', 'taxi_users.read'] });
            const mixed = (await adm('GET', `/trips/${id}`, users.token)).body.data;
            assert.equal(mixed.user.phone, '9811111111'); assert.equal(mixed.driver.phone, '******3333');
            const full = (await adm('GET', `/trips/${id}`, root.token)).body.data;
            assert.equal(full.user.phone, '9811111111'); assert.equal(full.driver.phone, '9733333333');
        });
    });

    // =============================================================================================== cancel + reassign
    describe('cancelling and reassigning', () => {
        const matchedRide = async ({ north = 300 } = {}) => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north });
            const b = await app.call('POST', '/taxi/rides', { token: p.token, body: { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' } });
            assert.equal(b.status, 201, b.text);
            const id = b.body.data.ride.id;
            const a = await app.call('POST', `/taxi/rides/${id}/accept`, { token: d.token });
            assert.equal(a.status, 200, a.text);
            return { p, d, id };
        };
        test('a reason and an explicit confirm are required, in the body or the query string', async () => {
            const { id } = await matchedRide();
            assert.equal((await adm('DELETE', `/ongoing-rides/${id}`, root.token)).status, 400, 'no reason');
            assert.equal((await adm('DELETE', `/ongoing-rides/${id}`, root.token, { reason: 'ab', confirm: true })).status, 400, 'reason too short');
            assert.equal((await adm('DELETE', `/ongoing-rides/${id}`, root.token, { reason: 'driver unreachable' })).status, 400, 'no confirm');
            assert.equal((await adm('DELETE', `/ongoing-rides/${id}`, root.token, { reason: 'driver unreachable', confirm: false })).status, 400);
            assert.equal((await TaxiRide.findById(id).lean()).liveStatus, 'accepted', 'nothing happened');
            const ok = await adm('DELETE', `/ongoing-rides/${id}?reason=driver%20unreachable&confirm=true`, root.token);
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.status, 'cancelled');
        });
        test('cancel ends the ride, frees the driver, is audited, and the engine publishes the events', async () => {
            const { d, id } = await matchedRide();
            seen.length = 0;
            const out = await adm('POST', `/ride-requests/${id}/cancel`, root.token, { reason: 'Passenger called support', confirm: true });
            assert.equal(out.status, 200, out.text);
            const after = await TaxiRide.findById(id).lean();
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancelled_by, 'admin'); assert.equal(after.cancellation_reason, 'Passenger called support');
            assert.equal(after.statusHistory.at(-1).actorRole, 'admin');
            assert.equal((await TaxiDriver.findById(d.id).lean()).isOnRide, false);
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.ride.cancel' }), 1);
            assert.ok(seen.some((e) => e.name === 'ride.cancelled' && e.by === 'admin' && e.rideId === id));
            assert.ok(seen.some((e) => e.name === 'ride.status' && e.to === 'cancelled'));
            const again = await adm('POST', `/ride-requests/${id}/cancel`, root.token, { reason: 'again please', confirm: true });
            assert.equal(again.status, 409, 'a finished ride cannot be cancelled again');
        });
        test('a finished ride is kept: there is nothing to delete', async () => {
            const { r } = await seed();
            const out = await adm('DELETE', `/ride-requests/${r.done._id}`, root.token, { reason: 'tidy up', confirm: true });
            assert.equal(out.status, 409); assert.match(out.body.message, /live ride/i);
            assert.ok(await TaxiRide.exists({ _id: r.done._id }));
        });
        test('an admin may end a trip that has started', async () => {
            const { id } = await matchedRide();
            await TaxiRide.updateOne({ _id: id }, { $set: { liveStatus: 'started', status: 'ongoing' } });
            const out = await adm('POST', `/ongoing-rides/${id}/cancel`, root.token, { reason: 'safety escalation', confirm: true });
            assert.equal(out.status, 200, out.text);
        });
        test('reassign frees the driver, offers the ride to others (not back to the same driver) and is audited; only an assigned ride can be reassigned', async () => {
            const { d, id, p } = await matchedRide({ north: 200 });
            const other = await makeDriver({ world, clock, north: 600 });
            seen.length = 0;
            const out = await adm('POST', `/trips/${id}/reassign`, root.token, { reason: 'driver not moving', confirm: true });
            assert.equal(out.status, 200, out.text);
            const after = await TaxiRide.findById(id).lean();
            assert.equal(after.liveStatus, 'searching'); assert.equal(after.driverId, null);
            assert.equal((await TaxiDriver.findById(d.id).lean()).isOnRide, false);
            const offers = await TaxiRideOffer.find({ rideId: id }).lean();
            assert.ok(offers.some((o) => String(o.driverId) === other.id && o.status === 'offered'), 'the next driver got the offer');
            assert.ok(!offers.some((o) => String(o.driverId) === d.id && o.status === 'offered'), 'not back to the same driver');
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.ride.reassign' }), 1);
            assert.ok(seen.some((e) => e.name === 'ride.reopened' && e.rideId === id));
            const again = await adm('POST', `/trips/${id}/reassign`, root.token, { reason: 'driver not moving', confirm: true });
            assert.equal(again.status, 409, 'a searching ride has no driver to take away');
            void p;
        });
    });

    // =============================================================================================== live maps
    describe('God eye and heat map', () => {
        const box = '75.80,22.65,75.90,22.75';
        test('online approved drivers in the box, with their ride; offline, pending and outside drivers are left out; bounded', async () => {
            const a = await makeDriver({ world, clock, north: 100 }); const b = await makeDriver({ world, clock, north: 400, over: { isOnRide: true } });
            await makeDriver({ world, clock, north: 50, over: { isOnline: false } });
            await makeDriver({ world, clock, north: 60, over: { status: 'pending', approve: false } });
            await makeDriver({ world, clock, north: 100, over: { location: { type: 'Point', coordinates: [77.5, 28.6] } } });
            const p = await makePassenger();
            const live = await mk({ user: p.user, driver: b.driver, status: 'ongoing' });
            const out = (await adm('GET', `/geo/gods-eye?bbox=${box}`, root.token)).body.data;
            assert.deepEqual(out.drivers.map((d) => d.id).sort(), [a.id, b.id].sort());
            assert.equal(out.drivers.find((d) => d.id === b.id).status, 'on_ride');
            assert.deepEqual(Object.keys(out.drivers[0].location).sort(), ['lat', 'lng']);
            assert.equal(out.rides.length, 1); assert.equal(out.rides[0].id, String(live._id));
            assert.equal(out.counts.onlineDrivers, 2); assert.equal(out.truncated, false);
            const one = (await adm('GET', `/geo/gods-eye?bbox=${box}&limit=1`, root.token)).body.data;
            assert.equal(one.drivers.length, 1); assert.equal(one.truncated, true);
            const zoned = (await adm('GET', `/geo/gods-eye?zone_id=${world.zone._id}`, root.token)).body.data;
            assert.equal(zoned.drivers.length, 3, 'the zone filter counts the driver whose last position is outside the box but who belongs to the zone');
            for (const bad of ['bbox=1,2,3', 'bbox=a,b,c,d', 'bbox=80,1,70,2', 'zone_id=nope']) assert.equal((await adm('GET', `/geo/gods-eye?${bad}`, root.token)).status, 400, bad);
        });
        test('driver phones are masked for a rides reader', async () => {
            await makeDriver({ world, clock, north: 100, over: { phone: '9755555555' } });
            assert.equal((await adm('GET', '/geo/gods-eye', readOnly.token)).body.data.drivers[0].phone, '******5555');
            assert.equal((await adm('GET', '/geo/gods-eye', root.token)).body.data.drivers[0].phone, '9755555555');
        });
        test('the heat map counts pickups per grid cell over the range, and refuses unbounded input', async () => {
            const p = await makePassenger();
            const hot = at(0); const cold = [75.75, 22.65];
            for (let i = 0; i < 5; i += 1) await mk({ user: p.user, pickup: hot });
            for (let i = 0; i < 2; i += 1) await mk({ user: p.user, pickup: cold });
            await mk({ user: p.user, pickup: hot, createdAt: new Date(JAN - 60 * DAY) });
            const q = `from=${new Date(JAN - DAY).toISOString()}&to=${new Date(JAN + DAY).toISOString()}&grid=0.01`;
            const out = (await adm('GET', `/geo/heat-map?${q}`, root.token)).body.data;
            assert.deepEqual(out.points.map((x) => x.weight), [5, 2]);
            assert.equal(out.max, 5); assert.equal(out.totalRides, 7);
            assert.ok(Math.abs(out.points[0].lat - 22.72) < 0.01 && Math.abs(out.points[0].lng - 75.86) < 0.01);
            const wide = (await adm('GET', `/geo/heat-map?from=${new Date(JAN - 90 * DAY).toISOString()}&to=${new Date(JAN + DAY).toISOString()}&grid=0.01`, root.token)).body.data;
            assert.equal(wide.totalRides, 8);
            const boxed = (await adm('GET', `/geo/heat-map?${q}&bbox=75.80,22.65,75.90,22.75`, root.token)).body.data;
            assert.equal(boxed.totalRides, 5);
            const other = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
            assert.equal((await adm('GET', `/geo/heat-map?${q}&zone_id=665f1f77bcf86cd799439011`, other.token)).body.data.totalRides, 0);
            for (const bad of ['grid=0', 'grid=5', 'grid=abc', `from=${new Date(JAN - 200 * DAY).toISOString()}&to=${new Date(JAN).toISOString()}`, `from=${new Date(JAN).toISOString()}&to=${new Date(JAN - DAY).toISOString()}`, 'from=junk']) {
                assert.equal((await adm('GET', `/geo/heat-map?${bad}`, root.token)).status, 400, bad);
            }
        });
    });
});
