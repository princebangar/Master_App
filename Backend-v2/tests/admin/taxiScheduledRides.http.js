import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('scheduled rides: booked for later, started shortly before the time (real app, real replica set, fake clock)', () => {
    let app; let engine; let world;
    const clock = makeClock(); const settings = makeSettings();
    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); clock.t = makeClock().t; world = await makeWorld(); });

    const body = (extra = {}) => ({ pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'A', dropAddress: 'B', ...extra });
    const book = (p, extra) => app.call('POST', '/taxi/rides', { token: p.token, body: body(extra) });
    const inHours = (h) => new Date(clock.now() + h * HOUR).toISOString();
    const offersOf = (rideId) => TaxiRideOffer.find({ rideId }).lean();

    test('a ride for later is stored as scheduled: no search, no offers, no live-ride slot (the passenger may ride now meanwhile)', async () => {
        const p = await makePassenger(); await makeDriver({ world, clock });
        const r = await book(p, { scheduledAt: inHours(3) });
        assert.equal(r.status, 201, r.text);
        const ride = r.body.data.ride;
        assert.equal(ride.status, 'scheduled'); assert.equal(ride.liveStatus, 'scheduled');
        assert.equal(new Date(ride.scheduledFor).getTime(), clock.now() + 3 * HOUR);
        assert.equal((await offersOf(ride.id)).length, 0, 'no driver is asked yet');
        const doc = await TaxiRide.findById(ride.id).lean();
        assert.equal(doc.activeKey, undefined, 'a scheduled ride does not hold the live-ride slot');
        const now = await book(p); assert.equal(now.status, 201, 'a ride for now is still allowed'); assert.equal(now.body.data.ride.status, 'searching');
        const mine = await app.call('GET', '/taxi/rides?category=scheduled', { token: p.token });
        assert.equal(mine.status, 200, mine.text);
        assert.deepEqual(mine.body.data.results.map((x) => x.id), [ride.id]);
        const active = await app.call('GET', '/taxi/rides/active', { token: p.token });
        assert.notEqual(active.body.data?.id, ride.id, 'the scheduled ride is not the "current" ride');
    });

    test('a passenger who is on a ride right now can still book one for later', async () => {
        const p = await makePassenger();
        const now = await book(p); assert.equal(now.status, 201, now.text);
        const later = await book(p, { scheduledAt: inHours(3) });
        assert.equal(later.status, 201, later.text); assert.equal(later.body.data.ride.status, 'scheduled');
        const second = await book(p); assert.equal(second.status, 409, 'a second ride for now is still refused');
    });

    test('a pickup time too soon, too far or not a time is refused', async () => {
        const p = await makePassenger();
        for (const bad of [new Date(clock.now() + 10 * MIN).toISOString(), new Date(clock.now() + 9 * 24 * HOUR).toISOString(), 'tomorrow-ish']) {
            const r = await book(p, { scheduledAt: bad });
            assert.equal(r.status, 400, `${bad}: ${r.text}`);
        }
        assert.equal(await TaxiRide.countDocuments({}), 0);
    });

    test('at most five scheduled rides at a time', async () => {
        const p = await makePassenger();
        for (let i = 0; i < 5; i += 1) assert.equal((await book(p, { scheduledAt: inHours(2 + i) })).status, 201);
        const sixth = await book(p, { scheduledAt: inHours(10) });
        assert.equal(sixth.status, 409, sixth.text);
    });

    test('cancelling a scheduled ride is free and final', async () => {
        const p = await makePassenger();
        const ride = (await book(p, { scheduledAt: inHours(2) })).body.data.ride;
        const c = await app.call('PATCH', `/taxi/rides/${ride.id}/cancel`, { token: p.token, body: { reason: 'Plan changed' } });
        assert.equal(c.status, 200, c.text);
        assert.equal(c.body.data.ride.status, 'cancelled');
        assert.equal(await TaxiCancellationDue.countDocuments({}), 0, 'nothing is owed');
        await engine.dispatch.sweep(); clock.advance(3 * HOUR); await engine.dispatch.sweep();
        assert.equal((await TaxiRide.findById(ride.id).lean()).liveStatus, 'cancelled', 'a cancelled ride is never started later');
    });

    test('shortly before the time the sweep starts the search, once, and a driver is offered the ride', async () => {
        const p = await makePassenger(); const d = await makeDriver({ world, clock });
        const ride = (await book(p, { scheduledAt: inHours(2) })).body.data.ride;
        await engine.dispatch.sweep();
        assert.equal((await TaxiRide.findById(ride.id).lean()).liveStatus, 'scheduled', 'two hours ahead: nothing happens');
        clock.advance(2 * HOUR - 5 * MIN);
        await TaxiDriver.updateOne({ _id: d.id }, { $set: { lastLocationAt: clock.date() } });
        const s = await engine.dispatch.sweep();
        assert.equal(s.scheduledReleased, 1);
        const live = await TaxiRide.findById(ride.id).lean();
        assert.equal(live.liveStatus, 'searching'); assert.equal(live.activeKey, String(p.id), 'it now holds the live-ride slot');
        const offers = await offersOf(ride.id);
        assert.equal(offers.length, 1); assert.equal(String(offers[0].driverId), String(d.id));
        const again = await engine.dispatch.sweep(); assert.equal(again.scheduledReleased, 0, 'released once');
        assert.deepEqual(live.statusHistory.map((h) => h.to), ['scheduled', 'searching']);
    });

    test('a passenger still on another ride when the time comes: the scheduled ride waits, then is given up with nothing charged', async () => {
        const p = await makePassenger(); await makeDriver({ world, clock });
        const scheduled = (await book(p, { scheduledAt: inHours(1) })).body.data.ride;
        const now = (await book(p)).body.data.ride; // a live ride holds the slot
        await TaxiRide.updateOne({ _id: now.id }, { $set: { liveStatus: 'accepted', status: 'accepted', driverId: (await TaxiDriver.findOne({}).lean())._id } }); // accepted: it stays on for hours
        clock.advance(HOUR - 5 * MIN);
        let s = await engine.dispatch.sweep();
        assert.equal(s.scheduledReleased, 0);
        assert.equal((await TaxiRide.findById(scheduled.id).lean()).liveStatus, 'scheduled', 'it waits');
        clock.advance(30 * MIN);
        await engine.dispatch.sweep();
        const gone = await TaxiRide.findById(scheduled.id).lean();
        assert.equal(gone.liveStatus, 'cancelled'); assert.equal(gone.cancelled_by, 'system'); assert.equal(gone.cancellation_reason, 'scheduled_ride_missed');
        assert.equal((await TaxiRide.findById(now.id).lean()).liveStatus, 'accepted', 'the ride that was on is not touched');
    });
});
