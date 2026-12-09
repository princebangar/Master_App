import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSetPrice } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { passengerRides } from '../../src/verticals/taxi/domains/people/passengers/passengerRides.hooks.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, makeRule, TaxiSurgeSlot, TaxiRideInsurancePlan, PICKUP, DROP, OUTSIDE, at } from '../helpers/taxiRideFixtures.js';

const MIN = 60_000;

describe('taxi rides: fare quote, booking, dispatch, accept race, lifecycle (real app, real replica set, fake clock)', () => {
    let app; let engine; let world; let admin;
    const clock = makeClock(); const settings = makeSettings();
    // Road times for the dispatcher: by default none are known (the order is by distance); a test sets `answers(origin, index)` to give them.
    const etaStub = { calls: [], answers: null, etaSeconds: async (origins) => { etaStub.calls.push(origins.length); if (!etaStub.answers) return origins.map(() => null); return origins.map((o, i) => etaStub.answers(o, i)); } };
    const seen = [];

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000, eta: etaStub });
        for (const name of ['ride.requested', 'ride.offered', 'ride.offer_closed', 'ride.accepted', 'ride.status', 'ride.cancelled', 'ride.reopened', 'ride.completed', 'ride.no_driver', 'ride.location', 'ride.alternatives', 'ride.vehicle_switched']) engine.events.on(name, (p) => seen.push({ name, ...p }));
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(settings.cfg, { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300, crossZone: true, batchSize: 3, maxRadiusKm: 15, expandSeconds: 45, maxGpsAccuracyM: 100, etaSort: true, etaCandidates: 6, suggestAlternative: true, alternativeAfterSeconds: 20 }); etaStub.calls = []; etaStub.answers = null;
        seen.length = 0;
        world = await makeWorld();
        admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body, headers) => app.call(method, `/taxi/rides${path}`, { token, body, headers });
    const bookBody = (over = {}) => ({ pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', ...over });
    const book = (p, over = {}, headers) => rides('POST', '', p.token, bookBody(over), headers);
    const booked = async (p, over = {}, headers) => { const r = await book(p, over, headers); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const ride = (id) => TaxiRide.findById(id).lean();
    const driverDoc = (d) => TaxiDriver.findById(d.id).lean();
    /** The driver's app keeps pinging: their location is fresh again at the fake clock's now. */
    const touch = (d) => TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: new Date(clock.now()) } });
    const offersOf = (id) => TaxiRideOffer.find({ rideId: id }).lean();
    const accept = (d, id) => rides('POST', `/${id}/accept`, d.token);
    const status = (d, id, body) => rides('PATCH', `/${id}/status`, d.token, body);
    /** Book, give the nearest driver the offer, and accept it. */
    const matched = async (p, d, over = {}) => { const r = await booked(p, over); const a = await accept(d, r.id); assert.equal(a.status, 200, a.text); return r; };
    /** Put the driver at the pickup (the arrival check) and tap "arrived at pickup". */
    const arrive = async (d, id) => { await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } }); const r = await status(d, id, { status: 'arriving' }); assert.equal(r.status, 200, r.text); return r; };
    const start = async (d, id) => { const otp = (await ride(id)).otp; const r = await status(d, id, { status: 'started', otp }); assert.equal(r.status, 200, r.text); return r; };

    // =============================================================================================== quote
    describe('quote', () => {
        test('prices each vehicle on the server; a vehicle with no fare rule here is not available', async () => {
            const p = await makePassenger();
            const r = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id), String(world.bike._id), String(world.unpriced._id)], transport_type: 'taxi' });
            assert.equal(r.status, 200, r.text);
            const q = Object.fromEntries(r.body.data.quotes.map((x) => [x.vehicleTypeId, x]));
            assert.equal(q[String(world.sedan._id)].available, true);
            assert.ok(q[String(world.sedan._id)].fare.total > 100);
            assert.ok(q[String(world.bike._id)].fare.total < q[String(world.sedan._id)].fare.total);
            assert.equal(q[String(world.unpriced._id)].available, false);
            assert.equal(q[String(world.unpriced._id)].fare, null);
            assert.ok(r.body.data.trip.distanceMeters > 5500, 'road distance measured by the server');
            assert.equal(JSON.stringify(r.body).includes('admin_commision'), false, 'no rule internals in a public quote');
        });
        test('out of the service zone is refused; a drop outside the pickup zone is refused', async () => {
            const p = await makePassenger();
            const a = await rides('POST', '/quote', p.token, { pickup: OUTSIDE, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] });
            assert.equal(a.status, 400); assert.match(a.body.message, /not available in the selected location/i);
            const b = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: OUTSIDE, vehicleTypeIds: [String(world.sedan._id)] });
            assert.equal(b.status, 400); assert.match(b.body.message, /inside the pickup zone/i);
        });
        test('validate-location says yes inside the zone and no outside', async () => {
            const p = await makePassenger();
            assert.equal((await rides('POST', '/validate-location', p.token, { pickupCoords: PICKUP, dropCoords: DROP, rideType: 'ride' })).status, 200);
            assert.equal((await rides('POST', '/validate-location', p.token, { pickupCoords: OUTSIDE, dropCoords: DROP })).status, 400);
        });
        test('only a signed-in passenger may ask: no token 401, driver token 403', async () => {
            const d = await makeDriver({ world, clock });
            assert.equal((await rides('POST', '/quote', null, { pickup: PICKUP, drop: DROP })).status, 401);
            assert.equal((await rides('POST', '/quote', d.token, { pickup: PICKUP, drop: DROP })).status, 403);
        });
        test('a surge slot raises the quote after rounding, and the booking charges the same figure', async () => {
            const p = await makePassenger();
            const plain = (await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] })).body.data.quotes[0].fare;
            await TaxiSurgeSlot.create({ name: 'Monday peak', zone_ids: [world.zone._id], vehicle_type_ids: [], days: [1], start_time: '15:00', end_time: '16:00', percent: 50, active: true });
            const surged = (await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] })).body.data.quotes[0].fare;
            assert.equal(surged.fareBeforeSurge, plain.fareBeforeSurge);
            assert.equal(surged.surge, Math.round(plain.fareBeforeSurge * 0.5));
            assert.equal(surged.total, plain.total + surged.surge);
            assert.equal((await booked(p)).fare, surged.total);
        });
    });

    // ============================================================================================ booking
    describe('booking', () => {
        test('the fare charged is exactly the fare quoted, and a fare the app sends is ignored', async () => {
            const p = await makePassenger();
            const q = (await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] })).body.data.quotes[0];
            const r = await book(p, { fare: 1, estimatedDistanceMeters: 1, estimatedDurationMinutes: 1, baseFare: 1 });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.ride.fare, q.fare.total);
            assert.equal(r.body.data.ride.estimatedDistanceMeters, q.measuredDistanceMeters);
            assert.equal(r.body.data.ride.status, 'searching');
            assert.equal(r.body.data.ride.liveStatus, 'searching');
            assert.match(r.body.data.ride.request_id, /^TX\d{6}$/);
            assert.equal(r.body.data.realtime.rideId, r.body.data.ride.id);
            assert.equal(r.body.data.ride.otp, '', 'the trip PIN is shown once a driver has accepted');
            assert.equal((await ride(r.body.data.ride.id)).otp.length, 4);
            assert.equal((await ride(r.body.data.ride.id)).fareSnapshot.fare.total, q.fare.total);
        });
        test('validation: the vehicle, the points, the payment method; features not built yet are refused by name', async () => {
            const p = await makePassenger();
            const refused = async (over, pattern, code = 400) => { const r = await book(p, over); assert.equal(r.status, code, `${JSON.stringify(over)} -> ${r.text}`); assert.match(r.body.message, pattern); };
            await refused({ vehicleTypeId: undefined }, /vehicle/i);
            await refused({ vehicleTypeId: 'nope' }, /Invalid id/i);
            await refused({ vehicleTypeId: String(world.unpriced._id) }, /not available for this trip/i);
            await refused({ pickup: [999, 999] }, /pickup/i);
            await refused({ drop: undefined }, /drop|required/i);
            await refused({ pickup: OUTSIDE }, /not available in the selected location/i);
            await refused({ paymentMethod: 'barter' }, /cash or online/i);
            await refused({ scheduledAt: '2030-01-01T00:00:00Z' }, /days ahead/i); // scheduled rides exist now: a time too far away is refused (see taxiScheduledRides.http.js)
            await refused({ bookingMode: 'bidding' }, /Bidding rides not available yet|not available yet/i);
            await refused({ intercity: { to: 'Bhopal' } }, /Intercity/i);
            await refused({ serviceType: 'parcel' }, /sender, the receiver/i); // parcels exist now (tests/admin/taxiParcel.http.js); one with no parcel details is refused by name
            await refused({ transport_type: 'delivery' }, /delivery rides/i);
            await refused({ promo_code: 'SAVE50' }, /Promo code not found/i); // Slice 5C: promo codes exist now; an unknown code is refused by name (the full promo tests are in taxiPromos.http.js)
            await refused({ insurancePlanId: '665f1f77bcf86cd799439011' }, /insurance plan is not available/i);
            assert.equal(await TaxiRide.countDocuments(), 0, 'nothing was created by any refused booking');
        });
        test('a payment method the fare rule does not accept is refused', async () => {
            const p = await makePassenger();
            await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { payment_type: ['cash'] } });
            const r = await book(p, { paymentMethod: 'Online' });
            assert.equal(r.status, 400); assert.match(r.body.message, /Online payment is not accepted/i);
            assert.equal((await book(p, { paymentMethod: 'Cash' })).status, 201);
        });
        test('the same Idempotency-Key returns the same ride and creates one', async () => {
            const p = await makePassenger();
            const a = await book(p, {}, { 'Idempotency-Key': 'key-1' });
            const b = await book(p, {}, { 'Idempotency-Key': 'key-1' });
            assert.equal(a.status, 201); assert.equal(b.status, 200, b.text);
            assert.equal(b.body.data.ride.id, a.body.data.ride.id);
            assert.equal(await TaxiRide.countDocuments(), 1);
        });
        test('five parallel retries of one booking make one ride', async () => {
            const p = await makePassenger();
            const results = await Promise.all(Array.from({ length: 5 }, () => book(p, {}, { 'Idempotency-Key': 'burst' })));
            assert.ok(results.every((r) => [200, 201].includes(r.status)), results.map((r) => r.status).join());
            assert.equal(new Set(results.map((r) => r.body.data.ride.id)).size, 1);
            assert.equal(await TaxiRide.countDocuments(), 1);
        });
        test('a second live ride is a 409 that names the first, even for simultaneous bookings without a key', async () => {
            const p = await makePassenger();
            const first = await booked(p);
            const again = await book(p);
            assert.equal(again.status, 409); assert.match(again.body.message, /already have a ride/i);
            await rides('PATCH', `/${first.id}/cancel`, p.token, { reason: 'x' });
            const q = await makePassenger();
            const results = await Promise.all(Array.from({ length: 4 }, () => book(q)));
            assert.equal(results.filter((r) => r.status === 201).length, 1, results.map((r) => r.status).join());
            assert.ok(results.filter((r) => r.status !== 201).every((r) => r.status === 409));
            assert.equal(await TaxiRide.countDocuments({ userId: q.user._id }), 1);
        });
        test('a deactivated or deleted passenger cannot book', async () => {
            const p = await makePassenger({ isActive: false });
            const r = await book(p);
            assert.ok([401, 403].includes(r.status), r.text);
            const gone = await makePassenger();
            await Customer.updateOne({ _id: gone.user._id }, { $set: { deletedAt: new Date() } });
            assert.equal((await book(gone)).status, 403);
        });
        test('a fare rule edited after booking never changes the ride: not its fare, not its final bill', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            const r = await matched(p, d);
            const agreed = r.fare;
            await TaxiSetPrice.updateOne({ _id: world.rule._id }, { $set: { base_price: 500, price_per_distance: 99, service_tax: 40, admin_commision: 30 } });
            assert.equal((await rides('GET', `/${r.id}`, p.token)).body.data.fare, agreed);
            await arrive(d, r.id); await start(d, r.id);
            const done = await status(d, r.id, { status: 'completed' });
            assert.equal(done.body.data.fare, agreed, 'completion reads the frozen snapshot, never the live rule');
            assert.equal((await ride(r.id)).fareSnapshot.rule.base_price, 50);
        });
        test('insurance chosen at booking is frozen on the ride and charged only when the ride completes', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock });
            const plan = await TaxiRideInsurancePlan.create({ name: 'Safe ride', premium_type: 'flat', premium_value: 9, vehicle_type_ids: [], zone_ids: [], active: true });
            const q = (await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] })).body.data.quotes[0];
            assert.equal(q.insuranceOptions[0].premium, 9);
            const r = await matched(p, d, { insurancePlanId: String(plan._id) });
            assert.equal(r.fare, q.fare.total, 'the premium is not in the agreed fare');
            await arrive(d, r.id); await start(d, r.id);
            const done = await status(d, r.id, { status: 'completed' });
            assert.equal(done.body.data.insurance_fee, 9);
            assert.equal(done.body.data.fare, q.fare.total + 9);
        });
    });

    // ============================================================================================ dispatch
    describe('dispatch', () => {
        test('only eligible drivers are offered the ride: online, approved, free, fresh, in the zone (cross-zone switched off) and radius, right vehicle', async () => {
            settings.cfg.crossZone = false; // the admin's switch: same zone only (the default is on, see the cross-zone test below)
            const p = await makePassenger();
            const ok1 = await makeDriver({ world, clock, north: 800 });
            await makeDriver({ world, clock, north: 100, over: { isOnline: false } });
            await makeDriver({ world, clock, north: 120, over: { isOnRide: true } });
            await makeDriver({ world, clock, north: 140, over: { activeAssignments: [{ vertical: 'food', jobType: 'foodDelivery', jobId: world.zone._id, at: new Date() }] } });
            await makeDriver({ world, clock, north: 160, over: { lastLocationAt: new Date(clock.now() - 3 * MIN) } });
            await makeDriver({ world, clock, north: 180, vehicle: world.bike });
            await makeDriver({ world, clock, north: 200, over: { status: 'pending', approve: false } });
            await makeDriver({ world, clock, north: 220, over: { status: 'suspended', approve: false } });
            await makeDriver({ world, clock, north: 240, over: { workMode: 'delivery' } });
            await makeDriver({ world, clock, north: 260, over: { deletedAt: new Date() } });
            await makeDriver({ world, clock, north: 280, over: { zoneId: null } });
            await makeDriver({ world, clock, north: 9000 }); // 9 km away, outside a 5 km radius
            const r = await booked(p);
            const offers = await offersOf(r.id);
            assert.equal(offers.length, 1, JSON.stringify(offers));
            assert.equal(String(offers[0].driverId), ok1.id);
            assert.equal(offers[0].status, 'offered');
            assert.equal(offers[0].round, 1);
            assert.equal(seen.find((e) => e.name === 'ride.offered').offers.length, 1);
        });
        test('cross-zone (the default): a driver just outside every zone line is offered the ride, as the nearest one; with the switch off he is not', async () => {
            const p = await makePassenger();
            const across = await makeDriver({ world, clock, north: 300, over: { zoneId: null } }); // across the line: no zone of his own
            const inside = await makeDriver({ world, clock, north: 900 });
            settings.cfg.crossZone = true;
            const r1 = await booked(p);
            assert.deepEqual((await offersOf(r1.id)).map((o) => String(o.driverId)), [across.id], 'he is nearest, so he is offered first');
            await app.call('PATCH', `/taxi/rides/${r1.id}/cancel`, { token: p.token, body: { reason: 'x' } });
            settings.cfg.crossZone = false;
            const r2 = await booked(p);
            assert.deepEqual((await offersOf(r2.id)).map((o) => String(o.driverId)), [inside.id], 'same zone only: he is skipped');
        });
        test('the pickup itself must still be inside a zone, however many drivers are around', async () => {
            const p = await makePassenger();
            await makeDriver({ world, clock, north: 100 });
            const out = await app.call('POST', '/taxi/rides', { token: p.token, body: { pickup: [77.5, 28.6], drop: [77.51, 28.61], vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'A', dropAddress: 'B' } });
            assert.ok([400, 404, 422].includes(out.status), `${out.status} ${out.text}`);
        });
        test('a driver position older than 90 seconds is not trusted; 60 seconds old still counts', async () => {
            const p = await makePassenger();
            const stale = await makeDriver({ world, clock, north: 100, over: { lastLocationAt: new Date(clock.now() - 100_000) } });
            const fresh = await makeDriver({ world, clock, north: 800, over: { lastLocationAt: new Date(clock.now() - 60_000) } });
            const r = await booked(p);
            const offered = (await offersOf(r.id)).map((o) => String(o.driverId));
            assert.deepEqual(offered, [fresh.id]);
            assert.ok(!offered.includes(stale.id));
        });
        test('smart batch: the 3 nearest drivers are offered at once; when all of them let it go the next 3 get it; a driver who rejected is never asked again', async () => {
            settings.cfg.dispatchMode = 'batch'; settings.cfg.batchSize = 3;
            const p = await makePassenger();
            const ds = []; for (const n of [100, 300, 500, 700, 900, 1100, 1300]) ds.push(await makeDriver({ world, clock, north: n }));
            const r = await booked(p);
            const first = (await offersOf(r.id)).filter((o) => o.status === 'offered').map((o) => String(o.driverId));
            assert.deepEqual(first.sort(), [ds[0].id, ds[1].id, ds[2].id].sort(), 'the three nearest, together');
            assert.equal(seen.find((e) => e.name === 'ride.offered').offers.length, 3);
            // one says no: the other two are still live, so no new batch yet
            const d0 = await TaxiDriver.findById(ds[0].id).lean();
            const rej = await app.call('POST', `/taxi/rides/${r.id}/reject`, { token: ds[0].token });
            assert.equal(rej.status, 200, rej.text);
            assert.equal((await offersOf(r.id)).filter((o) => o.status === 'offered').length, 2, 'no new batch while two are still deciding');
            // the other two let the window pass: the sweep sends the NEXT three, none of whom was asked before
            clock.advance(13_000);
            for (const d of ds) await TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: clock.date() } });
            await engine.dispatch.sweep();
            const live = (await offersOf(r.id)).filter((o) => o.status === 'offered').map((o) => String(o.driverId)).sort();
            assert.deepEqual(live, [ds[3].id, ds[4].id, ds[5].id].sort());
            assert.ok(!live.includes(ds[0].id), 'the one who rejected is not asked again');
            assert.ok(d0);
        });
        test('smart batch: the first driver to accept gets the ride and the other offers of the batch are closed at once', async () => {
            settings.cfg.dispatchMode = 'batch'; settings.cfg.batchSize = 3;
            const p = await makePassenger();
            const a = await makeDriver({ world, clock, north: 100 }); const b = await makeDriver({ world, clock, north: 300 }); const c = await makeDriver({ world, clock, north: 500 });
            const r = await booked(p);
            const win = await app.call('POST', `/taxi/rides/${r.id}/accept`, { token: b.token });
            assert.equal(win.status, 200, win.text);
            const late = await app.call('POST', `/taxi/rides/${r.id}/accept`, { token: a.token });
            assert.equal(late.status, 409, 'the second driver loses');
            const left = (await offersOf(r.id)).filter((o) => o.status === 'offered');
            assert.equal(left.length, 0, 'no offer stays open');
            assert.equal(String((await TaxiRide.findById(r.id).lean()).driverId), b.id);
            assert.ok(c);
        });
        test('one by one: nearest first; when the offer lapses the sweep offers the next; a driver who rejected is never asked again', async () => {
            const p = await makePassenger();
            const near = await makeDriver({ world, clock, north: 200 }); const mid = await makeDriver({ world, clock, north: 900 }); const far = await makeDriver({ world, clock, north: 2500 });
            const r = await booked(p);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [near.id]);
            // the nearest driver ignores it: after the 10 s window the sweep expires it and offers the next
            await engine.dispatch.sweep(); assert.equal((await offersOf(r.id)).length, 1, 'nothing changes before the window closes');
            clock.advance(11_000); await engine.dispatch.sweep();
            let offers = await offersOf(r.id);
            assert.equal(offers.find((o) => String(o.driverId) === near.id).status, 'expired');
            assert.deepEqual(offers.filter((o) => o.status === 'offered').map((o) => String(o.driverId)), [mid.id]);
            // the second driver rejects: the next round starts at once, with the third
            const rej = await rides('POST', `/${r.id}/reject`, mid.token);
            assert.equal(rej.status, 200, rej.text);
            offers = await offersOf(r.id);
            assert.deepEqual(offers.filter((o) => o.status === 'offered').map((o) => String(o.driverId)), [far.id]);
            // everyone has been offered: the expired driver comes back (after fresh ones), the rejecter never does
            clock.advance(11_000); await engine.dispatch.sweep();
            clock.advance(6_000); await engine.dispatch.sweep();
            offers = await offersOf(r.id);
            assert.equal(offers.filter((o) => String(o.driverId) === mid.id).length, 1, 'a driver who rejected is not offered the ride again');
            assert.ok(offers.some((o) => String(o.driverId) === near.id && o.round >= 3 && o.status === 'offered'), 'an expired driver is offered again once the others were tried');
        });
        test('broadcast: the nearest five drivers are offered at once', async () => {
            settings.cfg.dispatchMode = 'broadcast';
            const p = await makePassenger();
            const ds = []; for (let i = 0; i < 7; i += 1) ds.push(await makeDriver({ world, clock, north: 100 + i * 200 }));
            const r = await booked(p);
            const offers = await offersOf(r.id);
            assert.equal(offers.length, 5);
            assert.deepEqual(offers.map((o) => String(o.driverId)).sort(), ds.slice(0, 5).map((d) => d.id).sort());
        });
        test('the search radius grows with the TIME since the search began (5 km at first, 15 km after 45 s), not with the number of rounds', async () => {
            const p = await makePassenger();
            const d7 = await makeDriver({ world, clock, north: 7000 }); const d9 = await makeDriver({ world, clock, north: 9500 });
            const r = await booked(p);
            assert.equal((await offersOf(r.id)).length, 0, 'nobody inside 5 km');
            assert.equal((await ride(r.id)).dispatch.radiusKm, 5);
            clock.advance(6_000); await touch(d7); await touch(d9); await engine.dispatch.sweep();
            assert.equal((await ride(r.id)).dispatch.radiusKm, 6.3, 'after 6 s: 5 + 10 x 6/45');
            assert.equal((await offersOf(r.id)).length, 0, '7 km is not inside 6.3 km yet');
            clock.advance(6_000); await touch(d7); await touch(d9); await engine.dispatch.sweep();
            assert.equal((await ride(r.id)).dispatch.radiusKm, 7.7);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [d7.id], 'the 7 km driver, not the 9.5 km one');
            clock.advance(14_000); await touch(d7); await touch(d9); await engine.dispatch.sweep(); // d7 lapsed (window 10 s); 26 s in: 10.8 km reaches d9
            assert.equal((await ride(r.id)).dispatch.radiusKm, 10.8);
            assert.ok((await offersOf(r.id)).some((o) => String(o.driverId) === d9.id));
        });
        describe('another ride type, with the passenger\'s consent', () => {
            const view = async (p, id) => (await rides('GET', `/${id}`, p.token)).body.data;
            /** A passenger books a Sedan; only a Bike driver is around. */
            const setup = async () => {
                const p = await makePassenger();
                const bike = await makeDriver({ world, clock, north: 800, vehicle: world.bike });
                const r = await booked(p, { vehicleTypeId: String(world.sedan._id) });
                assert.equal((await offersOf(r.id)).length, 0, 'no Sedan driver: nobody is asked');
                return { p, bike, r };
            };
            const later = async (bike, ms = 25_000) => { clock.advance(ms); await touch(bike); await engine.dispatch.sweep(); return engine.alternatives.sweep(); };

            test('nothing is offered before the wait is over; then the Bike is offered with its own price, and the passenger is told', async () => {
                const { p, bike, r } = await setup();
                assert.equal(await later(bike, 10_000), 0, 'only 10 s: too early');
                assert.deepEqual((await view(p, r.id)).alternatives, []);
                assert.equal(await later(bike, 12_000), 1, '22 s: now');
                const v = await view(p, r.id);
                assert.equal(v.alternatives.length, 1);
                const alt = v.alternatives[0];
                assert.equal(alt.vehicleTypeId, String(world.bike._id));
                assert.equal(alt.name, 'Bike');
                assert.ok(alt.fare > 0 && alt.etaMinutes >= 1 && alt.drivers === 1, JSON.stringify(alt));
                assert.ok(seen.some((e) => e.name === 'ride.alternatives' && e.rideId === r.id), 'the passenger is told live');
                assert.equal(v.vehicleTypeId, String(world.sedan._id), 'nothing changed yet: still a Sedan ride at the Sedan fare');
                assert.equal(v.fare, r.fare);
                assert.equal(await later(bike, 20_000), 0, 'offered once; not again');
            });

            test('agreeing switches the SAME ride to the Bike: re-priced by the server, a fresh search, and the Bike driver is asked', async () => {
                const { p, bike, r } = await setup();
                await later(bike);
                const alt = (await view(p, r.id)).alternatives[0];
                const out = await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: alt.vehicleTypeId });
                assert.equal(out.status, 200, out.text);
                const after = await ride(r.id);
                assert.equal(String(after.vehicleTypeId), String(world.bike._id));
                assert.deepEqual(after.vehicleTypeIds.map(String), [String(world.bike._id)]);
                assert.equal(after.fare, alt.fare, 'the Bike fare the server worked out');
                assert.notEqual(after.fare, r.fare);
                assert.equal(after.fareSnapshot.agreed_fare, alt.fare);
                assert.equal(after.liveStatus, 'searching');
                assert.equal(after.alternatives.length, 0);
                assert.equal(after.vehicleSwitches.length, 1);
                assert.ok(Math.abs(new Date(after.dispatch.searchStartedAt).getTime() - clock.now()) < 2_000, 'the search starts again');
                const offers = await offersOf(r.id);
                assert.deepEqual(offers.map((o) => String(o.driverId)), [bike.id], 'the Bike driver is asked');
                assert.ok(seen.some((e) => e.name === 'ride.vehicle_switched' && e.rideId === r.id));
                const pending = await rides('GET', '/offers/pending', bike.token);
                assert.equal(pending.status, 200, pending.text);
                const again = await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: alt.vehicleTypeId });
                assert.equal(again.status, 409, 'a second switch is not on offer');
                const got = await accept(bike, r.id);
                assert.equal(got.status, 200, got.text);
            });

            test('saying no keeps the search for the chosen type, and it is never offered again for this search', async () => {
                const { p, bike, r } = await setup();
                await later(bike);
                const d = await rides('POST', `/${r.id}/alternatives/dismiss`, p.token, {});
                assert.equal(d.status, 200, d.text);
                const after = await ride(r.id);
                assert.equal(String(after.vehicleTypeId), String(world.sedan._id), 'still a Sedan ride');
                assert.equal(after.alternatives.length, 0); assert.equal(after.alternativesDismissed, true);
                assert.equal(await later(bike, 30_000), 0);
                assert.equal((await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: String(world.bike._id) })).status, 409, 'nothing on offer after a no');
            });

            test('it is NOT offered while a driver of the chosen type can still be asked, when the switch is off, or for a parcel', async () => {
                const p = await makePassenger();
                const bike = await makeDriver({ world, clock, north: 800, vehicle: world.bike });
                const sedan = await makeDriver({ world, clock, north: 1500 });
                const r = await booked(p, { vehicleTypeId: String(world.sedan._id) });
                assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [sedan.id]);
                await touch(sedan); await touch(bike); clock.advance(25_000); await touch(sedan); await touch(bike);
                assert.equal(await engine.alternatives.sweep(), 0, 'a Sedan driver is still deciding / can be asked');
                await app.call('PATCH', `/taxi/rides/${r.id}/cancel`, { token: p.token, body: { reason: 'x' } });
                // switched off by the admin
                settings.cfg.suggestAlternative = false;
                const q = await makePassenger(); const b2 = await makeDriver({ world, clock, north: 700, vehicle: world.bike });
                await booked(q, { vehicleTypeId: String(world.sedan._id) });
                clock.advance(25_000); await touch(b2); await engine.dispatch.sweep();
                assert.equal(await engine.alternatives.sweep(), 0, 'switched off');
            });

            test('nobody of any other type nearby: nothing to offer; a type with no fare rule for the trip is never offered', async () => {
                const p = await makePassenger();
                const far = await makeDriver({ world, clock, north: 14000, vehicle: world.bike }); // far outside the search radius (10.5 km after 25 s)
                const auto = await makeDriver({ world, clock, north: 500, vehicle: world.unpriced }); // an Auto driver, but Auto has no fare rule
                await booked(p, { vehicleTypeId: String(world.sedan._id) });
                clock.advance(25_000); await touch(far); await touch(auto); await engine.dispatch.sweep();
                assert.equal(await engine.alternatives.sweep(), 0);
            });

            test('only the passenger of the ride can switch or dismiss it, and only while it is searching', async () => {
                const { p, bike, r } = await setup();
                await later(bike);
                const other = await makePassenger();
                assert.equal((await rides('POST', `/${r.id}/alternatives/switch`, other.token, { vehicleTypeId: String(world.bike._id) })).status, 404);
                assert.equal((await rides('POST', `/${r.id}/alternatives/dismiss`, other.token, {})).status, 404);
                assert.equal((await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: 'zzz' })).status, 400);
                assert.equal((await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: String(world.unpriced._id) })).status, 409, 'not one of the options');
                await app.call('PATCH', `/taxi/rides/${r.id}/cancel`, { token: p.token, body: { reason: 'x' } });
                assert.equal((await rides('POST', `/${r.id}/alternatives/switch`, p.token, { vehicleTypeId: String(world.bike._id) })).status, 409, 'a cancelled ride cannot change');
            });
        });
        test('road arrival time: among the nearest drivers, the one who can REACH the pickup soonest goes first, even when another is nearer by distance', async () => {
            const p = await makePassenger();
            const near = await makeDriver({ world, clock, north: 300 }); const quick = await makeDriver({ world, clock, north: 900 }); await makeDriver({ world, clock, north: 1500 });
            etaStub.answers = (o, i) => [900, 100, 400][i]; // the nearest is across a river: 15 minutes by road
            const r = await booked(p);
            const offers = await offersOf(r.id);
            assert.deepEqual(offers.map((o) => String(o.driverId)), [quick.id], 'the 900 m driver who arrives in 100 s');
            assert.equal(offers[0].etaSeconds, 100, 'the road time is kept on the offer');
            assert.ok(near);
        });
        test('road arrival time: no answer from Google leaves the order by distance, and a Google failure never holds up the booking', async () => {
            const p = await makePassenger();
            const near = await makeDriver({ world, clock, north: 300 }); await makeDriver({ world, clock, north: 900 });
            const r1 = await booked(p); // answers = null: nothing known
            assert.deepEqual((await offersOf(r1.id)).map((o) => String(o.driverId)), [near.id]);
            assert.equal((await offersOf(r1.id))[0].etaSeconds, null);
            await app.call('PATCH', `/taxi/rides/${r1.id}/cancel`, { token: p.token, body: { reason: 'x' } });
            etaStub.answers = () => { throw new Error('google is down'); };
            const r2 = await booked(p);
            assert.deepEqual((await offersOf(r2.id)).map((o) => String(o.driverId)), [near.id], 'the nearest is asked, the ride is not held up');
        });
        test('road arrival time: only the nearest few are asked about (the admin\'s number), the rest keep the distance order, and it can be switched off', async () => {
            settings.cfg.etaCandidates = 3;
            const p = await makePassenger();
            const ds = []; for (const n of [200, 400, 600, 800, 1000]) ds.push(await makeDriver({ world, clock, north: n }));
            etaStub.answers = (o, i) => [500, 400, 300, 5, 5][i]; // the 4th and 5th would be fastest, but are not among the 3 asked about
            const r = await booked(p);
            assert.deepEqual(etaStub.calls, [3]);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [ds[2].id], 'the quickest of the three asked about');
            await app.call('PATCH', `/taxi/rides/${r.id}/cancel`, { token: p.token, body: { reason: 'x' } });
            settings.cfg.etaSort = false; etaStub.calls = [];
            const r2 = await booked(p);
            assert.deepEqual(etaStub.calls, [], 'switched off: Google is not asked');
            assert.deepEqual((await offersOf(r2.id)).map((o) => String(o.driverId)), [ds[0].id]);
        });
        test('road arrival time never outranks the other rules: a vague GPS fix still waits behind a good one', async () => {
            const p = await makePassenger();
            const vague = await makeDriver({ world, clock, north: 300, over: { locationAccuracy: 400 } }); const good = await makeDriver({ world, clock, north: 900, over: { locationAccuracy: 10 } });
            etaStub.answers = (o, i) => (i === 0 ? 30 : 500); // the vague one would arrive first
            const r = await booked(p);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [good.id]);
            assert.ok(vague);
        });
        test('GPS accuracy: a vague fix (over the admin\'s limit) is asked only after the drivers with a good fix; one worse than 1000 m is never used; not known counts as good', async () => {
            const p = await makePassenger();
            const vague = await makeDriver({ world, clock, north: 200, over: { locationAccuracy: 350 } }); // the nearest, but only a rough position
            const good = await makeDriver({ world, clock, north: 1500, over: { locationAccuracy: 12 } });
            const unknown = await makeDriver({ world, clock, north: 2500 }); // an older app: no figure
            const unusable = await makeDriver({ world, clock, north: 300, over: { locationAccuracy: 1500 } }); // a cell tower, not GPS
            settings.cfg.dispatchMode = 'batch'; settings.cfg.batchSize = 3;
            const r = await booked(p);
            const first = (await offersOf(r.id)).map((o) => String(o.driverId));
            assert.deepEqual(first.sort(), [good.id, unknown.id, vague.id].sort(), 'all three usable drivers are asked');
            assert.ok(!first.includes(unusable.id), 'a fix worse than 1000 m is never used');
            // with a batch of two, the vague one (although nearest) waits behind the two good ones
            await app.call('PATCH', `/taxi/rides/${r.id}/cancel`, { token: p.token, body: { reason: 'x' } });
            settings.cfg.batchSize = 2;
            const r2 = await booked(p);
            assert.deepEqual((await offersOf(r2.id)).map((o) => String(o.driverId)).sort(), [good.id, unknown.id].sort(), 'the nearest driver is NOT first when his fix is vague');
        });
        test('GPS accuracy limit 0 switches the rule off: the nearest driver is first whatever his fix says', async () => {
            settings.cfg.maxGpsAccuracyM = 0;
            const p = await makePassenger();
            const vague = await makeDriver({ world, clock, north: 200, over: { locationAccuracy: 400 } });
            await makeDriver({ world, clock, north: 1500, over: { locationAccuracy: 12 } });
            const r = await booked(p);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [vague.id]);
        });
        test('the driver app\'s accuracy is kept with the position (and cleared when a ping carries none)', async () => {
            const d = await makeDriver({ world, clock, north: 100 });
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: new Date(clock.now() - 5_000) } });
            const a = await rides('PATCH', '/location', d.token, { lat: 22.7205, lng: 75.8605, accuracy: 23.6 });
            assert.equal(a.status, 200, a.text);
            assert.equal((await driverDoc(d)).locationAccuracy, 24);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: new Date(clock.now() - 5_000) } });
            assert.equal((await rides('PATCH', '/location', d.token, { lat: 22.7206, lng: 75.8606 })).status, 200);
            assert.equal((await driverDoc(d)).locationAccuracy, null, 'no figure from an older app: not known');
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: new Date(clock.now() - 5_000) } });
            assert.equal((await rides('PATCH', '/location', d.token, { lat: 22.7206, lng: 75.8606, accuracy: -3 })).status, 400, 'a negative accuracy is refused');
        });
        test('the nearest driver is asked first, however far the search is allowed to reach', async () => {
            settings.cfg.expandSeconds = 0; // the whole 15 km from the first second
            const p = await makePassenger();
            await makeDriver({ world, clock, north: 12000 }); const near = await makeDriver({ world, clock, north: 2000 }); await makeDriver({ world, clock, north: 6000 });
            const r = await booked(p);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [near.id], 'the 2 km driver, not the 6 or 12 km ones');
            assert.equal((await ride(r.id)).dispatch.radiusKm, 15);
        });
        test('the maximum radius is the admin\'s: nobody beyond it is ever offered the ride, however long the search runs', async () => {
            settings.cfg.maxRadiusKm = 8;
            const p = await makePassenger();
            const far = await makeDriver({ world, clock, north: 9500 }); const ok = await makeDriver({ world, clock, north: 7500 });
            const r = await booked(p);
            for (let i = 0; i < 8; i += 1) { clock.advance(6_000); await touch(far); await touch(ok); await engine.dispatch.sweep(); }
            const asked = (await offersOf(r.id)).map((o) => String(o.driverId));
            assert.ok(asked.includes(ok.id), 'inside the 8 km maximum');
            assert.ok(!asked.includes(far.id), 'beyond it: never');
            assert.ok((await ride(r.id)).dispatch.radiusKm <= 8, 'the radius never passes the maximum');
        });
        test('a driver who cancels reopens the search: its radius starts again from the first radius', async () => {
            const p = await makePassenger();
            const a = await makeDriver({ world, clock, north: 300 });
            const far = await makeDriver({ world, clock, north: 8500 }); // outside 5 km, inside 15
            const r = await matched(p, a);
            clock.advance(40_000); await touch(a); await touch(far); // 40 s later the old search would already reach 13.9 km
            const c = await rides('PATCH', `/${r.id}/cancel`, a.token, { reason: 'flat tyre' });
            assert.equal(c.status, 200, c.text);
            const after = await ride(r.id);
            assert.equal(after.liveStatus, 'searching');
            assert.ok(Math.abs(new Date(after.dispatch.searchStartedAt).getTime() - clock.now()) < 2_000, 'the search clock restarted');
            assert.equal(after.dispatch.radiusKm, 5, 'back to the first radius');
            assert.ok(!(await offersOf(r.id)).some((o) => String(o.driverId) === far.id), 'the 8.5 km driver is not asked at once');
        });
        test('a driver with a stale location, or one outside the zone polygon, is not offered anything', async () => {
            const p = await makePassenger();
            await makeDriver({ world, clock, north: 300, over: { lastLocationAt: new Date(clock.now() - 5 * MIN) } });
            const r = await booked(p);
            assert.equal((await offersOf(r.id)).length, 0);
        });
        test('no driver in time: the ride is cancelled as no_driver_available, offers closed, event sent', async () => {
            const p = await makePassenger();
            const r = await booked(p);
            clock.advance(301_000);
            const s = await engine.dispatch.sweep();
            assert.equal(s.unmatched, 1);
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancelled_by, 'system'); assert.equal(after.cancellation_reason, 'no_driver_available');
            assert.equal(after.activeKey, undefined, 'the passenger can book again');
            assert.ok(seen.some((e) => e.name === 'ride.no_driver' && e.rideId === r.id));
            assert.equal((await book(p)).status, 201);
        });
        test('dispatch lives in the database: a brand-new engine (a restart) carries on where the old one stopped', async () => {
            const p = await makePassenger();
            const a = await makeDriver({ world, clock, north: 200 }); const b = await makeDriver({ world, clock, north: 900 });
            const r = await booked(p);
            assert.deepEqual((await offersOf(r.id)).map((o) => String(o.driverId)), [a.id]);
            const restarted = createRideEngine({ now: clock.now, distance: stubDistance(), settings });
            clock.advance(11_000); await restarted.dispatch.sweep();
            assert.deepEqual((await offersOf(r.id)).filter((o) => o.status === 'offered').map((o) => String(o.driverId)), [b.id]);
        });
        test('the driver cancels before the trip: they are freed, the ride is searching again and they are never offered it again', async () => {
            const p = await makePassenger();
            const a = await makeDriver({ world, clock, north: 200 }); const b = await makeDriver({ world, clock, north: 900 });
            const r = await matched(p, a);
            assert.equal((await driverDoc(a)).isOnRide, true);
            const c = await rides('PATCH', `/${r.id}/cancel`, a.token, { reason: 'flat tyre' });
            assert.equal(c.status, 200, c.text);
            const after = await ride(r.id);
            assert.equal(after.liveStatus, 'searching'); assert.equal(after.driverId, null); assert.equal(after.driverCancelCount, 1);
            const da = await driverDoc(a); assert.equal(da.isOnRide, false); assert.equal(da.activeAssignments.length, 0);
            assert.deepEqual((await offersOf(r.id)).filter((o) => o.status === 'offered').map((o) => String(o.driverId)), [b.id]);
            assert.ok(after.statusHistory.some((h) => h.from === 'accepted' && h.to === 'searching' && h.actorRole === 'driver'));
            assert.ok(seen.some((e) => e.name === 'ride.reopened'));
            // the first driver cannot take it back
            assert.equal((await accept(a, r.id)).status, 409);
        });
    });

    // ============================================================================================ accept race
    describe('accepting', () => {
        test('three drivers accept at the same moment: exactly one wins, the others are told 409, nobody else is left busy', async () => {
            settings.cfg.dispatchMode = 'broadcast';
            const p = await makePassenger();
            const ds = [await makeDriver({ world, clock, north: 200 }), await makeDriver({ world, clock, north: 400 }), await makeDriver({ world, clock, north: 600 })];
            const r = await booked(p);
            const res = await Promise.all(ds.map((d) => accept(d, r.id)));
            const winners = res.filter((x) => x.status === 200);
            assert.equal(winners.length, 1, res.map((x) => `${x.status}:${x.body?.message}`).join(' | '));
            assert.ok(res.filter((x) => x.status !== 200).every((x) => x.status === 409));
            const after = await ride(r.id);
            const winner = ds.find((d) => d.id === String(after.driverId));
            assert.ok(winner);
            assert.equal(after.liveStatus, 'accepted');
            for (const d of ds) {
                const doc = await driverDoc(d);
                assert.equal(doc.isOnRide, d === winner, `driver ${d.id}`);
                assert.equal(doc.activeAssignments.length, d === winner ? 1 : 0);
            }
            const statuses = Object.fromEntries((await offersOf(r.id)).map((o) => [String(o.driverId), o.status]));
            assert.equal(statuses[winner.id], 'accepted');
            assert.ok(Object.entries(statuses).filter(([id]) => id !== winner.id).every(([, s]) => ['closed', 'offered'].includes(s) === false || s === 'closed'));
            assert.equal((await ride(r.id)).statusHistory.filter((h) => h.to === 'accepted').length, 1);
        });
        test('the winner asking again gets the same answer; a late driver is refused; the passenger now sees the driver and vehicle', async () => {
            settings.cfg.dispatchMode = 'broadcast';
            const p = await makePassenger(); const a = await makeDriver({ world, clock, north: 200 }); const b = await makeDriver({ world, clock, north: 400 });
            const r = await booked(p);
            assert.equal((await accept(a, r.id)).status, 200);
            const again = await accept(a, r.id);
            assert.equal(again.status, 200); assert.match(again.body.message, /already accepted/i);
            assert.equal((await accept(b, r.id)).status, 409);
            const view = (await rides('GET', `/${r.id}`, p.token)).body.data;
            assert.equal(view.driver.name, (await driverDoc(a)).name);
            assert.ok(view.driver.vehicle.number);
            assert.equal(view.otp.length, 4, 'the passenger sees the trip PIN');
            assert.equal(view.liveStatus, 'accepted');
        });
        test('ineligible drivers cannot accept: no offer, offer expired, offline, busy, pending, wrong vehicle', async () => {
            const p = await makePassenger();
            const offered = await makeDriver({ world, clock, north: 200 });
            const stranger = await makeDriver({ world, clock, north: 300 }); // never offered (one by one)
            const r = await booked(p);
            assert.equal((await accept(stranger, r.id)).status, 409, 'no offer');
            const pending = await makeDriver({ world, clock, north: 350, over: { status: 'pending', approve: false } });
            assert.equal((await accept(pending, r.id)).status, 403, 'an unapproved driver never reaches a ride route');
            const bikeDriver = await makeDriver({ world, clock, north: 360, vehicle: world.bike });
            await TaxiRideOffer.create({ rideId: r.id, driverId: bikeDriver.id, round: 9, status: 'offered', offeredAt: new Date(clock.now()), expiresAt: new Date(clock.now() + 10_000) });
            assert.equal((await accept(bikeDriver, r.id)).status, 403, 'wrong vehicle type');
            await TaxiDriver.updateOne({ _id: offered.id }, { $set: { isOnline: false } });
            assert.equal((await accept(offered, r.id)).status, 409, 'offline');
            await TaxiDriver.updateOne({ _id: offered.id }, { $set: { isOnline: true, isOnRide: true } });
            assert.equal((await accept(offered, r.id)).status, 409, 'busy');
            await TaxiDriver.updateOne({ _id: offered.id }, { $set: { isOnRide: false } });
            clock.advance(11_000);
            assert.equal((await accept(offered, r.id)).status, 409, 'the offer lapsed');
            assert.equal((await ride(r.id)).driverId, null);
        });
        test('a driver who is already on a ride cannot take a second one even with a live offer', async () => {
            const p1 = await makePassenger(); const p2 = await makePassenger(); const d = await makeDriver({ world, clock, north: 200 });
            await matched(p1, d);
            const r2 = await booked(p2);
            await TaxiRideOffer.create({ rideId: r2.id, driverId: d.id, round: 5, status: 'offered', offeredAt: new Date(clock.now()), expiresAt: new Date(clock.now() + 10_000) });
            const res = await accept(d, r2.id);
            assert.equal(res.status, 409); assert.match(res.body.message, /already on a ride/i);
            assert.equal((await ride(r2.id)).driverId, null);
        });
        test('a reconnecting driver can list the offers still open to them', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 200 });
            const r = await booked(p);
            const list = await rides('GET', '/offers/pending', d.token);
            assert.equal(list.status, 200);
            assert.equal(list.body.data.results.length, 1);
            assert.equal(list.body.data.results[0].rideId, r.id);
            assert.equal(JSON.stringify(list.body).includes(p.user.phone), false, 'an offer carries no passenger identity');
            clock.advance(11_000);
            assert.equal((await rides('GET', '/offers/pending', d.token)).body.data.results.length, 0);
        });
    });

    // ============================================================================================ lifecycle
    describe('the trip', () => {
        test('booking -> accept -> arrived at pickup -> started with the PIN -> arrived -> completed, with history, a frozen fare and the driver freed', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d);
            assert.ok(r.fare > 100);
            await arrive(d, r.id);
            clock.advance(8 * MIN); // the passenger keeps the driver waiting 8 minutes: 3 are free, 5 x Rs 2 = Rs 10
            const started = await start(d, r.id);
            assert.equal(started.body.data.waitingChargeAmount, 10);
            clock.advance(15 * MIN);
            const reached = await status(d, r.id, { status: 'arrived' });
            assert.equal(reached.status, 200, reached.text);
            const done = await status(d, r.id, { status: 'completed' });
            assert.equal(done.status, 200, done.text);
            assert.equal(done.body.data.fare, r.fare + 10);
            assert.equal(done.body.data.baseFare, r.fare);
            assert.equal(done.body.data.liveStatus, 'completed'); assert.equal(done.body.data.status, 'completed');
            const stored = await ride(r.id);
            assert.deepEqual(stored.statusHistory.map((h) => `${h.from}>${h.to}`), ['>searching', 'searching>accepted', 'accepted>arriving', 'arriving>started', 'started>arrived', 'arrived>completed']);
            assert.deepEqual(stored.statusHistory.map((h) => h.actorRole), ['user', 'driver', 'driver', 'driver', 'driver', 'driver']);
            assert.ok(stored.acceptedAt && stored.arrivedAt && stored.startedAt && stored.destinationArrivedAt && stored.completedAt);
            assert.equal(stored.activeKey, undefined);
            const free = await driverDoc(d);
            assert.equal(free.isOnRide, false); assert.equal(free.activeAssignments.length, 0);
            assert.equal((await book(p)).status, 201, 'the passenger can book again');
            assert.deepEqual(seen.filter((e) => e.name === 'ride.status').map((e) => e.to), ['accepted', 'arriving', 'started', 'arrived', 'completed']);
            assert.equal(seen.filter((e) => e.name === 'ride.completed').length, 1);
        });
        test('nothing money-like is taken from the driver app: fare, base fare, extra charges in the body are ignored', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d); await arrive(d, r.id); await start(d, r.id);
            const done = await status(d, r.id, { status: 'completed', fare: 9999, baseFare: 9999, additionalCharge: 500, waitingChargeAmount: 300, timeChargeAmount: 100, distanceChargeAmount: 100, recovered_cancellation_due: 400, paymentMethod: 'online' });
            assert.equal(done.status, 200, done.text);
            assert.equal(done.body.data.fare, r.fare);
            assert.equal(done.body.data.additionalCharge, 0);
            assert.equal(done.body.data.paymentMethod, 'cash', 'how the passenger pays is decided at booking and settled in the money slice, not by a tap');
        });
        test('the trip PIN: missing is 400, wrong is 400 and counted, and after five wrong tries even the right PIN is refused', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d); await arrive(d, r.id);
            const pin = (await ride(r.id)).otp; const wrong = pin === '1234' ? '4321' : '1234';
            const missing = await status(d, r.id, { status: 'started' });
            assert.equal(missing.status, 400); assert.match(missing.body.message, /OTP is required/i);
            for (let i = 0; i < 5; i += 1) { const w = await status(d, r.id, { status: 'started', otp: wrong }); assert.equal(w.status, 400, w.text); assert.match(w.body.message, /Invalid OTP/i); }
            assert.equal((await ride(r.id)).otpAttempts, 5);
            const locked = await status(d, r.id, { status: 'started', otp: pin });
            assert.equal(locked.status, 429, locked.text);
            assert.equal((await ride(r.id)).liveStatus, 'arriving');
        });
        test('the driver never receives the PIN in any view of the ride', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d);
            const pin = (await ride(r.id)).otp;
            const views = [(await accept(d, r.id)).text, (await rides('GET', `/${r.id}`, d.token)).text, (await rides('GET', '/active/me', d.token)).text, (await rides('GET', '', d.token)).text, (await arrive(d, r.id)).text];
            for (const v of views) assert.equal(v.includes(`"otp":"${pin}"`), false);
            assert.equal(JSON.stringify((await rides('GET', `/${r.id}`, p.token)).body).includes(pin), true, 'the passenger does');
            await start(d, r.id);
            assert.equal((await rides('GET', `/${r.id}`, p.token)).body.data.otp, '', 'and the PIN is gone once the trip started');
        });
        test('"arrived at pickup" needs the driver within 500 m of the pickup', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 700 });
            const r = await matched(p, d);
            const far = await status(d, r.id, { status: 'arriving' });
            assert.equal(far.status, 400); assert.match(far.body.message, /not at the pickup/i);
            assert.equal((await ride(r.id)).arrivedAt, null);
            await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: at(450) } } });
            assert.equal((await status(d, r.id, { status: 'arriving' })).status, 200);
            assert.ok((await ride(r.id)).arrivedAt);
        });
        test('every invalid move is a 409 and writes nothing', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d);
            const before = await ride(r.id);
            for (const s of ['completed', 'arrived']) { const x = await status(d, r.id, { status: s }); assert.equal(x.status, 409, `${s}: ${x.text}`); }
            assert.equal((await status(d, r.id, { status: 'teleported' })).status, 400);
            assert.equal((await status(d, r.id, {})).status, 400);
            assert.deepEqual((await ride(r.id)).statusHistory.length, before.statusHistory.length);
            await arrive(d, r.id); await start(d, r.id);
            assert.equal((await status(d, r.id, { status: 'arriving' })).status, 409, 'cannot go back to the pickup');
            assert.equal((await status(d, r.id, { status: 'accepted' })).status, 409);
            await status(d, r.id, { status: 'completed' });
            for (const s of ['started', 'arrived', 'arriving']) assert.equal((await status(d, r.id, { status: s })).status, 409, s);
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, d.token, {})).status, 409, 'a finished ride cannot be cancelled by the driver');
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, p.token, {})).status, 409);
        });
        test('completing twice (one after the other, or at the same moment) completes once and answers the first result', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d); await arrive(d, r.id); await start(d, r.id);
            const both = await Promise.all([status(d, r.id, { status: 'completed' }), status(d, r.id, { status: 'completed' }), status(d, r.id, { status: 'completed' })]);
            assert.ok(both.every((x) => x.status === 200), both.map((x) => x.status).join());
            const stored = await ride(r.id);
            assert.equal(stored.statusHistory.filter((h) => h.to === 'completed').length, 1);
            const stamp = stored.completedAt.getTime(); const fare = stored.fare;
            clock.advance(5 * MIN);
            const later = await status(d, r.id, { status: 'completed' });
            assert.equal(later.status, 200); assert.equal(later.body.data.fare, fare);
            assert.equal((await ride(r.id)).completedAt.getTime(), stamp, 'no second completion stamp');
            assert.equal(seen.filter((e) => e.name === 'ride.completed').length, 1);
        });
        test('a driver location is throttled, moves the driver, and reaches the ride while they are on it', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 400 });
            const r = await matched(p, d);
            clock.advance(2000); // the position the driver went online with is older than a second
            const here = at(250);
            const a = await rides('PATCH', '/location', d.token, { coordinates: here, heading: 90 });
            assert.equal(a.status, 200, a.text); assert.equal(a.body.data.saved, true);
            assert.deepEqual((await driverDoc(d)).location.coordinates, here);
            assert.deepEqual((await ride(r.id)).lastDriverLocation.coordinates, here);
            assert.deepEqual(seen.find((e) => e.name === 'ride.location').coordinates, here);
            const again = await rides('PATCH', '/location', d.token, { coordinates: at(260) });
            assert.equal(again.body.data.throttled, true, 'a second write inside the same second is dropped');
            clock.advance(1500);
            assert.equal((await rides('PATCH', '/location', d.token, { coordinates: at(260) })).body.data.saved, true);
            assert.equal((await rides('PATCH', '/location', d.token, { coordinates: [0, 0] })).status, 400);
            assert.equal((await rides('PATCH', '/location', d.token, { coordinates: [500, 500] })).status, 400);
            assert.equal((await rides('PATCH', '/location', (await makePassenger()).token, { coordinates: here })).status, 403);
        });
    });

    // ============================================================================================ cancelling
    describe('cancelling', () => {
        test('while searching it is free and frees the passenger and the offers', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r = await booked(p);
            const c = await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'changed my mind' });
            assert.equal(c.status, 200, c.text);
            assert.equal(c.body.data.cancellationBill.cancellationFee, 0);
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancelled_by, 'user'); assert.equal(after.cancellation_reason, 'changed my mind');
            assert.equal(after.cancellation_status, 'no_charge');
            assert.equal((await offersOf(r.id))[0].status, 'closed');
            assert.equal((await rides('POST', `/${r.id}/accept`, d.token)).status, 409);
            assert.equal((await book(p)).status, 201);
        });
        test('cancelling twice is the same answer', async () => {
            const p = await makePassenger(); const r = await booked(p);
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, p.token, {})).status, 200);
            const again = await rides('PATCH', `/${r.id}/cancel`, p.token, {});
            assert.equal(again.status, 200); assert.equal(again.body.data.ride.status, 'cancelled');
            assert.equal((await ride(r.id)).statusHistory.filter((h) => h.to === 'cancelled').length, 1);
        });
        test('inside the free window after a driver accepted: no fee; after it: the rule\'s fee, recorded on the ride and as a pending due', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r1 = await matched(p, d);
            clock.advance(90_000);
            const free = await rides('PATCH', `/${r1.id}/cancel`, p.token, {});
            assert.equal(free.body.data.cancellationBill.cancellationFee, 0);
            assert.equal(await TaxiCancellationDue.countDocuments(), 0);
            assert.equal((await driverDoc(d)).isOnRide, false, 'the driver is released');

            const r2 = await matched(p, d);
            clock.advance(3 * MIN);
            const paid = await rides('PATCH', `/${r2.id}/cancel`, p.token, { reason: 'too slow' });
            assert.equal(paid.status, 200, paid.text);
            assert.equal(paid.body.data.cancellationBill.cancellationFee, 20);
            const stored = await ride(r2.id);
            assert.equal(stored.cancellation_charge, 20); assert.equal(stored.cancellation_status, 'pending');
            const dues = await TaxiCancellationDue.find().lean();
            assert.equal(dues.length, 1); assert.equal(dues[0].amount, 20); assert.equal(dues[0].status, 'pending'); assert.equal(String(dues[0].userId), p.id);
            assert.ok(seen.some((e) => e.name === 'ride.cancelled' && e.rideId === r2.id && e.fee === 20 && e.by === 'user'));
        });
        test('a fee owed is added once to the passenger\'s next completed ride, and not to the one after', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const c = await matched(p, d); clock.advance(3 * MIN);
            await rides('PATCH', `/${c.id}/cancel`, p.token, {});
            await touch(d);
            const next = await matched(p, d); await arrive(d, next.id); await start(d, next.id);
            const done = await status(d, next.id, { status: 'completed' });
            assert.equal(done.body.data.recovered_cancellation_due, 20);
            assert.equal(done.body.data.fare, next.fare + 20);
            assert.equal((await TaxiCancellationDue.findOne().lean()).status, 'recovered');
            await touch(d);
            const third = await matched(p, d); await arrive(d, third.id); await start(d, third.id);
            const done3 = await status(d, third.id, { status: 'completed' });
            assert.equal(done3.body.data.recovered_cancellation_due, 0);
            assert.equal(done3.body.data.fare, third.fare);
        });
        test('after the trip started the passenger cannot cancel, and neither can the driver', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r = await matched(p, d); await arrive(d, r.id); await start(d, r.id);
            const a = await rides('PATCH', `/${r.id}/cancel`, p.token, {});
            assert.equal(a.status, 409); assert.match(a.body.message, /not allowed after the trip has started/i);
            const b = await rides('PATCH', `/${r.id}/cancel`, d.token, {});
            assert.equal(b.status, 409);
            assert.equal((await ride(r.id)).liveStatus, 'started');
        });
        test('cancel and accept at the same moment: one wins and the ride and driver end consistent', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r = await booked(p);
            const [c, a] = await Promise.all([rides('PATCH', `/${r.id}/cancel`, p.token, {}), accept(d, r.id)]);
            const after = await ride(r.id); const dd = await driverDoc(d);
            if (after.liveStatus === 'cancelled') { assert.equal(dd.isOnRide, false); assert.equal(dd.activeAssignments.length, 0); }
            else { assert.equal(after.liveStatus, 'accepted'); assert.equal(dd.isOnRide, true); assert.equal(c.status, 200, 'the cancel then ran against an accepted ride and wins or the ride stays accepted'); }
            assert.ok([a.status, c.status].every((s) => [200, 409].includes(s)), `${a.status}/${c.status}`);
        });
        test('a ride stuck accepted for hours is released by the sweep', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r = await matched(p, d);
            clock.advance(121 * MIN);
            const s = await engine.dispatch.sweep();
            assert.equal(s.staleReleased, 1);
            const after = await ride(r.id);
            assert.equal(after.status, 'cancelled'); assert.equal(after.cancellation_reason, 'stale_accepted_ride');
            assert.equal((await driverDoc(d)).isOnRide, false);
        });
    });

    // ============================================================================================ ownership
    describe('who can see and touch what', () => {
        test('another passenger gets 404 (never confirms the ride exists); another driver gets 403; wrong role is 403', async () => {
            const p = await makePassenger(); const other = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 }); const stranger = await makeDriver({ world, clock, north: 5000 });
            const r = await matched(p, d);
            assert.equal((await rides('GET', `/${r.id}`, other.token)).status, 404);
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, other.token, {})).status, 404);
            assert.equal((await rides('PATCH', `/${r.id}/feedback`, other.token, { rating: 5 })).status, 404);
            assert.equal((await rides('GET', `/${r.id}`, stranger.token)).status, 403);
            assert.equal((await status(stranger, r.id, { status: 'arriving' })).status, 403);
            assert.equal((await rides('PATCH', `/${r.id}/cancel`, stranger.token, {})).status, 403);
            assert.equal((await rides('GET', '/000000000000000000000000', p.token)).status, 404);
            assert.equal((await rides('GET', '/not-an-id', p.token)).status, 404);
            assert.equal((await rides('POST', '', d.token, bookBody())).status, 403, 'a driver cannot book');
            assert.equal((await status(p, r.id, { status: 'started', otp: '1234' })).status, 403, 'a passenger cannot drive the state machine');
            assert.equal((await rides('GET', `/${r.id}`, admin.token)).status, 403, 'an admin token is not a passenger or driver');
            assert.equal((await rides('GET', `/${r.id}`, null)).status, 401);
            assert.equal((await rides('GET', '', null)).status, 401);
        });
        test('a pending or suspended driver cannot use any driver ride route', async () => {
            const p = await makePassenger(); const r = await booked(p);
            const pending = await makeDriver({ world, clock, north: 300, over: { status: 'pending', approve: false } });
            for (const [m, path, body] of [['POST', `/${r.id}/accept`], ['POST', `/${r.id}/reject`], ['PATCH', `/${r.id}/status`, { status: 'arriving' }], ['PATCH', '/location', { coordinates: PICKUP }], ['GET', '/offers/pending'], ['GET', '/active/me'], ['GET', '']]) {
                assert.equal((await rides(m, path, pending.token, body)).status, 403, `${m} ${path}`);
            }
            const sus = await makeDriver({ world, clock, north: 310, over: { status: 'suspended', approve: false } });
            assert.equal((await accept(sus, r.id)).status, 403);
        });
        test('lists and the active ride are each side\'s own, with filters and paging', async () => {
            const p = await makePassenger(); const other = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const done = await matched(p, d); await arrive(d, done.id); await start(d, done.id); await status(d, done.id, { status: 'completed' });
            const cancelled = await booked(p); await rides('PATCH', `/${cancelled.id}/cancel`, p.token, {});
            const live = await booked(p);
            const all = await rides('GET', '', p.token);
            assert.equal(all.body.data.results.length, 3); assert.equal(all.body.data.paginator.total, 3);
            assert.equal((await rides('GET', '?category=completed', p.token)).body.data.results.length, 1);
            assert.equal((await rides('GET', '?category=cancelled', p.token)).body.data.results.length, 1);
            assert.equal((await rides('GET', '?category=ongoing', p.token)).body.data.results[0].id, live.id);
            assert.equal((await rides('GET', '?limit=2&page=2', p.token)).body.data.results.length, 1);
            assert.equal((await rides('GET', '', other.token)).body.data.results.length, 0);
            assert.equal((await rides('GET', '/active/me', p.token)).body.data.rideId, live.id);
            assert.equal((await rides('GET', '/active/me', other.token)).status, 404);
            assert.equal((await rides('GET', '', d.token)).body.data.results.length, 1, 'the driver sees only the ride they drove');
        });
        test('the passenger map shows how many drivers are near and how far, never who they are', async () => {
            const p = await makePassenger();
            const a = await makeDriver({ world, clock, north: 500 }); await makeDriver({ world, clock, north: 1500 }); await makeDriver({ world, clock, north: 100, over: { isOnline: false } });
            const r = await rides('GET', `/available-drivers?vehicleTypeId=${world.sedan._id}&lng=${PICKUP[0]}&lat=${PICKUP[1]}`, p.token);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.totalDrivers, 2);
            assert.ok(Math.abs(r.body.data.closestDriverDistanceMeters - 500) < 30);
            assert.ok(r.body.data.closestDriverEtaMinutes >= 1);
            const text = JSON.stringify(r.body);
            assert.equal(text.includes(a.id), false); assert.equal(text.includes((await driverDoc(a)).phone), false); assert.equal(text.includes((await driverDoc(a)).name), false); assert.equal(text.includes((await driverDoc(a)).vehicleNumber), false);
            assert.equal((await rides('GET', '/available-drivers?lng=abc&lat=1', p.token)).status, 400);
        });
        test('a completed ride can be rated once, which updates the driver\'s average', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const r = await matched(p, d);
            assert.equal((await rides('PATCH', `/${r.id}/feedback`, p.token, { rating: 5 })).status, 409, 'not before the ride is done');
            await arrive(d, r.id); await start(d, r.id); await status(d, r.id, { status: 'completed' });
            assert.equal((await rides('PATCH', `/${r.id}/feedback`, p.token, { rating: 9 })).status, 400);
            const ok = await rides('PATCH', `/${r.id}/feedback`, p.token, { rating: 4, comment: 'smooth' });
            assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.data.feedback.rating, 4);
            assert.equal((await rides('PATCH', `/${r.id}/feedback`, p.token, { rating: 1 })).status, 409, 'rated once');
            const dd = await driverDoc(d); assert.equal(dd.ratingCount, 1); assert.equal(dd.rating, 4);
        });
    });

    // ============================================================================================ hooks / admin functions
    describe('what the admin side builds on', () => {
        test('the passenger history hooks are real: list, summary, active ride', async () => {
            const p = await makePassenger(); const d = await makeDriver({ world, clock, north: 300 });
            const done = await matched(p, d); await arrive(d, done.id); await start(d, done.id); await status(d, done.id, { status: 'completed' });
            const live = await booked(p);
            assert.equal(await passengerRides.hasActive(p.user._id), true);
            const sum = await passengerRides.summary(p.user._id);
            assert.equal(sum.total, 2); assert.equal(sum.completed, 1); assert.equal(sum.ongoing, 1);
            const list = await passengerRides.list(p.user._id, { page: 1, limit: 10 });
            assert.equal(list.total, 2);
            assert.ok(list.results.some((x) => x.is_completed && x.driver_id?.name));
            await rides('PATCH', `/${live.id}/cancel`, p.token, {});
            assert.equal(await passengerRides.hasActive(p.user._id), false);
            const deletion = await app.call('POST', '/taxi/users/me/delete-request', { token: p.token, body: { reason: 'bye' } });
            assert.equal(deletion.status < 500, true);
        });
        test('admin list, detail (with offers and history), cancel (audited) and reassign', async () => {
            const p = await makePassenger(); const a = await makeDriver({ world, clock, north: 300 }); const b = await makeDriver({ world, clock, north: 1200 });
            const r = await matched(p, a);
            const list = await engine.rides.listRidesForAdmin({ page: 1, limit: 10, status: 'accepted' });
            assert.equal(list.total, 1); assert.equal(list.results[0].user.name, p.user.name); assert.equal(list.results[0].driver.name, (await driverDoc(a)).name);
            assert.equal((await engine.rides.listRidesForAdmin({ search: 'tx0000' })).total, 1);
            assert.equal((await engine.rides.listRidesForAdmin({ search: 'zz' })).total, 0);
            const detail = await engine.rides.getRideForAdmin(r.id);
            assert.equal(detail.statusHistory.length, 2); assert.equal(detail.offers.length, 1); assert.ok(!('otp' in detail && detail.otp), 'the admin view carries no PIN');

            const re = await engine.rides.adminReassignRide({ rideId: r.id, adminId: String(admin.admin._id), reason: 'driver unreachable', actor: { admin: { id: String(admin.admin._id), name: 'Admin' } } });
            assert.equal(re.liveStatus, 'searching');
            assert.equal((await ride(r.id)).driverCancelCount, 0, 'a reassignment is not held against the driver');
            assert.equal((await driverDoc(a)).isOnRide, false);
            assert.deepEqual((await offersOf(r.id)).filter((o) => o.status === 'offered').map((o) => String(o.driverId)), [b.id]);
            assert.equal((await AuditLog.countDocuments({ action: 'taxi.ride.reassign' })), 1);

            assert.equal((await accept(b, r.id)).status, 200);
            await arrive(b, r.id); await start(b, r.id);
            await assert.rejects(engine.rides.adminReassignRide({ rideId: r.id, adminId: 'x' }), (e) => e.statusCode === 409);
            const cancelled = await engine.rides.adminCancelRide({ rideId: r.id, adminId: String(admin.admin._id), reason: 'passenger emergency', actor: { admin: { id: String(admin.admin._id), name: 'Admin' } } });
            assert.equal(cancelled.liveStatus, 'cancelled'); assert.equal(cancelled.cancelled_by, 'admin');
            assert.equal((await driverDoc(b)).isOnRide, false, 'an admin may end a trip in progress and the driver is freed');
            assert.equal(await AuditLog.countDocuments({ action: 'taxi.ride.cancel' }), 1);
            assert.equal((await ride(r.id)).statusHistory.at(-1).actorRole, 'admin');
            await assert.rejects(engine.rides.getRideForAdmin('000000000000000000000000'), (e) => e.statusCode === 404);
        });
        test('a rider session cannot be used as a driver one: a DRIVER token for a driver that does not exist is refused', async () => {
            const ghost = await sessions.issue({ userId: '665f1f77bcf86cd799439012', role: 'DRIVER' });
            assert.ok([401, 403, 404].includes((await rides('GET', '/active/me', ghost.accessToken)).status));
        });
    });
});
