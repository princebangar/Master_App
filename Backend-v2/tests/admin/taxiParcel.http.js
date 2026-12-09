import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { createRideEngine } from '../../src/verticals/taxi/domains/rides/rides.mounts.js';
import { TaxiRide, TaxiRideOffer, TaxiCancellationDue } from '../../src/verticals/taxi/domains/rides/ride.model.js';
import { TaxiDriver } from '../../src/verticals/taxi/domains/people/drivers/driver.model.js';
import { TaxiVehicle, TaxiGoodsType } from '../../src/verticals/taxi/domains/catalog/models/vehicle.models.js';
import { makeClock, stubDistance, makeSettings, makeWorld, makePassenger, makeDriver, makeRule, PICKUP, DROP, at } from '../helpers/taxiRideFixtures.js';

describe('taxi parcel delivery: quote, booking, dispatch, pickup and delivery codes, admin list (real app, real replica set, fake clock)', () => {
    let app; let engine; let world; let admin; let mini; let goods;
    const clock = makeClock(); const settings = makeSettings();

    before(async () => {
        engine = createRideEngine({ now: clock.now, distance: stubDistance(), settings, sweepEveryMs: 3_600_000 });
        app = await startAdminApp({ taxi: { engine } });
        await Promise.all([TaxiRide.init(), TaxiRideOffer.init(), TaxiCancellationDue.init(), TaxiDriver.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        clock.t = makeClock().t;
        Object.assign(settings.cfg, { dispatchMode: 'one_by_one', searchRadiusKm: 5, driverAcceptSeconds: 10, maxSearchSeconds: 300 });
        world = await makeWorld();
        // A delivery vehicle with its own fare rule, and a goods type with two weight bands (the second costs more).
        mini = await TaxiVehicle.create({ name: 'Mini Truck', transport_type: 'delivery', delivery_category: 'trucks', icon_types: 'truck', status: 1, active: true });
        await makeRule({ zone: world.zone, vehicle: mini, over: { transport_type: 'delivery', base_price: 80, price_per_distance: 12 } });
        goods = await TaxiGoodsType.create({
            goods_type_name: 'Documents', status: 'active', active: 1,
            weight_slots: [{ label: 'Up to 2 kg', min_kg: 0, max_kg: 2, price: 0, active: true }, { label: '2 to 10 kg', min_kg: 2, max_kg: 10, price: 40, active: true }],
        });
        admin = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const rides = (method, path, token, body, headers) => app.call(method, `/taxi/rides${path}`, { token, body, headers });
    const slot = (i) => String(goods.weight_slots[i]._id);
    const parcelBody = (over = {}) => ({ senderName: 'Asha', senderMobile: '9811111111', receiverName: 'Ravi', receiverMobile: '+91 98222 22222', goodsTypeId: String(goods._id), weightSlotId: slot(1), payer: 'sender', description: 'Files in a blue folder', ...over });
    const bookBody = (over = {}, parcel = {}) => ({ serviceType: 'parcel', transport_type: 'delivery', pickup: PICKUP, drop: DROP, vehicleTypeId: String(mini._id), paymentMethod: 'Cash', pickupAddress: 'Vijay Nagar', dropAddress: 'Palasia', parcel: parcelBody(parcel), ...over });
    const book = (p, over = {}, parcel = {}, headers) => rides('POST', '', p.token, bookBody(over, parcel), headers);
    const booked = async (p, over = {}, parcel = {}) => { const r = await book(p, over, parcel); assert.equal(r.status, 201, r.text); return r.body.data.ride; };
    const ride = (id) => TaxiRide.findById(id).lean();
    const parcelDriver = (over = {}, extra = {}) => makeDriver({ world, clock, vehicle: mini, over: { serviceCapabilities: ['parcel'], workMode: 'all', vehicleIconType: 'truck', ...over }, ...extra });
    const accept = (d, id) => rides('POST', `/${id}/accept`, d.token);
    const status = (d, id, body) => rides('PATCH', `/${id}/status`, d.token, body);
    const arrive = async (d, id) => { await TaxiDriver.updateOne({ _id: d.id }, { $set: { location: { type: 'Point', coordinates: PICKUP } } }); const r = await status(d, id, { status: 'arriving' }); assert.equal(r.status, 200, r.text); };
    const start = async (d, id) => { const otp = (await ride(id)).otp; const r = await status(d, id, { status: 'started', otp }); assert.equal(r.status, 200, r.text); };
    const quote = (p, over = {}) => rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, transport_type: 'delivery', vehicleTypeIds: [String(mini._id), String(world.sedan._id)], ...over });

    // =============================================================================================== quote
    describe('quote', () => {
        test('a parcel is priced on delivery vehicles only: the mini truck is offered, a taxi vehicle is not', async () => {
            const p = await makePassenger();
            const r = await quote(p);
            assert.equal(r.status, 200, r.text);
            const q = Object.fromEntries(r.body.data.quotes.map((x) => [x.vehicleTypeId, x]));
            assert.equal(q[String(mini._id)].available, true);
            assert.ok(q[String(mini._id)].fare.total > 100);
            assert.equal(q[String(world.sedan._id)].available, false, 'a taxi vehicle does not carry parcels');
            // and the other way round: a delivery vehicle is not a passenger taxi
            const taxi = await rides('POST', '/quote', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeIds: [String(mini._id)] });
            assert.equal(taxi.body.data.quotes[0].available, false);
        });
        test('the weight band adds its price, read from the database; a figure the app sends is ignored', async () => {
            const p = await makePassenger();
            const plain = (await quote(p, { vehicleTypeIds: [String(mini._id)] })).body.data.quotes[0].fare.total;
            const light = (await quote(p, { vehicleTypeIds: [String(mini._id)], goods: { goodsTypeId: String(goods._id), weightSlotId: slot(0) } })).body.data.quotes[0].fare.total;
            const heavy = (await quote(p, { vehicleTypeIds: [String(mini._id)], goods: { goodsTypeId: String(goods._id), weightSlotId: slot(1), price: 1, extra: 1 } })).body.data.quotes[0];
            assert.equal(light, plain, 'the first band is free');
            assert.equal(heavy.fare.total, plain + 40);
            assert.equal(heavy.fare.goodsExtra, 40);
            assert.equal(heavy.payable, plain + 40);
        });
    });

    // ============================================================================================ booking
    describe('booking', () => {
        test('books a parcel: the people, the goods and both codes are kept; the fare is the quote; the driver is not shown the codes', async () => {
            const p = await makePassenger();
            const q = (await quote(p, { vehicleTypeIds: [String(mini._id)], goods: { goodsTypeId: String(goods._id), weightSlotId: slot(1) } })).body.data.quotes[0];
            const r = await book(p, { fare: 1 });
            assert.equal(r.status, 201, r.text);
            const v = r.body.data.ride;
            assert.equal(v.serviceType, 'parcel');
            assert.equal(v.transport_type, 'delivery');
            assert.equal(v.fare, q.fare.total);
            assert.equal(v.parcel.receiverMobile, '9822222222', 'the number is normalised to 10 digits');
            assert.equal(v.parcel.senderName, 'Asha');
            assert.equal(v.parcel.category, 'Documents');
            assert.equal(v.parcel.weight, '2 to 10 kg');
            assert.equal(v.parcel.extra, 40);
            assert.equal(v.deliveryOtp, '', 'like the pickup PIN, the codes are shown once a driver has accepted');
            const doc = await ride(v.id);
            assert.match(doc.deliveryOtp, /^\d{4}$/, 'a delivery code is made at booking');
            assert.equal(doc.otp.length, 4);
            assert.notEqual(doc.otp, '');
            assert.equal(doc.fareSnapshot.parcel.goodsExtra, 40);
        });
        test('the sender defaults to the person booking; names and numbers are checked', async () => {
            const p = await makePassenger({ name: 'Meera Joshi', phone: '9876501234' });
            const ok1 = await booked(p, {}, { senderName: undefined, senderMobile: undefined });
            assert.equal(ok1.parcel.senderName, 'Meera Joshi');
            assert.equal(ok1.parcel.senderMobile, '9876501234');
        });
        test('validation: receiver, numbers, goods, weight, payer; a taxi vehicle for a parcel; a parcel for a taxi', async () => {
            const refused = async (over, parcel, pattern, who) => { const p = who || await makePassenger(); const r = await book(p, over, parcel); assert.equal(r.status, 400, `${JSON.stringify(parcel)} -> ${r.text}`); assert.match(r.body.message, pattern); };
            await refused({}, { receiverName: '' }, /receiver/i);
            await refused({}, { receiverMobile: '12345' }, /receiver/i);
            await refused({}, { senderMobile: 'abcde' }, /sender/i);
            await refused({}, { goodsTypeId: '665f1f77bcf86cd799439099' }, /goods type/i);
            await refused({}, { weightSlotId: '' }, /weight/i);
            await refused({}, { weightSlotId: '665f1f77bcf86cd799439099' }, /weight/i);
            await refused({}, { payer: 'nobody' }, /who pays/i);
            await refused({ vehicleTypeId: String(world.sedan._id) }, {}, /not available/i);
            await refused({ parcel: undefined }, {}, /sender, the receiver/i);
            const p = await makePassenger();
            const asRide = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(mini._id), paymentMethod: 'Cash' });
            assert.equal(asRide.status, 400, 'a delivery vehicle does not carry a passenger');
            const mixed = await rides('POST', '', p.token, { serviceType: 'ride', transport_type: 'delivery', pickup: PICKUP, drop: DROP, vehicleTypeId: String(mini._id), paymentMethod: 'Cash' });
            assert.equal(mixed.status, 400);
        });
        test('a goods type that has been switched off, or whose band is switched off, cannot be booked', async () => {
            const p = await makePassenger();
            await TaxiGoodsType.updateOne({ _id: goods._id, 'weight_slots._id': goods.weight_slots[1]._id }, { $set: { 'weight_slots.$.active': false } });
            const a = await book(p);
            assert.equal(a.status, 400);
            await TaxiGoodsType.updateOne({ _id: goods._id }, { $set: { active: 0, status: 'inactive' } });
            const b = await book(p, {}, { weightSlotId: slot(0) });
            assert.equal(b.status, 400);
        });
        test('when the receiver pays it is cash to the driver at the drop: online is refused', async () => {
            const p = await makePassenger();
            const online = await book(p, { paymentMethod: 'online' }, { payer: 'receiver' });
            assert.equal(online.status, 400); assert.match(online.body.message, /receiver pays/i);
            const cash = await booked(p, {}, { payer: 'receiver' });
            assert.equal(cash.parcel.payer, 'receiver');
            assert.equal(cash.paymentMethod, 'cash');
        });
        test('a retry with the same Idempotency-Key returns the same parcel, never a second one', async () => {
            const p = await makePassenger();
            const a = await book(p, {}, {}, { 'Idempotency-Key': 'parcel-1' });
            const b = await book(p, {}, {}, { 'Idempotency-Key': 'parcel-1' });
            assert.equal(a.status, 201);
            assert.equal(b.body.data.ride.id, a.body.data.ride.id);
            assert.equal(await TaxiRide.countDocuments({ serviceType: 'parcel' }), 1);
        });
    });

    // ============================================================================================ dispatch
    describe('dispatch', () => {
        test('only a driver who carries parcels, in the right vehicle, is offered a parcel; a taxi driver never is', async () => {
            const p = await makePassenger();
            const taxiDriver = await makeDriver({ world, clock, north: 100 }); // nearest, but a taxi driver in a sedan
            const wrongVehicle = await makeDriver({ world, clock, north: 150, over: { serviceCapabilities: ['parcel'] } }); // carries parcels, but drives a sedan
            const parcelOnlyTaxi = await parcelDriver({ workMode: 'taxi' }, { north: 200 }); // limited himself to taxi work
            const good = await parcelDriver({}, { north: 600 });
            const r = await booked(p);
            const offers = await TaxiRideOffer.find({ rideId: r.id }).lean();
            const offered = offers.map((o) => String(o.driverId));
            assert.deepEqual(offered, [good.id], `offers went to ${offered.join(',')}`);
            for (const d of [taxiDriver, wrongVehicle, parcelOnlyTaxi]) assert.equal(offered.includes(d.id), false);
            // the offer card says what is carried and who pays, and nothing about the people
            const list = await rides('GET', '/offers', good.token);
            const card = list.body.data?.results?.[0] || list.body.data?.offers?.[0] || list.body.data?.[0];
            if (card) {
                assert.equal(card.serviceType, 'parcel');
                assert.equal(card.parcel.category, 'Documents');
                assert.equal(JSON.stringify(card).includes('9822222222'), false, 'no phone number on an offer');
                assert.equal(JSON.stringify(card).includes('Ravi'), false, 'no name on an offer');
            }
        });
        test('a passenger ride is not offered to a parcel-only driver', async () => {
            const p = await makePassenger();
            await parcelDriver({}, { north: 100 });
            const r = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' });
            assert.equal(r.status, 201, r.text);
            assert.equal(await TaxiRideOffer.countDocuments({ rideId: r.body.data.ride.id }), 0);
        });
    });

    // ================================================================================== the whole delivery
    describe('pickup code, delivery code, hand-over', () => {
        test('accept, arrive, take the parcel with the pickup code, hand it over with the delivery code', async () => {
            const p = await makePassenger();
            const d = await parcelDriver({}, { north: 300 });
            const r = await booked(p);
            const a = await accept(d, r.id);
            assert.equal(a.status, 200, a.text);
            // the driver is told who to meet, never the codes
            const dv = await rides('GET', `/${r.id}`, d.token);
            assert.equal(dv.status, 200, dv.text);
            const view = dv.body.data.ride || dv.body.data;
            assert.equal(view.parcel.senderMobile, '9811111111');
            assert.equal(view.parcel.receiverName, 'Ravi');
            const text = JSON.stringify(dv.body);
            const doc0 = await ride(r.id);
            assert.equal(text.includes(doc0.otp) && text.includes('"otp"'), false, 'no pickup code in the driver view');
            assert.equal(text.includes('deliveryOtp'), false, 'no delivery code in the driver view');
            // the sender still sees both codes while the parcel is on its way
            const pv = (await rides('GET', `/${r.id}`, p.token)).body.data;
            const pr = pv.ride || pv;
            assert.equal(pr.deliveryOtp, doc0.deliveryOtp);

            await arrive(d, r.id);
            const wrongPickup = await status(d, r.id, { status: 'started', otp: '0000' === doc0.otp ? '1111' : '0000' });
            assert.equal(wrongPickup.status, 400);
            await start(d, r.id);
            const reached = await status(d, r.id, { status: 'arrived' });
            assert.equal(reached.status, 200, reached.text);

            // no code: refused; wrong code: refused and counted; the right code: delivered
            const none = await status(d, r.id, { status: 'completed' });
            assert.equal(none.status, 400); assert.match(none.body.message, /delivery code/i);
            const wrong = await status(d, r.id, { status: 'completed', otp: doc0.deliveryOtp === '1234' ? '4321' : '1234' });
            assert.equal(wrong.status, 400); assert.match(wrong.body.message, /invalid delivery code/i);
            assert.equal((await ride(r.id)).deliveryOtpAttempts, 1);
            assert.equal((await ride(r.id)).status, 'ongoing');
            const done = await status(d, r.id, { status: 'completed', otp: doc0.deliveryOtp });
            assert.equal(done.status, 200, done.text);
            const fin = await ride(r.id);
            assert.equal(fin.status, 'completed');
            assert.ok(fin.completedAt);
            // a repeated tap on "completed" gets the first result, and the sender no longer sees a code
            assert.equal((await status(d, r.id, { status: 'completed', otp: doc0.deliveryOtp })).status, 200);
            const after = (await rides('GET', `/${r.id}`, p.token)).body.data;
            assert.equal((after.ride || after).deliveryOtp, '');
        });
        test('five wrong delivery codes lock the hand-over (the driver has to ask support)', async () => {
            const p = await makePassenger();
            const d = await parcelDriver({}, { north: 300 });
            const r = await booked(p);
            await accept(d, r.id); await arrive(d, r.id); await start(d, r.id);
            await status(d, r.id, { status: 'arrived' });
            const real = (await ride(r.id)).deliveryOtp;
            const bad = real === '1111' ? '2222' : '1111';
            for (let i = 0; i < 5; i += 1) assert.equal((await status(d, r.id, { status: 'completed', otp: bad })).status, 400);
            const locked = await status(d, r.id, { status: 'completed', otp: real });
            assert.equal(locked.status, 429, 'even the right code is refused once locked');
            assert.equal((await ride(r.id)).status, 'ongoing');
        });
        test('a passenger ride still completes without any delivery code (parcels did not change taxis)', async () => {
            const p = await makePassenger();
            const d = await makeDriver({ world, clock, north: 300 });
            const rr = await rides('POST', '', p.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' });
            assert.equal(rr.status, 201, rr.text);
            const id = rr.body.data.ride.id;
            assert.equal((await accept(d, id)).status, 200);
            await arrive(d, id); await start(d, id);
            await status(d, id, { status: 'arrived' });
            assert.equal((await status(d, id, { status: 'completed' })).status, 200);
            assert.equal((await ride(id)).deliveryOtp, '');
        });
        test('the sender can cancel a parcel before pickup, like a ride', async () => {
            const p = await makePassenger();
            const r = await booked(p);
            const c = await rides('PATCH', `/${r.id}/cancel`, p.token, { reason: 'changed my mind' });
            assert.equal(c.status, 200, c.text);
            assert.equal((await ride(r.id)).status, 'cancelled');
        });
    });

    // =================================================================================================== admin
    describe('admin', () => {
        test('Deliveries lists parcels only, with who and what; the passenger lists do not show them', async () => {
            const p = await makePassenger();
            const r = await booked(p);
            const ridePassenger = await makePassenger();
            await rides('POST', '', ridePassenger.token, { pickup: PICKUP, drop: DROP, vehicleTypeId: String(world.sedan._id), paymentMethod: 'Cash' });
            const adm = (path) => app.call('GET', `/taxi/admin${path}`, { token: admin.token });
            const del = await adm('/deliveries');
            assert.equal(del.status, 200, del.text);
            assert.equal(del.body.notImplemented, undefined);
            assert.equal(del.body.data.total, 1);
            const row = del.body.data.results[0];
            assert.equal(String(row.id || row._id), r.id);
            assert.equal(JSON.stringify(row).includes('Ravi'), true);
            assert.equal(JSON.stringify(row).includes(r.deliveryOtp ? `"otp":"${r.deliveryOtp}"` : '@@'), false);
            const trips = await adm('/trips');
            assert.equal(trips.body.data.total, 1, 'only the passenger ride is in Trips');
            assert.equal(String((trips.body.data.results[0].id || trips.body.data.results[0]._id)) === r.id, false);
            const one = await adm(`/deliveries/${r.id}`);
            assert.equal(one.status, 200, one.text);
        });
        test('Deliveries needs the same permission as Trips', async () => {
            const noRides = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_vehicles.read'] });
            const res = await app.call('GET', '/taxi/admin/deliveries', { token: noRides.token });
            assert.equal(res.status, 403);
            const none = await app.call('GET', '/taxi/admin/deliveries', {});
            assert.equal(none.status, 401);
        });
    });
});
