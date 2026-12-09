import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { signOfferPass } from '../../src/verticals/taxi/domains/rides/offerToken.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, PICKUP, DROP } from '../helpers/taxiRideFixtures.js';

describe('refusing an offer from the driver app\'s request card with the app closed (no sign-in, a signed pass)', () => {
    let app; let engine; let world;
    const clock = makeClock(); const settings = makeSettings();
    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); clock.t = makeClock().t; world = await makeWorld(); });

    const book = async (p) => {
        const r = await app.call('POST', '/taxi/rides', { token: p.token, body: { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash', pickupAddress: 'A', dropAddress: 'B' } });
        assert.equal(r.status, 201, r.text); return r.body.data.ride;
    };
    const refuse = (pass) => app.call('POST', '/taxi/rides/offers/refuse', { body: { pass } });
    const openOffers = (rideId, driverId) => TaxiRideOffer.countDocuments({ rideId, driverId, status: 'offered' });

    test('a genuine pass refuses that driver\'s open offer once, with no token; a second use changes nothing', async () => {
        const p = await makePassenger(); const d = await makeDriver({ world, clock });
        const ride = await book(p);
        assert.equal(await openOffers(ride.id, d.id), 1);
        const pass = signOfferPass({ rideId: ride.id, driverId: d.id, expiresAt: Date.now() + 20_000 });
        const a = await refuse(pass); assert.equal(a.status, 200, a.text);
        assert.equal(await openOffers(ride.id, d.id), 0);
        assert.equal((await TaxiRideOffer.findOne({ rideId: ride.id, driverId: d.id }).sort({ createdAt: -1 }).lean()).status, 'rejected');
        const b = await refuse(pass); assert.equal(b.status, 200, 'a stale card is not an error');
        assert.equal((await TaxiRide.findById(ride.id).lean()).status, 'searching', 'the ride itself goes on searching');
    });

    test('no pass, a forged pass, a pass for another driver\'s offer, and an expired pass all refuse nothing', async () => {
        const p = await makePassenger(); const d1 = await makeDriver({ world, clock }); const d2 = await makeDriver({ world, clock, north: 600 });
        const ride = await book(p);
        assert.equal((await app.call('POST', '/taxi/rides/offers/refuse', { body: {} })).status, 400);
        const good = signOfferPass({ rideId: ride.id, driverId: d1.id, expiresAt: Date.now() + 20_000 });
        assert.equal((await refuse(`${good.slice(0, -3)}abc`)).status, 400);
        assert.equal((await refuse(signOfferPass({ rideId: ride.id, driverId: d1.id, expiresAt: Date.now() - 120_000 }))).status, 400);
        // a pass is bound to its driver: d2's pass never touches d1's offer
        await refuse(signOfferPass({ rideId: ride.id, driverId: d2.id, expiresAt: Date.now() + 20_000 }));
        assert.equal(await openOffers(ride.id, d1.id), 1);
    });
});
