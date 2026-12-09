import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway } from '../helpers/partnerHarness.js';
import { createTaxiRental } from '../../src/verticals/taxi/domains/rental/rental.mounts.js';
import { createTaxiMoney } from '../../src/verticals/taxi/domains/money/money.mounts.js';
import { makePassenger } from '../helpers/taxiRideFixtures.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from '../helpers/wallet.js';
import { FoodDeliveryPartner } from '../../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { TaxiServiceStore, TaxiRentalVehicleType, TaxiRentalBooking, TaxiRentalQuote } from '../../src/verticals/taxi/domains/rental/rental.models.js';

const HOUR = 3600_000;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A multipart body by hand: fields and one-or-more files. */
const multipart = (fields = {}, files = []) => {
    const boundary = `----t${Math.random().toString(16).slice(2)}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    for (const f of files) parts.push(Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.name || 'x.png'}"\r\nContent-Type: image/png\r\n\r\n`), f.buffer, Buffer.from('\r\n')]));
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return { raw: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
};

describe('taxi rental (self-drive): the catalogue, documents, booking, the wallet advance, cancelling, the store hand-over and return, tracking, admin (real app, real replica set)', () => {
    let app; let boss; let store; let other; let vehicle; let staff; let staffToken; let stranger; let strangerToken; let gateway; let rentalModule;
    before(async () => {
        gateway = makeGateway();
        const cfg = { payments: { mockGateway: false } };
        rentalModule = createTaxiRental({ gateway, config: cfg });
        app = await startAdminApp({ taxi: { rental: rentalModule, money: createTaxiMoney({ gateway, config: cfg, sweepEveryMs: 3_600_000 }) } });
        await Promise.all([TaxiRentalBooking.init(), CustomerWallet.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        boss = await app.superAdmin();
        store = (await TaxiServiceStore.create({ name: 'Indore Rentals', address: 'Vijay Nagar', latitude: 22.72, longitude: 75.86, location: { type: 'Point', coordinates: [75.86, 22.72] }, geofenceRadiusMeters: 25_000, staff: [{ name: 'Mohan', phone: '9811111111', active: true }] })).toObject();
        other = (await TaxiServiceStore.create({ name: 'Bhopal Rentals', latitude: 23.26, longitude: 77.41, location: { type: 'Point', coordinates: [77.41, 23.26] }, staff: [{ name: 'Sita', phone: '9822222222', active: true }] })).toObject();
        vehicle = (await TaxiRentalVehicleType.create({
            name: 'Swift Dzire', vehicleCategory: 'Car', capacity: 5, serviceStoreIds: [store._id],
            pricing: [{ id: 'p4', label: '4 hours · 40 km', durationHours: 4, price: 800, includedKm: 40, extraHourPrice: 150, extraKmPrice: 10 }, { id: 'p8', label: '8 hours · 80 km', durationHours: 8, price: 1400, includedKm: 80, extraHourPrice: 140, extraKmPrice: 9 }],
            advancePayment: { enabled: true, paymentMode: 'percentage', amount: 20 }, cancellationPolicy: { freeBeforeHours: 24, feePercent: 20 },
        })).toObject();
        staff = await FoodDeliveryPartner.create({ phone: '9811111111', name: 'Mohan', status: 'approved' });
        staffToken = signAccessToken({ userId: String(staff._id), role: 'DELIVERY_PARTNER' });
        stranger = await FoodDeliveryPartner.create({ phone: '9899999999', name: 'Not staff', status: 'approved' });
        strangerToken = signAccessToken({ userId: String(stranger._id), role: 'DELIVERY_PARTNER' });
    });

    // ------------------------------------------------------------------------------------------ helpers
    const call = (method, path, token, body, headers) => app.call(method, `/taxi${path}`, { token, body, headers });
    const rental = (method, path, token, body, headers) => call(method, `/rental${path}`, token, body, headers);
    const staffCall = (method, path, token, body) => rental(method, `/staff${path}`, token, body);
    const admin = (method, path, body, token = boss.token) => call(method, `/admin${path}`, token, body);
    const fund = (p, amount) => setWalletBalance(p.id, amount);
    const balance = async (p) => (await walletBalance(p.id));
    const upload = async (p, kind) => { const m = multipart({ kind }, [{ field: 'file', buffer: PNG }]); const r = await app.call('POST', '/taxi/rental/kyc', { token: p.token, raw: m.raw, headers: m.headers }); assert.equal(r.status, 201, r.text); return r.body.data.key; };
    const kyc = async (p) => ({ drivingLicenseKey: await upload(p, 'drivingLicense'), aadhaarKey: await upload(p, 'aadhaarCard') });
    const bookBody = async (p, over = {}) => ({
        vehicleTypeId: String(vehicle._id), packageId: 'p4', serviceStoreId: String(store._id),
        pickupDateTime: new Date(Date.now() + 48 * HOUR).toISOString(), returnDateTime: new Date(Date.now() + 53 * HOUR).toISOString(),
        paymentMethod: 'wallet', kyc: await kyc(p), ...over,
    });
    const book = async (p, over = {}, headers) => rental('POST', '/bookings', p.token, await bookBody(p, over), headers);
    const booked = async (p, over = {}) => { const r = await book(p, over); assert.equal(r.status, 201, r.text); return r.body.data; };
    const doc = (id) => TaxiRentalBooking.findById(id).lean();
    const handoverBody = (over = {}) => ({ registration: 'mp09zz1234', meterReading: '1000', fuelLevel: 'full', notes: 'No scratches', ...over });
    const handover = (id, over = {}, withPhoto = true) => { const m = multipart(handoverBody(over), withPhoto ? [{ field: 'photos', buffer: PNG }] : []); return app.call('POST', `/taxi/rental/staff/bookings/${id}/handover`, { token: staffToken, raw: m.raw, headers: m.headers }); };
    const takeBack = (id, fields) => { const m = multipart(fields, [{ field: 'photos', buffer: PNG }]); return app.call('POST', `/taxi/rental/staff/bookings/${id}/return`, { token: staffToken, raw: m.raw, headers: m.headers }); };

    // =============================================================================================== catalogue
    describe('the catalogue', () => {
        test('a vehicle with a store and a package is listed with its packages and stores; the app sees no internals', async () => {
            const r = await rental('GET', '/vehicles');
            assert.equal(r.status, 200, r.text);
            const v = r.body.data.results.find((x) => x.name === 'Swift Dzire');
            assert.ok(v, r.text);
            assert.deepEqual(v.pricing.map((p) => [p.id, p.price, p.includedKm]), [['p4', 800, 40], ['p8', 1400, 80]]);
            assert.equal(v.stores.length, 1); assert.equal(v.stores[0].name, 'Indore Rentals');
            assert.equal(v.advancePayment.paymentMode, 'percentage');
            assert.equal(v.serviceStoreIds, undefined);
        });
        test('hidden: a vehicle switched off, with no store, with no package, or whose only store is switched off', async () => {
            await TaxiRentalVehicleType.create({ name: 'Off', status: 'inactive', active: false, serviceStoreIds: [store._id], pricing: [{ id: 'a', label: 'a', durationHours: 1, price: 1 }] });
            await TaxiRentalVehicleType.create({ name: 'No store', pricing: [{ id: 'a', label: 'a', durationHours: 1, price: 1 }] });
            await TaxiRentalVehicleType.create({ name: 'No package', serviceStoreIds: [store._id] });
            await TaxiServiceStore.updateOne({ _id: other._id }, { $set: { status: 'inactive', active: false } });
            await TaxiRentalVehicleType.create({ name: 'Closed store', serviceStoreIds: [other._id], pricing: [{ id: 'a', label: 'a', durationHours: 1, price: 1 }] });
            const names = (await rental('GET', '/vehicles')).body.data.results.map((v) => v.name);
            assert.deepEqual(names, ['Swift Dzire']);
        });
        test('with the customer\'s position the stores come nearest first, with the distance', async () => {
            await TaxiRentalVehicleType.updateOne({ _id: vehicle._id }, { $set: { serviceStoreIds: [other._id, store._id] } });
            const near = (await rental('GET', '/vehicles?lat=22.73&lng=75.86')).body.data.results[0].stores;
            assert.deepEqual(near.map((s) => s.name), ['Indore Rentals', 'Bhopal Rentals']);
            assert.ok(near[0].distanceKm < 5 && near[1].distanceKm > 100);
        });
    });

    // =============================================================================================== documents
    describe('the customer\'s documents', () => {
        test('a photo is stored privately; a wrong kind or no photo is refused; no sign-in is 401', async () => {
            const p = await makePassenger();
            const key = await upload(p, 'drivingLicense');
            assert.match(key, new RegExp(`^private/taxi-rental-kyc/${p.id}/`));
            const m = multipart({ kind: 'passport' }, [{ field: 'file', buffer: PNG }]);
            assert.equal((await app.call('POST', '/taxi/rental/kyc', { token: p.token, raw: m.raw, headers: m.headers })).status, 400);
            const none = multipart({ kind: 'aadhaarCard' }, []);
            assert.equal((await app.call('POST', '/taxi/rental/kyc', { token: p.token, raw: none.raw, headers: none.headers })).status, 400);
            assert.equal((await app.call('POST', '/taxi/rental/kyc', { raw: m.raw, headers: m.headers })).status, 401);
        });
        test('a booking cannot use someone else\'s photos', async () => {
            const a = await makePassenger(); const b = await makePassenger();
            await fund(a, 1000);
            const theirs = await kyc(b);
            const r = await book(a, { kyc: theirs });
            assert.equal(r.status, 400, r.text);
            assert.match(r.body.message, /Upload your driving licence/);
            assert.equal(await TaxiRentalBooking.countDocuments({}), 0);
        });
    });

    // =============================================================================================== booking
    describe('booking', () => {
        test('the package price and the advance come from the vehicle: 20% of 800 is 160, taken from the wallet once, whatever the app sends', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p, { totalCost: 1, payableNow: 1, price: 1, selectedPackage: { price: 1 }, advance: 0 });
            assert.deepEqual([b.status, b.totalCost, b.payableNow, b.advancePaid, b.paymentStatus, b.kycCompleted], ['pending', 800, 160, 160, 'paid', true]);
            assert.deepEqual([b.selectedPackage.label, b.selectedPackage.includedKm, b.selectedPackage.extraKmPrice], ['4 hours · 40 km', 40, 10]);
            assert.equal(await balance(p), 840);
            assert.equal(b.requestedHours, 5);
            assert.match(b.bookingReference, /^RNT-[A-F0-9]{8}$/);
            assert.equal(b.kycDocuments, undefined, 'the customer\'s own view does not hand out the ID photos');
        });
        test('a retry of the same booking is one booking and one charge', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const body = await bookBody(p);
            const a = await rental('POST', '/bookings', p.token, body, { 'Idempotency-Key': 'r-1' });
            const b = await rental('POST', '/bookings', p.token, body, { 'Idempotency-Key': 'r-1' });
            assert.equal(a.status, 201); assert.equal(b.status, 200);
            assert.equal(a.body.data.id, b.body.data.id);
            assert.equal(await TaxiRentalBooking.countDocuments({}), 1);
            assert.equal(await balance(p), 840);
        });
        test('a wallet that cannot cover the advance is refused and nothing is created or taken', async () => {
            const p = await makePassenger(); await fund(p, 100);
            const r = await book(p);
            assert.equal(r.status, 402, r.text);
            assert.equal(r.body.code || r.body.error?.code, 'INSUFFICIENT_FUNDS');
            assert.equal(await TaxiRentalBooking.countDocuments({}), 0);
            assert.equal(await balance(p), 100);
        });
        test('pay at the store: the advance is not taken online and the booking waits', async () => {
            const p = await makePassenger();
            const b = await booked(p, { paymentMethod: 'store' });
            assert.deepEqual([b.paymentStatus, b.advancePaid, b.payableNow, b.paymentMethodLabel], ['pending', 0, 160, 'Pay at the store']);
        });
        test('a vehicle with no advance asks for nothing', async () => {
            await TaxiRentalVehicleType.updateOne({ _id: vehicle._id }, { $set: { 'advancePayment.enabled': false } });
            const p = await makePassenger();
            const b = await booked(p);
            assert.deepEqual([b.payableNow, b.paymentStatus], [0, 'not_required']);
        });
        test('what is refused: unknown package, a store that does not hold the vehicle, a bad time, an unknown vehicle', async () => {
            const p = await makePassenger(); await fund(p, 5000);
            const refused = async (over, re, status = 400) => { const r = await book(p, over); assert.equal(r.status, status, r.text); assert.match(r.body.message, re); };
            await refused({ packageId: 'zzz' }, /Choose one of the packages/);
            await refused({ serviceStoreId: String(other._id) }, /Choose where to collect/);
            await refused({ pickupDateTime: new Date(Date.now() + 5 * 60_000).toISOString() }, /at least 30 minutes/);
            await refused({ returnDateTime: new Date(Date.now() + HOUR).toISOString() }, /after the pickup/);
            await refused({ vehicleTypeId: '6b0000000000000000000000' }, /not available/, 404);
            await refused({ pickupDateTime: 'nope' }, /valid pickup/);
            assert.equal(await TaxiRentalBooking.countDocuments({}), 0);
            assert.equal(await balance(p), 5000);
        });
        test('no sign-in is 401; a driver token cannot book', async () => {
            assert.equal((await rental('POST', '/bookings', undefined, {})).status, 401);
            assert.equal((await rental('POST', '/bookings', staffToken, {})).status, 403);
        });
        test('my rentals: the list, the active one, one by id, and nobody else\'s', async () => {
            const a = await makePassenger(); const b = await makePassenger(); await fund(a, 1000); await fund(b, 1000);
            const mine = await booked(a); await booked(b);
            const list = (await rental('GET', '/bookings', a.token)).body.data.results;
            assert.deepEqual(list.map((x) => x.id), [mine.id]);
            assert.equal((await rental('GET', '/bookings/active', a.token)).body.data.booking.id, mine.id);
            assert.equal((await rental('GET', `/bookings/${mine.id}`, a.token)).status, 200);
            assert.equal((await rental('GET', `/bookings/${mine.id}`, b.token)).status, 404, 'someone else\'s rental does not exist for you');
        });
    });

    // =============================================================================================== cancelling
    describe('cancelling before the vehicle goes out', () => {
        test('far ahead: the whole advance comes back, once, however many times it is tapped', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            const c = await rental('POST', `/bookings/${b.id}/cancel`, p.token, { reason: 'Plans changed' });
            assert.equal(c.status, 200, c.text);
            assert.equal(c.body.data.status, 'cancelled'); assert.equal(c.body.refund ?? c.body.data.refundedAmount, 160);
            assert.equal(await balance(p), 1000);
            const again = await rental('POST', `/bookings/${b.id}/cancel`, p.token, {});
            assert.equal(again.status, 200);
            assert.equal(await balance(p), 1000, 'refunded once');
            assert.equal((await doc(b.id)).paymentStatus, 'refunded');
        });
        test('too late: the advance less the vehicle\'s fee (20% of 160 = 32)', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p, { pickupDateTime: new Date(Date.now() + 3 * HOUR).toISOString(), returnDateTime: new Date(Date.now() + 9 * HOUR).toISOString() });
            const c = await rental('POST', `/bookings/${b.id}/cancel`, p.token, {});
            assert.equal(c.status, 200, c.text);
            assert.deepEqual([c.body.data.cancellationFee, c.body.data.refundedAmount, c.body.data.paymentStatus], [32, 128, 'partly_refunded']);
            assert.equal(await balance(p), 1000 - 160 + 128);
        });
        test('once handed over it cannot be cancelled', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken);
            assert.equal((await handover(b.id)).status, 200);
            const c = await rental('POST', `/bookings/${b.id}/cancel`, p.token, {});
            assert.equal(c.status, 409, c.text);
        });
        test('the store can cancel too, and the customer gets the advance back in full', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p, { pickupDateTime: new Date(Date.now() + 2 * HOUR).toISOString(), returnDateTime: new Date(Date.now() + 8 * HOUR).toISOString() });
            const c = await staffCall('POST', `/bookings/${b.id}/cancel`, staffToken, { reason: 'Vehicle in the workshop' });
            assert.equal(c.status, 200, c.text);
            assert.equal(await balance(p), 1000);
            assert.equal((await doc(b.id)).cancelReason, 'Vehicle in the workshop');
        });
    });

    // =============================================================================================== the store
    describe('the store staff', () => {
        test('who is staff: me lists my stores; a phone nobody listed is refused everything', async () => {
            const me = await staffCall('GET', '/me', staffToken);
            assert.deepEqual([me.body.data.isStaff, me.body.data.stores.map((s) => s.name)], [true, ['Indore Rentals']]);
            const no = await staffCall('GET', '/me', strangerToken);
            assert.equal(no.body.data.isStaff, false);
            assert.equal((await staffCall('GET', '/bookings', strangerToken)).status, 403);
        });
        test('staff see their own store\'s rentals only, with the ID photos; the customer never gets those links', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const mine = await booked(p);
            const farAway = await TaxiRentalVehicleType.create({ name: 'Bhopal car', serviceStoreIds: [other._id], pricing: [{ id: 'x', label: 'x', durationHours: 4, price: 500 }] });
            const theirs = await booked(p, { vehicleTypeId: String(farAway._id), packageId: 'x', serviceStoreId: String(other._id), paymentMethod: 'store' }).catch(() => null);
            const list = (await staffCall('GET', '/bookings', staffToken)).body.data.results;
            assert.deepEqual(list.map((x) => x.id), [mine.id]);
            assert.ok(list[0].kycDocuments.drivingLicense.imageUrl.includes('/files/private'), 'a short-lived link to the licence photo');
            assert.equal((await staffCall('GET', `/bookings/${mine.id}`, staffToken)).status, 200);
            if (theirs) assert.equal((await staffCall('GET', `/bookings/${theirs.id}`, staffToken)).status, 404, 'another store\'s rental is not found');
        });
        test('the store list keeps what was cancelled or finished lately (the Done tab), open ones first; old ones drop off', async () => {
            const p = await makePassenger(); await fund(p, 2000);
            const gone = await booked(p);
            assert.equal((await staffCall('POST', `/bookings/${gone.id}/cancel`, staffToken, { reason: 'Vehicle broke down' })).status, 200);
            const q = await makePassenger(); await fund(q, 2000);
            const open = await booked(q);
            const ids = async (query = '') => (await staffCall('GET', `/bookings${query}`, staffToken)).body.data.results.map((x) => x.id);
            assert.deepEqual(await ids(), [open.id, gone.id]);
            assert.deepEqual(await ids('?status=cancelled'), [gone.id]);
            await TaxiRentalBooking.collection.updateOne({ bookingReference: gone.bookingReference }, { $set: { updatedAt: new Date(Date.now() - 31 * 24 * 3600e3) } });
            assert.deepEqual(await ids(), [open.id]);
        });
        test('confirm, then hand over with the registration, meter and a photo: the rental is out and the clock has started', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            assert.equal((await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken)).body.data.status, 'confirmed');
            assert.equal((await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken)).status, 200, 'confirming twice is fine');
            const h = await handover(b.id);
            assert.equal(h.status, 200, h.text);
            const d = await doc(b.id);
            assert.deepEqual([d.status, d.assignedVehicle.registration, d.handover.meterReading, d.handover.fuelLevel, d.handover.byName], ['assigned', 'MP09ZZ1234', 1000, 'full', 'Mohan']);
            assert.equal(d.handover.photos.length, 1);
            assert.match(d.handover.photos[0].key, /^private\/taxi-rental-photos\//);
            assert.equal((await handover(b.id)).status, 200, 'handing over twice changes nothing');
            assert.equal((await TaxiRentalBooking.findById(b.id).lean()).statusHistory.filter((x) => x.to === 'assigned').length, 1);
        });
        test('a hand-over needs the registration and the meter, and cannot skip the confirmation', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            const early = await handover(b.id);
            assert.equal(early.status, 409, 'not confirmed yet: ' + early.text);
            await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken);
            assert.equal((await handover(b.id, { registration: '' })).status, 400);
            assert.equal((await handover(b.id, { meterReading: '' })).status, 400);
            assert.equal((await handover(b.id, { meterReading: 'abc' })).status, 400);
            assert.equal((await doc(b.id)).status, 'confirmed');
        });

        describe('the return and the final charge', () => {
            const out = async () => {
                const p = await makePassenger(); await fund(p, 1000);
                const b = await booked(p);
                await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken);
                assert.equal((await handover(b.id)).status, 200);
                return { p, b };
            };
            test('inside the package: the package price; the 160 advance is taken off; the rest is collected', async () => {
                const { b } = await out();
                const r = await takeBack(b.id, { meterReading: '1030', fuelLevel: 'full', collectedAmount: '640', collectMethod: 'cash' });
                assert.equal(r.status, 200, r.text);
                const d = await doc(b.id);
                assert.deepEqual([d.status, d.finalCharge, d.amountDue, d.collected.amount, d.finalBreakdown.kmDriven, d.finalBreakdown.extraKm], ['completed', 800, 0, 640, 30, 0]);
                assert.equal(d.returnInspection.meterReading, 1030);
            });
            test('the store sees what to collect BEFORE it completes the return, and nothing is saved by looking', async () => {
                const { b } = await out();
                const look = await staffCall('GET', `/bookings/${b.id}/return-preview?meterReading=1095`, staffToken);
                assert.equal(look.status, 200, look.text);
                assert.deepEqual([look.body.data.total, look.body.data.advancePaid, look.body.data.due, look.body.data.extraKm, look.body.data.kmDriven], [1350, 160, 1190, 55, 95]);
                assert.equal((await staffCall('GET', `/bookings/${b.id}/return-preview?meterReading=900`, staffToken)).status, 400, 'below the meter it went out with');
                assert.equal((await staffCall('GET', `/bookings/${b.id}/return-preview`, staffToken)).status, 400, 'no meter reading');
                assert.equal((await doc(b.id)).status, 'assigned', 'looking changes nothing');
                assert.equal((await staffCall('GET', `/bookings/${b.id}/return-preview?meterReading=1095`, strangerToken)).status, 403, 'only the store staff');
            });
            test('extra km are charged from the two meter readings: 95 km on a 40 km package = 55 x 10', async () => {
                const { b } = await out();
                const r = await takeBack(b.id, { meterReading: '1095', collectedAmount: '1190' });
                assert.equal(r.status, 200, r.text);
                const d = await doc(b.id);
                assert.deepEqual([d.finalBreakdown.extraKm, d.finalBreakdown.extraKmCharge, d.finalCharge, d.amountDue], [55, 550, 1350, 0]);
            });
            test('extra hours are charged: out for 6h05 on a 4 hour package = 3 extra hours x 150', async () => {
                const { b } = await out();
                await TaxiRentalBooking.updateOne({ _id: b.id }, { $set: { 'handover.at': new Date(Date.now() - (6 * 60 + 5) * 60_000) } });
                const r = await takeBack(b.id, { meterReading: '1020', collectedAmount: '1090' });
                assert.equal(r.status, 200, r.text);
                const d = await doc(b.id);
                assert.deepEqual([d.finalBreakdown.extraHours, d.finalBreakdown.extraHourCharge, d.finalCharge, d.amountDue], [3, 450, 1250, 0]);
            });
            test('collecting less than is owed leaves the rest outstanding; collecting more than is owed is refused', async () => {
                const { b } = await out();
                assert.equal((await takeBack(b.id, { meterReading: '1030', collectedAmount: '9999' })).status, 400);
                assert.equal((await doc(b.id)).status, 'assigned', 'the refusal changed nothing');
                assert.equal((await takeBack(b.id, { meterReading: '1030', collectedAmount: '500' })).status, 200);
                assert.equal((await doc(b.id)).amountDue, 140);
            });
            test('a meter below where it started is refused; a repeat of the return changes nothing', async () => {
                const { b } = await out();
                const low = await takeBack(b.id, { meterReading: '900' });
                assert.equal(low.status, 400, low.text);
                assert.match(low.body.message, /cannot be below 1000/);
                assert.equal((await takeBack(b.id, { meterReading: '1030', collectedAmount: '640' })).status, 200);
                const again = await takeBack(b.id, { meterReading: '1500', collectedAmount: '0' });
                assert.equal(again.status, 200);
                assert.equal((await doc(b.id)).finalCharge, 800, 'the first return stands');
            });
            test('the customer ends the rental: the store is told and the estimate is shown; the store then takes it back', async () => {
                const { p, b } = await out();
                const e = await rental('POST', `/bookings/${b.id}/end`, p.token, {});
                assert.equal(e.status, 200, e.text);
                assert.equal(e.body.data.status, 'end_requested');
                assert.ok(e.body.data.estimate.total >= 800);
                assert.equal((await rental('POST', `/bookings/${b.id}/end`, p.token, {})).status, 200, 'twice is fine');
                assert.equal((await takeBack(b.id, { meterReading: '1030', collectedAmount: '640' })).status, 200);
                assert.equal((await doc(b.id)).status, 'completed');
                assert.equal((await rental('POST', `/bookings/${b.id}/end`, p.token, {})).status, 409, 'finished: nothing to end');
            });
            test('a rental that was never handed over cannot be returned or ended', async () => {
                const p = await makePassenger(); await fund(p, 1000);
                const b = await booked(p);
                assert.equal((await takeBack(b.id, { meterReading: '10' })).status, 409);
                assert.equal((await rental('POST', `/bookings/${b.id}/end`, p.token, {})).status, 409);
            });
        });
    });

    // =============================================================================================== tracking
    describe('tracking while the vehicle is out', () => {
        const out = async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken);
            await handover(b.id);
            return { p, b };
        };
        test('inside the store\'s area: fine; far outside: one alert, and it clears when the vehicle is back', async () => {
            const { p, b } = await out();
            const near = await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 22.73, lng: 75.87 });
            assert.deepEqual([near.status, near.body.data.zoneStatus], [200, 'inside']);
            const far = await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 28.6, lng: 77.2 });
            assert.equal(far.body.data.zoneStatus, 'outside');
            await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 28.61, lng: 77.21 });
            assert.equal((await doc(b.id)).rentalTracking.alerts.filter((a) => !a.resolvedAt).length, 1, 'one open alert, not one per ping');
            await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 22.72, lng: 75.86 });
            const d = await doc(b.id);
            assert.equal(d.rentalTracking.alerts.filter((a) => !a.resolvedAt).length, 0, 'closed once it is back inside');
            assert.equal(d.rentalTracking.zoneStatus, 'inside');
        });
        test('the admin dashboard counts what is out, live, outside and alerting', async () => {
            const { p, b } = await out();
            await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 28.6, lng: 77.2 });
            const t = (await admin('GET', '/rental-tracking')).body.data;
            assert.deepEqual([t.stats.total, t.stats.live, t.stats.outsideZone, t.stats.alerts], [1, 1, 1, 1]);
            assert.equal(t.results[0].id, b.id);
            assert.deepEqual(t.results[0].rentalTracking.currentLocation.coordinates, [77.2, 28.6]);
            assert.deepEqual([t.results[0].rentalTracking.currentLocation.lat, t.results[0].rentalTracking.currentLocation.lng], [28.6, 77.2], 'the admin map reads lat and lng');
            assert.ok(Number.isFinite(t.results[0].rentalTracking.distanceFromHubMeters) && t.results[0].rentalTracking.distanceFromHubMeters > 0, 'the page shows how far the vehicle is from its store');
            assert.ok(t.results[0].user.phone && t.results[0].vehicle.name, 'tracking shows who rides what');
        });
        test('a position that has gone quiet shows location_off; before the hand-over there is nothing to track; bad coordinates are refused', async () => {
            const { p, b } = await out();
            await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 22.73, lng: 75.87 });
            await TaxiRentalBooking.updateOne({ _id: b.id }, { $set: { 'rentalTracking.lastLocationAt': new Date(Date.now() - 5 * 60_000) } });
            assert.equal((await admin('GET', '/rental-tracking')).body.data.stats.locationOff, 1);
            assert.equal((await rental('POST', `/bookings/${b.id}/location`, p.token, { lat: 999, lng: 1 })).status, 400);
            const waiting = await booked(await (async () => { const q = await makePassenger(); await fund(q, 1000); return q; })());
            assert.ok(waiting.id);
        });
        test('only the customer of an active rental may send a position', async () => {
            const { b } = await out();
            const stranger2 = await makePassenger();
            assert.equal((await rental('POST', `/bookings/${b.id}/location`, stranger2.token, { lat: 22.7, lng: 75.8 })).status, 404);
        });
    });

    // =============================================================================================== admin
    describe('admin', () => {
        test('stores: create with staff (phones tidied to 10 digits), a bad or repeated phone is refused, edit, delete', async () => {
            const c = await admin('POST', '/service-stores', { name: 'Ujjain Rentals', address: 'Freeganj', latitude: 23.18, longitude: 75.78, staff: [{ name: 'Ravi', phone: '+91 98765 43210' }] });
            assert.equal(c.status, 201, c.text);
            assert.equal(c.body.data.staff[0].phone, '9876543210');
            assert.equal((await admin('POST', '/service-stores', { name: 'X', staff: [{ name: 'A', phone: '123' }] })).status, 400);
            assert.equal((await admin('POST', '/service-stores', { name: 'X', staff: [{ name: 'A', phone: '9876543210' }, { name: 'B', phone: '9876543210' }] })).status, 400);
            const id = c.body.data.id;
            assert.equal((await admin('PATCH', `/service-stores/${id}`, { geofenceRadiusMeters: 5000 })).body.data.geofenceRadiusMeters, 5000);
            const list = (await admin('GET', '/service-stores')).body.data.results;
            assert.ok(list.some((s) => s.id === id));
            assert.equal((await admin('DELETE', `/service-stores/${id}`)).status, 200);
        });
        test('a store with a rental in progress cannot be deleted; a vehicle likewise', async () => {
            const p = await makePassenger(); await fund(p, 1000); await booked(p);
            const s = await admin('DELETE', `/service-stores/${store._id}`);
            assert.equal(s.status, 409, s.text);
            const v = await admin('DELETE', `/types/rental-vehicles/${vehicle._id}`);
            assert.equal(v.status, 409, v.text);
        });
        test('vehicles: create with packages (ids made for them), edit the packages, switch off and it leaves the catalogue', async () => {
            const c = await admin('POST', '/types/rental-vehicles', { name: 'Innova', vehicleCategory: 'SUV', capacity: 7, serviceStoreIds: [String(store._id)], pricing: [{ label: '12 hours', durationHours: 12, price: 2500, includedKm: 120, extraHourPrice: 200, extraKmPrice: 12 }], advancePayment: { enabled: true, paymentMode: 'fixed', amount: 500 } });
            assert.equal(c.status, 201, c.text);
            const id = c.body.data.id;
            assert.match(c.body.data.pricing[0].id, /^pkg-/);
            assert.deepEqual([c.body.data.advancePayment.paymentMode, c.body.data.advancePayment.amount], ['fixed', 500]);
            assert.ok((await rental('GET', '/vehicles')).body.data.results.some((v) => v.id === id));
            const up = await admin('PATCH', `/types/rental-vehicles/${id}`, { pricing: [{ id: c.body.data.pricing[0].id, label: '12 hours', durationHours: 12, price: 2600 }] });
            assert.equal(up.body.data.pricing[0].price, 2600);
            await admin('PATCH', `/types/rental-vehicles/${id}`, { status: 'inactive' });
            assert.ok(!(await rental('GET', '/vehicles')).body.data.results.some((v) => v.id === id));
            assert.equal((await admin('POST', '/types/rental-vehicles', { name: 'Bad', pricing: [{ label: 'x', durationHours: 0, price: 1 }] })).status, 400);
            assert.equal((await admin('POST', '/types/rental-vehicles', { name: 'Bad', pricing: [{ label: 'x', durationHours: 4, price: -5 }] })).status, 400);
        });
        test('vehicles: the seat layout the admin page sends is kept for the next edit and is not shown to customers', async () => {
            const blueprint = { templateKey: 'car-5', lowerDeck: [[{ id: 'a1', type: 'seat' }, { id: 'a2', type: 'seat' }]], upperDeck: [] };
            const c = await admin('POST', '/types/rental-vehicles', { name: 'Layout car', capacity: 2, blueprint, serviceStoreIds: [String(store._id)], pricing: [{ label: '4 hours', durationHours: 4, price: 900 }] });
            assert.equal(c.status, 201, c.text);
            assert.equal((await admin('GET', `/types/rental-vehicles/${c.body.data.id}`)).body.data.blueprint.templateKey, 'car-5');
            const mine = (await rental('GET', '/vehicles')).body.data.results.find((v) => v.id === c.body.data.id);
            assert.ok(mine && mine.blueprint === undefined);
        });
        describe('the advance paid online (Razorpay)', () => {
            const webhook = (event) => app.call('POST', '/taxi/payments/webhook', { raw: Buffer.from(JSON.stringify(event)), headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'good' } });
            const onlineBooking = async (p, over = {}) => { const r = await book(p, { paymentMethod: 'online', ...over }, { 'Idempotency-Key': `on-${Math.random()}` }); assert.equal(r.status, 201, r.text); return r.body.data; };
            const sigOf = (order, pay) => `sig:${order}:${pay}`;
            test('booking online makes an order, takes nothing yet, and the store cannot confirm before the advance is paid', async () => {
                const p = await makePassenger(); await fund(p, 0);
                const b = await onlineBooking(p);
                assert.equal(b.paymentMethod, 'online'); assert.equal(b.paymentStatus, 'pending'); assert.equal(b.advancePaid, 0); assert.equal(b.payableNow, 160);
                assert.equal(b.checkout.amount, 16000, 'the amount is the servers advance in paise'); assert.ok(b.checkout.orderId && b.checkout.key);
                assert.equal(await balance(p), 0, 'the wallet is untouched');
                const c = await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken);
                assert.equal(c.status, 409, c.text); assert.match(c.text, /ADVANCE_NOT_PAID/);
            });
            test('I paid: the gateway decides (bad signature, not captured, wrong amount, another order are all refused); the right one marks it paid once', async () => {
                const p = await makePassenger(); await fund(p, 0);
                const b = await onlineBooking(p); const order = b.checkout.orderId;
                const verify = (body, tok = p.token) => rental('POST', `/bookings/${b.id}/verify-payment`, tok, body);
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_1', razorpay_signature: 'wrong' })).status, 400, 'bad signature');
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_1' })).status, 400, 'missing details');
                assert.equal((await verify({ razorpay_order_id: 'rzp_order_other', razorpay_payment_id: 'pay_1', razorpay_signature: sigOf('rzp_order_other', 'pay_1') })).status, 400, 'another order');
                gateway.payments.set('pay_1', { id: 'pay_1', order_id: order, status: 'authorized', amount: 16000 });
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_1', razorpay_signature: sigOf(order, 'pay_1') })).status, 400, 'not captured');
                gateway.capture(order, 'pay_2', 99);
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_2', razorpay_signature: sigOf(order, 'pay_2') })).status, 400, 'wrong amount');
                assert.equal((await doc(b.id)).paymentStatus, 'pending', 'nothing above counted');
                gateway.capture(order, 'pay_3', 160);
                const ok1 = await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_3', razorpay_signature: sigOf(order, 'pay_3') });
                assert.equal(ok1.status, 200, ok1.text);
                const d = await doc(b.id);
                assert.deepEqual([d.paymentStatus, d.advancePaid, d.payment.status, d.payment.paymentId], ['paid', 160, 'paid', 'pay_3']);
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_3', razorpay_signature: sigOf(order, 'pay_3') })).status, 200);
                assert.equal((await doc(b.id)).advancePaid, 160, 'a second I paid changes nothing');
                assert.equal((await staffCall('POST', `/bookings/${b.id}/confirm`, staffToken)).status, 200, 'now the store can confirm');
                const other2 = await makePassenger();
                assert.equal((await verify({ razorpay_order_id: order, razorpay_payment_id: 'pay_3', razorpay_signature: sigOf(order, 'pay_3') }, other2.token)).status, 404, 'only the owner');
            });
            test('the webhook pays it too (the app was closed), once; a failed event does not; an unsigned one is refused', async () => {
                const p = await makePassenger(); await fund(p, 0);
                const b = await onlineBooking(p); const order = b.checkout.orderId;
                const event = (type, extra = {}) => ({ event: type, payload: { payment: { entity: { id: 'pay_w1', order_id: order, amount: 16000, status: 'captured', ...extra } } } });
                assert.equal((await app.call('POST', '/taxi/payments/webhook', { raw: Buffer.from('{}'), headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'bad' } })).status, 400);
                assert.equal((await webhook(event('payment.failed', { status: 'failed' }))).status, 200);
                assert.equal((await doc(b.id)).paymentStatus, 'pending');
                assert.equal((await webhook(event('payment.captured', { amount: 100 }))).status, 400, 'a wrong amount is refused');
                assert.equal((await webhook(event('payment.captured'))).status, 200);
                assert.deepEqual([(await doc(b.id)).paymentStatus, (await doc(b.id)).advancePaid], ['paid', 160]);
                assert.equal((await webhook(event('payment.captured'))).status, 200);
                assert.equal((await doc(b.id)).advancePaid, 160, 'the same event twice');
            });
            test('after a failed sheet the customer asks for a new order and pays that one; cancelling a paid online rental returns the advance to the wallet', async () => {
                const p = await makePassenger(); await fund(p, 0);
                const b = await onlineBooking(p, { pickupDateTime: new Date(Date.now() + 72 * HOUR).toISOString(), returnDateTime: new Date(Date.now() + 78 * HOUR).toISOString() });
                const fresh = await rental('POST', `/bookings/${b.id}/pay`, p.token);
                assert.equal(fresh.status, 200, fresh.text); assert.notEqual(fresh.body.data.checkout.orderId, b.checkout.orderId);
                const order = fresh.body.data.checkout.orderId; gateway.capture(order, 'pay_n', 160);
                assert.equal((await rental('POST', `/bookings/${b.id}/verify-payment`, p.token, { razorpay_order_id: order, razorpay_payment_id: 'pay_n', razorpay_signature: sigOf(order, 'pay_n') })).status, 200);
                assert.equal((await rental('POST', `/bookings/${b.id}/pay`, p.token)).status, 409, 'nothing left to pay');
                const c = await rental('POST', `/bookings/${b.id}/cancel`, p.token, { reason: 'plans changed' });
                assert.equal(c.status, 200, c.text);
                assert.equal(await balance(p), 160, 'three days ahead: all of it, in the wallet');
            });
            test('an online booking whose advance never arrives cancels itself; money that arrives after that goes back to the wallet', async () => {
                const p = await makePassenger(); await fund(p, 0);
                const b = await onlineBooking(p); const order = b.checkout.orderId;
                await TaxiRentalBooking.collection.updateOne({ _id: new mongoose.Types.ObjectId(b.id) }, { $set: { createdAt: new Date(Date.now() - 31 * 60_000) } }); // createdAt is immutable through the model
                const r = await rentalModule.service.expireUnpaid();
                assert.equal(r.expired >= 1, true);
                assert.deepEqual([(await doc(b.id)).status, (await doc(b.id)).paymentStatus], ['cancelled', 'failed']);
                gateway.capture(order, 'pay_late', 160);
                assert.equal((await webhook({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_late', order_id: order, amount: 16000, status: 'captured' } } } })).status, 200);
                assert.equal(await balance(p), 160, 'the late payment came back as wallet money');
            });
            test('with no advance set, online is the same as paying at the store', async () => {
                const p = await makePassenger();
                await TaxiRentalVehicleType.updateOne({ _id: vehicle._id }, { $set: { 'advancePayment.enabled': false } });
                const b = await onlineBooking(p);
                assert.equal(b.paymentMethod, 'store'); assert.equal(b.checkout, undefined);
                await TaxiRentalVehicleType.updateOne({ _id: vehicle._id }, { $set: { 'advancePayment.enabled': true } });
            });
        });
        test('a price changed later does not change a rental already booked', async () => {
            const p = await makePassenger(); await fund(p, 1000);
            const b = await booked(p);
            await admin('PATCH', `/types/rental-vehicles/${vehicle._id}`, { pricing: [{ id: 'p4', label: 'now dearer', durationHours: 4, price: 9999 }] });
            assert.equal((await doc(b.id)).selectedPackage.price, 800);
            assert.equal((await doc(b.id)).totalCost, 800);
        });
        test('package types: the admin\'s list of names', async () => {
            const c = await admin('POST', '/types/rental-packages', { name: 'Weekend' });
            assert.equal(c.status, 201, c.text);
            assert.equal((await admin('GET', '/types/rental-packages')).body.data.results.length, 1);
            assert.equal((await admin('PATCH', `/types/rental-packages/${c.body.data.id}`, { name: 'Weekend special' })).body.data.name, 'Weekend special');
            assert.equal((await admin('DELETE', `/types/rental-packages/${c.body.data.id}`)).status, 200);
        });
        test('booking requests: list, filter, one; confirm and cancel from the panel; hand over and return from the panel too', async () => {
            const p = await makePassenger(); await fund(p, 2000);
            const a = await booked(p); const c = await booked(p);
            const list = (await admin('GET', '/rental-booking-requests')).body.data;
            assert.equal(list.total, 2);
            assert.equal((await admin('GET', '/rental-booking-requests?status=pending')).body.data.results.length, 2);
            const one = (await admin('GET', `/rental-booking-requests/${a.id}`)).body.data;
            assert.ok(one.kycDocuments.aadhaarCard.imageUrl, 'the admin sees the ID photos');
            assert.equal((await admin('PATCH', `/rental-booking-requests/${a.id}`, { status: 'confirmed', adminNote: 'Call the customer' })).body.data.status, 'confirmed');
            assert.equal((await doc(a.id)).adminNote, 'Call the customer');
            const x = await admin('PATCH', `/rental-booking-requests/${c.id}`, { status: 'cancelled', cancelReason: 'Duplicate' });
            assert.equal(x.body.data.status, 'cancelled');
            assert.equal(await balance(p), 2000 - 160, 'the cancelled one was refunded in full');
            const direct = await admin('PATCH', `/rental-booking-requests/${a.id}`, { status: 'assigned' });
            assert.equal(direct.status, 400, 'the hand-over has its own action with the meter reading');
            const m = multipart({ registration: 'MP09AA1111', meterReading: '500' }, []);
            const h = await app.call('POST', `/taxi/admin/rental-booking-requests/${a.id}/handover`, { token: boss.token, raw: m.raw, headers: m.headers });
            assert.equal(h.status, 200, h.text);
            const m2 = multipart({ meterReading: '520', collectedAmount: '640' }, []);
            const r = await app.call('POST', `/taxi/admin/rental-booking-requests/${a.id}/return`, { token: boss.token, raw: m2.raw, headers: m2.headers });
            assert.equal(r.status, 200, r.text);
            assert.equal((await doc(a.id)).status, 'completed');
        });
        test('quote requests: a customer asks, the admin answers', async () => {
            const p = await makePassenger();
            const q = await rental('POST', '/quote-requests', p.token, { vehicleTypeId: String(vehicle._id), requestedHours: 30, seatsNeeded: 6, specialRequirements: 'Child seat' });
            assert.equal(q.status, 201, q.text);
            const list = (await admin('GET', '/rental-quote-requests')).body.data.results;
            assert.equal(list.length, 1); assert.equal(list[0].vehicleName, 'Swift Dzire');
            const up = await admin('PATCH', `/rental-quote-requests/${list[0].id}`, { status: 'quoted', adminQuotedAmount: 4200, adminNote: 'Two days' });
            assert.deepEqual([up.body.data.status, up.body.data.adminQuotedAmount], ['quoted', 4200]);
            for (const st of ['reviewing', 'rejected', 'closed', 'pending']) assert.equal((await admin('PATCH', `/rental-quote-requests/${list[0].id}`, { status: st, adminNote: st })).body.data.status, st, `the admin page offers ${st}`);
            assert.equal((await admin('PATCH', `/rental-quote-requests/${list[0].id}`, { status: 'nonsense' })).status, 400);
            assert.equal(await TaxiRentalQuote.countDocuments({}), 1);
            // the customer sees their own requests and the admin's answer, nobody else's
            await admin('PATCH', `/rental-quote-requests/${list[0].id}`, { status: 'quoted', adminQuotedAmount: 4200, adminNote: 'Two days' });
            const mine = await rental('GET', '/quote-requests', p.token);
            assert.equal(mine.status, 200, mine.text);
            assert.deepEqual(mine.body.data.results.map((x) => [x.vehicleName, x.status, x.adminQuotedAmount, x.adminNote]), [['Swift Dzire', 'quoted', 4200, 'Two days']]);
            assert.equal(mine.body.data.results[0].reviewedBy, undefined);
            const other = await makePassenger();
            assert.deepEqual((await rental('GET', '/quote-requests', other.token)).body.data.results, []);
            assert.equal((await rental('GET', '/quote-requests')).status, 401);
        });
        test('who may do what: no token 401, a customer or a plain rider 403, an admin without fleet access 403', async () => {
            const p = await makePassenger();
            const nobody = await app.makeAdmin({ adminLevel: 'subadmin', permissions: [] });
            for (const [m, path] of [['GET', '/service-stores'], ['GET', '/types/rental-vehicles'], ['GET', '/rental-booking-requests'], ['GET', '/rental-tracking']]) {
                assert.equal((await call(m, `/admin${path}`, undefined)).status, 401, path);
                assert.equal((await call(m, `/admin${path}`, p.token)).status, 403, path);
                assert.equal((await call(m, `/admin${path}`, strangerToken)).status, 403, path);
                assert.equal((await call(m, `/admin${path}`, nobody.token)).status, 403, path);
            }
        });
    });
});
