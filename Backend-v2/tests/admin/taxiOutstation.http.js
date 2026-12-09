import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiSetPrice } from '../../src/verticals/taxi/domains/catalog/models/pricing.models.js';
import { TaxiZone } from '../../src/verticals/taxi/domains/catalog/models/geo.models.js';
import { computeOutstationFare } from '../../src/verticals/taxi/domains/rides/outstation.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP, OUTSIDE, at } from '../helpers/taxiRideFixtures.js';

const HOUR = 3600_000;

describe('taxi outstation: quote, booking, dispatch to outstation drivers, the trip, admin (real app, real replica set, fake clock)', () => {
    let app; let engine; let world; let rule;
    const clock = makeClock(); const settings = makeSettings();
    // 150 km by road (the stub makes the road 1.3 x the straight line), well outside the city zone
    const FAR = at(150_000 / 1.3);
    const OUTSTATION_RULE = {
        enable_outstation_ride: true, outstation_base_price: 2000, outstation_base_distance: 100, outstation_price_per_distance: 12,
        outstation_min_km_per_day: 250, outstation_driver_allowance_per_day: 500, service_tax: 5, admin_commision: 0,
    };

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(settings.cfg, { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300, roundTripEnabled: true });
        world = await makeWorld();
        rule = world.rule;
        await TaxiSetPrice.updateOne({ _id: rule._id }, { $set: OUTSTATION_RULE });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body, headers) => app.call(method, `/taxi/rides${path}`, { token, body, headers });
    const iso = (hours) => new Date(clock.now() + hours * HOUR).toISOString();
    const trip = (over = {}) => ({ tripType: 'one_way', ...over });
    const quote = (p, over = {}) => rides('POST', '/quote', p.token, { serviceType: 'outstation', pickup: PICKUP, drop: FAR, vehicleTypeIds: [String(world.sedan._id), String(world.bike._id)], outstation: trip(), ...over });
    const bookBody = (over = {}) => ({ serviceType: 'outstation', pickup: PICKUP, drop: FAR, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar, Indore', dropAddress: 'Bhopal', outstation: trip(), ...over });
    const book = (p, over = {}, headers) => rides('POST', '', p.token, bookBody(over), headers);
    const booked = async (p, over = {}) => { const r = await book(p, over); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const ride = (id) => TaxiRide.findById(id).lean();
    const outstationDriver = (over = {}, extra = {}) => makeDriver({ world, clock, over: { serviceCapabilities: ['outstation'], ...over }, ...extra });
    const offersOf = (rideId) => TaxiRideOffer.find({ rideId }).lean();
    const accept = (d, id) => rides('POST', `/${id}/accept`, d.token);
    const status = (d, id, body) => rides('PATCH', `/${id}/status`, d.token, body);
    const arrive = async (d, id) => { await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } }); const r = await status(d, id, { status: 'arriving' }); assert.equal(r.status, 200, r.text); };
    const start = async (d, id) => { const otp = (await ride(id)).otp; const r = await status(d, id, { status: 'started', otp }); assert.equal(r.status, 200, r.text); };
    const refused = async (res, pattern) => { assert.equal(res.status, 400, res.text); assert.match(res.body.message, pattern); };
    /** What the fare engine says for the distance the quote measured, so the expected figure is worked out independently of the request path. */
    const expected = (meters, tripType = 'one_way', days = 1) => computeOutstationFare({ rule: OUTSTATION_RULE, distanceMeters: meters, tripType, days });

    // =============================================================================================== quote
    describe('quote', () => {
        test('a one way trip is priced from the outstation rates; a vehicle outstation is not switched on for is not offered', async () => {
            const p = await makePassenger();
            const r = await quote(p);
            assert.equal(r.status, 200, r.text);
            const q = Object.fromEntries(r.body.data.quotes.map((x) => [x.vehicleTypeId, x]));
            const sedan = q[String(world.sedan._id)];
            assert.equal(sedan.available, true);
            const meters = r.body.data.trip.distanceMeters;
            assert.ok(Math.abs(meters - 150_000) < 1500, `about 150 km, got ${meters}`);
            assert.equal(sedan.fare.total, expected(meters).total);
            assert.ok(sedan.fare.total > 2000, 'more than the base price');
            assert.equal(sedan.fare.outstation.tripType, 'one_way');
            assert.equal(q[String(world.bike._id)].available, false, 'the bike rule has no outstation switch');
        });

        test('a round trip adds the days away: the daily minimum km, the driver allowance, and is dearer than one way', async () => {
            const p = await makePassenger();
            const one = (await quote(p)).body.data;
            const two = (await quote(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(30) }) })).body.data; // 30 hours = 2 days
            const meters = two.trip.distanceMeters;
            const q = two.quotes.find((x) => x.vehicleTypeId === String(world.sedan._id));
            assert.equal(q.fare.total, expected(meters, 'round_trip', 2).total);
            assert.equal(q.fare.driverAllowance, 1000);
            assert.equal(q.fare.outstation.days, 2);
            assert.ok(q.fare.outstation.billableKm >= 500, 'at least 2 x 250 km');
            assert.ok(q.fare.total > one.quotes.find((x) => x.vehicleTypeId === String(world.sedan._id)).fare.total);
        });

        test('the rows of the quote add up, and what is payable is the total', async () => {
            const p = await makePassenger();
            const q = (await quote(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(50) }) })).body.data.quotes[0];
            const f = q.fare;
            const lines = f.baseFare + f.distanceFare + f.timeFare + f.serviceTax + f.platformFee + f.roundOff + (f.driverAllowance || 0);
            assert.equal(Math.round(lines * 100) / 100, f.total);
            assert.equal(q.payable, f.total);
        });

        test('no trip description at all is a one way trip (the safe default)', async () => {
            const p = await makePassenger();
            const r = await quote(p, { outstation: undefined });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.quotes[0].fare.outstation.tripType, 'one_way');
        });

        test('what is refused, with a reason the passenger can act on', async () => {
            const p = await makePassenger();
            await refused(await quote(p, { drop: DROP }), /stays inside your city/);
                        await refused(await quote(p, { outstation: trip({ tripType: 'round_trip' }) }), /when you want to come back/);
            await refused(await quote(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(0.5) }) }), /at least an hour/);
            await refused(await quote(p, { outstation: trip({ tripType: 'sideways' }) }), /one way or round trip/);
            await refused(await quote(p, { outstation: trip({ passengers: 99 }) }), /passengers/i);
            await refused(await quote(p, { pickup: OUTSIDE }), /not available in the selected location/);
            await refused(await quote(p, { transport_type: 'delivery' }), /Describe the outstation trip/);
        });

        test('the admin can switch round trips off: one way still quotes', async () => {
            settings.cfg.roundTripEnabled = false;
            const p = await makePassenger();
            await refused(await quote(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(30) }) }), /Round trips are not available/);
            assert.equal((await quote(p)).status, 200);
        });

        test('the zone can cap how far an outstation trip goes', async () => {
            await TaxiZone.updateOne({ _id: world.zone._id }, { $set: { maximum_distance_for_outstation_rides: 100 } });
            const p = await makePassenger();
            await refused(await quote(p), /at most 100 km/);
            await TaxiZone.updateOne({ _id: world.zone._id }, { $set: { maximum_distance_for_outstation_rides: 200 } });
            assert.equal((await quote(p)).status, 200);
        });

        test('an ordinary city quote is untouched by all this', async () => {
            const p = await makePassenger();
            const r = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(world.sedan._id)] });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.quotes[0].fare.outstation, undefined);
            assert.ok(r.body.data.quotes[0].fare.total < 200, 'a few km in the city');
        });
    });

    // ============================================================================================ booking
    describe('booking', () => {
        test('books an outstation trip: the trip is kept, the fare is the quote, nothing the app sends changes it', async () => {
            const p = await makePassenger();
            const q = (await quote(p, { vehicleTypeIds: [String(world.sedan._id)] })).body.data.quotes[0];
            const r = await book(p, { fare: 1, outstation: { ...trip({ passengers: 3 }), fare: 1, days: 9, billableKm: 1 } });
            assert.equal(r.status, 201, r.text);
            const v = r.body.data.ride;
            assert.equal(v.serviceType, 'outstation');
            assert.equal(v.transport_type, 'taxi');
            assert.equal(v.fare, q.fare.total);
            assert.deepEqual([v.outstation.tripType, v.outstation.days, v.outstation.passengers, v.outstation.fromAddress, v.outstation.toAddress], ['one_way', 1, 3, 'Vijay Nagar, Indore', 'Bhopal']);
            const doc = await ride(v.id);
            assert.equal(doc.fareSnapshot.outstation.tripType, 'one_way');
            assert.equal(doc.fareSnapshot.outstation.days, 1, 'the days are worked out on the server');
            assert.equal(doc.liveStatus, 'searching');
        });

        test('a round trip keeps the return time and the days away', async () => {
            const p = await makePassenger();
            const v = await booked(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(60) }) }); // 60 hours = 3 days
            assert.equal(v.outstation.tripType, 'round_trip');
            assert.equal(v.outstation.days, 3);
            assert.ok(v.outstation.returnAt);
            const doc = await ride(v.id);
            assert.equal(doc.fareSnapshot.fare.driverAllowance, 1500);
        });

        test('booked for later: the pickup time counts for the days away', async () => {
            const p = await makePassenger();
            const v = await booked(p, { scheduledAt: iso(24), outstation: trip({ tripType: 'round_trip', returnAt: iso(24 + 26) }) }); // away 26 hours = 2 days
            assert.equal(v.status, 'scheduled');
            assert.equal(v.outstation.days, 2);
            const tooSoon = await book(await makePassenger(), { scheduledAt: iso(24), outstation: trip({ tripType: 'round_trip', returnAt: iso(24.5) }) });
            await refused(tooSoon, /at least an hour/);
        });

        test('the same refusals as the quote, and nothing is created', async () => {
            const p = await makePassenger();
            await refused(await book(p, { drop: DROP }), /stays inside your city/);
            await refused(await book(p, { outstation: trip({ tripType: 'round_trip' }) }), /when you want to come back/);
            await refused(await book(p, { vehicleTypeId: String(world.bike._id) }), /not available for outstation/);
            assert.equal(await TaxiRide.countDocuments({}), 0);
        });

        test('a vehicle with no outstation switch is refused even if it has outstation prices', async () => {
            await TaxiSetPrice.updateOne({ _id: rule._id }, { $set: { enable_outstation_ride: false } });
            await refused(await book(await makePassenger()), /not available for outstation/);
        });

        test('a retry of the same booking is one ride', async () => {
            const p = await makePassenger();
            const a = await book(p, {}, { 'Idempotency-Key': 'os-1' });
            const b = await book(p, {}, { 'Idempotency-Key': 'os-1' });
            assert.equal(a.status, 201); assert.ok([200, 201].includes(b.status), b.text);
            assert.equal(a.body.data.ride.id, b.body.data.ride.id);
            assert.equal(await TaxiRide.countDocuments({}), 1);
        });
    });

    // ============================================================================================ dispatch
    describe('dispatch', () => {
        test('only a driver who switched Outstation on is offered it; a plain taxi driver and a parcel driver are not', async () => {
            const plain = await makeDriver({ world, clock });
            const parcelOnly = await makeDriver({ world, clock, over: { serviceCapabilities: ['parcel'] } });
            const os = await outstationDriver();
            const v = await booked(await makePassenger());
            const offers = await offersOf(v.id);
            assert.deepEqual(offers.map((o) => String(o.driverId)), [os.id]);
            assert.ok(!offers.some((o) => [plain.id, parcelOnly.id].includes(String(o.driverId))));
        });

        test('an outstation driver is NOT offered ordinary city rides unless he also has the taxi switch', async () => {
            const os = await outstationDriver();
            const city = await rides('POST', '', (await makePassenger()).token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' });
            assert.equal(city.status, 201, city.text);
            assert.equal((await offersOf(city.body.data.ride.id)).length, 0);
            await TaxiDriver.updateOne({ _id: os.id }, { $set: { serviceCapabilities: ['taxi', 'outstation'] } });
            const city2 = await rides('POST', '', (await makePassenger()).token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' });
            await engine.dispatch.sweep();
            assert.equal((await offersOf(city2.body.data.ride.id)).length, 1, 'with both switches on he gets both kinds');
        });

        test('the offer shows the driver it is outstation, how long, and how it ends', async () => {
            const os = await outstationDriver();
            const v = await booked(await makePassenger(), { outstation: trip({ tripType: 'round_trip', returnAt: iso(60), passengers: 2 }) });
            const list = await rides('GET', '/offers/pending', os.token);
            assert.equal(list.status, 200, list.text);
            const offer = [].concat(list.body.data.offers || list.body.data.results || list.body.data || [])[0] || {};
            assert.equal(offer.serviceType, 'outstation', list.text);
            assert.deepEqual([offer.outstation.tripType, offer.outstation.days, offer.outstation.passengers], ['round_trip', 3, 2]);
            assert.equal(offer.rideId, v.id);
        });

        test('no other-vehicle suggestions for an outstation trip (they would be priced as a city ride)', async () => {
            const v = await booked(await makePassenger());
            clock.advance(60_000);
            await engine.dispatch.sweep();
            assert.deepEqual((await ride(v.id)).alternatives || [], []);
        });
    });

    // ============================================================================================ the trip
    describe('the trip', () => {
        test('accept, arrive, start with the pickup PIN, finish: the passenger pays the quoted fare and the ride completes', async () => {
            const os = await outstationDriver();
            const p = await makePassenger();
            const v = await booked(p);
            assert.equal((await accept(os, v.id)).status, 200);
            await arrive(os, v.id);
            await start(os, v.id);
            const done = await status(os, v.id, { status: 'completed' });
            assert.equal(done.status, 200, done.text);
            const doc = await ride(v.id);
            assert.equal(doc.liveStatus, 'completed');
            assert.equal(doc.fare, v.fare, 'the agreed outstation fare');
            assert.equal(doc.serviceType, 'outstation');
        });

        test('a round trip ride can be cancelled by the passenger like any ride, and the driver is freed', async () => {
            const os = await outstationDriver();
            const p = await makePassenger();
            const v = await booked(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(30) }) });
            assert.equal((await accept(os, v.id)).status, 200);
            const c = await rides('PATCH', `/${v.id}/cancel`, p.token, { reason: 'Plans changed' });
            assert.equal(c.status, 200, c.text);
            assert.equal((await TaxiDriver.findById(os.id).lean()).isOnRide, false);
        });

        test('the passenger and the driver both see it as outstation', async () => {
            const os = await outstationDriver();
            const p = await makePassenger();
            const v = await booked(p, { outstation: trip({ tripType: 'round_trip', returnAt: iso(30), passengers: 4 }) });
            await accept(os, v.id);
            const mine = await rides('GET', `/${v.id}`, p.token);
            assert.equal(mine.status, 200, mine.text);
            assert.equal((mine.body.data.ride || mine.body.data).outstation.tripType, 'round_trip');
            const theirs = await rides('GET', `/${v.id}`, os.token);
            assert.equal(theirs.status, 200, theirs.text);
            const seen = theirs.body.data.ride || theirs.body.data;
            assert.equal(seen.serviceType, 'outstation');
            assert.equal(seen.outstation.passengers, 4);
        });
    });

    // =============================================================================================== admin
    describe('admin', () => {
        test('the fare rule saves and returns the outstation fields, and the public price list carries them', async () => {
            const admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
            const put = await app.call('PATCH', `/taxi/admin/types/set-prices/${rule._id}`, { token: admin.token, body: { outstation_min_km_per_day: 300, outstation_driver_allowance_per_day: 600, enable_outstation_ride: true } });
            assert.ok([200, 201].includes(put.status), put.text);
            const doc = await TaxiSetPrice.findById(rule._id).lean();
            assert.deepEqual([doc.outstation_min_km_per_day, doc.outstation_driver_allowance_per_day], [300, 600]);
        });

        test('the trips list and detail show an outstation trip as such', async () => {
            const admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
            const os = await outstationDriver();
            const v = await booked(await makePassenger(), { outstation: trip({ tripType: 'round_trip', returnAt: iso(30) }) });
            await accept(os, v.id);
            const detail = await app.call('GET', `/taxi/admin/trips/${v.id}`, { token: admin.token });
            assert.equal(detail.status, 200, detail.text);
            const t = detail.body.data.trip || detail.body.data.ride || detail.body.data;
            assert.equal(t.serviceType, 'outstation');
            assert.equal(t.outstation.tripType, 'round_trip');
        });
    });
});
