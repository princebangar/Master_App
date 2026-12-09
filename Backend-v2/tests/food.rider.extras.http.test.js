import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG, PDF } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { sessions, AuthSession } from '../src/core/auth/sessions.js';
import { AdminAccount, tokenRoleOf } from '../src/core/identity/admin.model.js';
import { hashPassword } from '../src/core/identity/password.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { DeliveryOrderEmergencyRequest } from '../src/verticals/food/domains/delivery/emergencyRequest.service.js';
import { VEHICLE_COLLECTION, NEEDED_DOCUMENT_COLLECTION } from '../src/verticals/food/domains/rider/riderOnboarding.service.js';
import { DriverIncentiveRule, DriverIncentiveCredit } from '../src/core/incentives/incentive.models.js';
import { createRiderIncentives } from '../src/verticals/food/domains/rider/riderIncentives.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { Wallet, WalletTransaction } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { AuditLog } from '../src/core/audit/audit.js';
import { FoodEarningAddon, FoodEarningAddonHistory } from '../src/verticals/food/domains/delivery/earningAddons.service.js';
import { FoodReferralLog, FoodReferralSettings, writeFoodReferralSettings } from '../src/verticals/food/domains/customer/referral.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('rider extras: onboarding, vehicle check, emergency reassignment, bill photo, route, customer rating, incentives, earning add-ons, reverify, referral (real app, real replica set)', () => {
    let db; let app; let rider; let rt; let other; let ot; let restaurant; let customer; let zoneA; let zoneB;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodDeliveryPartner.init(), DeliveryOrderEmergencyRequest.init(), DriverIncentiveRule.init(), DriverIncentiveCredit.init(), FoodOrder.init(),
            Wallet.init(), WalletTransaction.init(), LedgerEntry.init(), AdminAccount.init(), AuthSession.init(), Customer.init(),
            FoodEarningAddon.init(), FoodEarningAddonHistory.init(), FoodReferralLog.init(), FoodReferralSettings.init(), OtpChallenge.init(), PhoneProof.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
        restaurant = await makeRestaurant({ location: { type: 'Point', coordinates: [75.85, 22.72] } });
        customer = await Customer.create({ phone: '9300000001', name: 'Meera' });
        rider = await FoodDeliveryPartner.create({ phone: '9877100001', name: 'Imran', status: 'approved', isOnline: true, location: { type: 'Point', coordinates: [75.86, 22.73] } });
        other = await FoodDeliveryPartner.create({ phone: '9877100002', name: 'Other', status: 'approved' });
        rt = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
        ot = signAccessToken({ userId: String(other._id), role: 'DELIVERY_PARTNER' });
    });

    const R = (method, path, opts = {}) => app.call(method, `/food/delivery${path}`, { auth: rt, ...opts });
    const O = (method, path, opts = {}) => app.call(method, `/food/delivery${path}`, { auth: ot, ...opts });
    const P = (method, path, opts = {}) => app.call(method, `/food/delivery${path}`, opts); // no token
    const code = (r) => r.body?.code ?? r.body?.error?.code;
    let n = 0;
    const admin = async (over = {}) => {
        n += 1;
        const a = await AdminAccount.create({ name: `Admin ${n}`, email: `a${n}-${Date.now()}@example.com`, adminLevel: 'platform_superadmin', role: 'Superadmin', permissions: [], passwordHash: await hashPassword('Passw0rd!x'), ...over });
        return (await sessions.issue({ userId: String(a._id), role: tokenRoleOf(a) })).accessToken;
    };
    const A = (token) => (method, path, body) => app.call(method, `/food/admin${path}`, { auth: token, body });

    /** An order held by `partner`, `status` and the history that would have led there. */
    const held = (partner = rider, { status = 'reached_pickup', zone = zoneA, payment = { method: 'razorpay', status: 'paid' }, ...over } = {}) => {
        n += 1;
        const history = status === 'reached_pickup' ? [{ byRole: 'RESTAURANT', from: 'preparing', to: 'ready_for_pickup' }, { byRole: 'DELIVERY_PARTNER', from: 'ready_for_pickup', to: 'reached_pickup' }] : [];
        return FoodOrder.create({
            order_id: `FOD-X${n}${Math.random().toString(16).slice(2, 6)}`, userId: customer._id, restaurantId: restaurant._id, zoneId: zone?._id,
            items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: 200 }],
            deliveryAddress: { street: 'x', city: 'Indore', state: 'MP', location: { type: 'Point', coordinates: [75.88, 22.75] } },
            pricing: { subtotal: 200, total: 250 }, payment, orderStatus: status, statusHistory: history,
            deliveryState: { currentPhase: ['reached_pickup'].includes(status) ? 'at_pickup' : ['picked_up', 'reached_drop'].includes(status) ? 'en_route_to_delivery' : 'en_route_to_pickup' },
            dispatch: { status: 'accepted', deliveryPartnerId: partner._id, acceptedAt: new Date(), offeredTo: [{ partnerId: partner._id, at: new Date(), action: 'offered' }] },
            riderTotalPayout: 40, ...over,
        });
    };

    // ====================================================================================================== onboarding
    describe('sign-up form data (no token needed)', () => {
        test('options: three classes, each with its own sub-options', async () => {
            const r = await P('GET', '/onboarding/options');
            assert.equal(r.status, 200, r.text);
            const c = r.body.data.classes;
            assert.deepEqual(c.map((x) => x.key), ['two_wheeler', 'passenger_taxi', 'parcel_vehicle']);
            assert.deepEqual(c[0].intents.map((x) => x.key), ['food_daily_medical_parcel', 'bike_taxi_parcel']);
            assert.equal(c[2].singleChoice, false);
        });

        test('requirements: only the vehicles of the class (narrowed by intent) and the documents that apply; vehicle_field rows and inactive ones left out', async () => {
            const conn = mongoose.connection;
            await conn.collection(VEHICLE_COLLECTION).insertMany([
                { name: 'Bike', icon_types: 'bike', status: 1, capacity: 1 }, { name: 'EV Scooty', icon_types: 'EV-Bike', status: 1 },
                { name: 'Auto', icon_types: 'auto', status: 1 }, { name: 'Sedan', icon_types: 'sedan', status: 1 }, { name: 'Old bike', icon_types: 'bike', status: 0 },
            ]);
            await conn.collection(NEEDED_DOCUMENT_COLLECTION).insertMany([
                { name: 'Driving licence', slug: 'driving_licence', active: true, template_type: 'document', image_type: 'double', sort_order: 1 },
                { name: 'Commercial badge', slug: 'badge', active: true, template_type: 'document', applies_to: ['passenger_taxi'], sort_order: 2 },
                { name: 'Model year', slug: 'year', active: true, template_type: 'vehicle_field' },
                { name: 'Retired doc', slug: 'gone', active: false, template_type: 'document' },
            ]);
            const bike = (await P('GET', '/onboarding/requirements?driverClass=two_wheeler&intents=food_daily_medical_parcel,four_wheeler')).body.data;
            assert.deepEqual(bike.intents, ['food_daily_medical_parcel'], 'a cross-class pick is dropped');
            assert.deepEqual(bike.vehicleTypes.map((v) => v.name).sort(), ['Bike', 'EV Scooty']);
            assert.deepEqual(bike.documents.map((d) => d.key), ['driving_licence']);
            assert.equal(bike.documents[0].imageType, 'double');

            const three = (await P('GET', '/onboarding/requirements?driverClass=passenger_taxi&intents=three_wheeler')).body.data;
            assert.deepEqual(three.vehicleTypes.map((v) => v.name), ['Auto'], '3 wheeler narrows to autos');
            assert.deepEqual(three.documents.map((d) => d.key), ['driving_licence', 'badge']);

            const none = (await P('GET', '/onboarding/requirements?driverClass=spaceship')).body.data;
            assert.deepEqual([none.driverClass, none.vehicleTypes.length], ['', 0], 'no class: no vehicles rather than the whole fleet');
            assert.equal((await P('GET', '/onboarding/requirements?intents[$ne]=x')).status, 200);
        });

        test('vehicle check: free / held by a live application (stored form) / freed by rejection; junk is a 400; never says who holds it', async () => {
            await FoodDeliveryPartner.create({ phone: '9877100009', name: 'Holder', status: 'pending', vehicleNumber: 'MP09AB1234' });
            await FoodDeliveryPartner.create({ phone: '9877100010', name: 'Rejected', status: 'rejected', vehicleNumber: 'MP09CD5678' });
            const held_ = await P('GET', `/check-vehicle/${encodeURIComponent('mp09 ab-1234')}`);
            assert.equal(held_.status, 200);
            assert.equal(held_.body.isAvailable, false);
            assert.equal(held_.body.data.isAvailable, false);
            assert.ok(!held_.text.includes('Holder') && !held_.text.includes('9877100009'));
            assert.equal((await P('GET', '/check-vehicle/MP09CD5678')).body.isAvailable, true);
            assert.equal((await P('GET', '/check-vehicle/MP01ZZ0001')).body.isAvailable, true);
            assert.equal((await P('GET', `/check-vehicle/${encodeURIComponent('$ne')}`)).status, 400);
        });
    });

    // ====================================================================================================== emergency reassignment
    describe('emergency reassignment', () => {
        const reason = 'Bike tyre burst on the highway';

        test('rider asks: validated, only before pickup, one open request per order (also when two taps race), and only the rider sees it', async () => {
            assert.equal((await R('POST', '/order-emergency-requests', { body: { reason } })).status, 404, 'no held order');
            const o = await held();
            assert.equal((await R('POST', '/order-emergency-requests', { body: { reason: 'flat' } })).status, 400);
            assert.equal((await R('POST', '/order-emergency-requests', { body: { reason, orderId: 'abc' } })).status, 400);
            assert.equal((await O('POST', '/order-emergency-requests', { body: { reason, orderId: String(o._id) } })).status, 404, 'not their order');

            const [a, b] = await Promise.all([R('POST', '/order-emergency-requests', { body: { reason } }), R('POST', '/order-emergency-requests', { body: { reason } })]);
            assert.deepEqual([a.status, b.status].sort(), [201, 409]);
            const created = [a, b].find((x) => x.status === 201).body.data.request;
            assert.equal(created.status, 'open');
            assert.equal(created.activeKey, undefined, 'internal key not shown');
            assert.equal(await DeliveryOrderEmergencyRequest.countDocuments(), 1);

            const mine = (await R('GET', '/order-emergency-requests')).body.data;
            assert.equal(mine.requests.length, 1);
            assert.equal(mine.requests[0].order.order_id, o.order_id);
            assert.equal((await R('GET', `/order-emergency-requests/${created.id}`)).status, 200);
            assert.equal((await O('GET', `/order-emergency-requests/${created.id}`)).status, 404);
            assert.equal((await O('GET', '/order-emergency-requests')).body.data.requests.length, 0);

            const picked = await held(other, { status: 'picked_up' });
            const late = await O('POST', '/order-emergency-requests', { body: { reason, orderId: String(picked._id) } });
            assert.equal(late.status, 409);
            assert.equal(code(late), 'AFTER_PICKUP');
        });

        test('admin: sees it (zone-scoped admins only their zones), replies, and reassigns: order off the rider, back to ready_for_pickup, not offered to them again; twice = once', async () => {
            const o = await held();
            const created = (await R('POST', '/order-emergency-requests', { body: { reason } })).body.data.request;
            const sa = A(await admin());
            const subB = A(await admin({ adminLevel: 'subadmin', role: 'Sub', permissions: ['delivery.read', 'delivery.write'], foodZoneIds: [zoneB._id] }));
            const reader = A(await admin({ adminLevel: 'subadmin', role: 'Sub', permissions: ['delivery.read'] }));

            const list = await sa('GET', '/delivery/order-emergency-requests?status=open');
            assert.equal(list.status, 200, list.text);
            assert.equal(list.body.data.requests.length, 1);
            assert.equal(list.body.data.openCount, 1);
            assert.equal(list.body.data.requests[0].deliveryPartner.name, 'Imran');
            assert.equal((await sa('GET', '/delivery/order-emergency-requests?search=imran')).body.data.requests.length, 1);
            assert.equal((await sa('GET', '/delivery/order-emergency-requests?status[$ne]=x')).status, 200);
            assert.equal((await subB('GET', '/delivery/order-emergency-requests')).body.data.requests.length, 0, 'other zone');
            assert.equal((await subB('GET', `/delivery/order-emergency-requests/${created.id}`)).status, 404);
            assert.equal((await reader('PATCH', `/delivery/order-emergency-requests/${created.id}`, { status: 'in_progress' })).status, 403);
            assert.equal((await app.call('GET', '/food/admin/delivery/order-emergency-requests', { auth: rt })).status, 403, 'a rider token is not an admin');

            const reply = await sa('PATCH', `/delivery/order-emergency-requests/${created.id}`, { status: 'in_progress', adminResponse: 'Looking for another rider' });
            assert.equal(reply.status, 200, reply.text);
            assert.equal(reply.body.data.request.status, 'in_progress');
            assert.equal((await sa('PATCH', `/delivery/order-emergency-requests/${created.id}`, { status: 'processing' })).status, 400, 'processing is internal');

            const [x, y] = await Promise.all([
                sa('PATCH', `/delivery/order-emergency-requests/${created.id}/deassign-resend`),
                sa('PATCH', `/delivery/order-emergency-requests/${created.id}/deassign-resend`),
            ]);
            const statuses = [x.status, y.status].sort();
            assert.ok(statuses[0] === 200 && [200, 409].includes(statuses[1]), `${x.text} ${y.text}`);
            assert.equal([x, y].filter((r) => r.body?.data?.reassigned).length, 1, 'reassigned once');
            const after_ = await FoodOrder.findById(o._id).lean();
            assert.equal(after_.dispatch.status, 'unassigned');
            assert.equal(after_.dispatch.deliveryPartnerId, null);
            assert.equal(after_.orderStatus, 'ready_for_pickup', 'back to the status before the rider arrived');
            assert.equal(after_.deliveryState.currentPhase, 'en_route_to_pickup');
            assert.equal(after_.dispatch.offeredTo.find((e) => String(e.partnerId) === String(rider._id)).action, 'rejected');
            assert.equal(after_.statusHistory.at(-1).byRole, 'ADMIN');
            const req = await DeliveryOrderEmergencyRequest.findById(created.id).lean();
            assert.equal(req.status, 'resolved');
            assert.equal(req.activeKey, undefined);
            assert.ok(req.deassignedAt);
            assert.equal((await sa('PATCH', `/delivery/order-emergency-requests/${created.id}/deassign-resend`)).body.data.alreadyResolved, true);
            assert.equal(await AuditLog.countDocuments({ action: 'delivery.emergency_reassign' }), 1);
            // the rider can ask again for a different order later: the key was released
            assert.equal((await R('GET', '/orders/current')).body.data.order, null);
        });

        test('reassign after the food was picked up is refused and the request goes back to in_progress with the reason; an order already handed back just resolves', async () => {
            const o = await held();
            const created = (await R('POST', '/order-emergency-requests', { body: { reason } })).body.data.request;
            await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'picked_up', 'deliveryState.pickedUpAt': new Date() } });
            const sa = A(await admin());
            const r = await sa('PATCH', `/delivery/order-emergency-requests/${created.id}/deassign-resend`);
            assert.equal(r.status, 409);
            const req = await DeliveryOrderEmergencyRequest.findById(created.id).lean();
            assert.equal(req.status, 'in_progress');
            assert.match(req.failureReason, /picked up/);
            assert.equal((await FoodOrder.findById(o._id).lean()).dispatch.deliveryPartnerId.toString(), String(rider._id));

            const o2 = await held(other);
            const c2 = (await O('POST', '/order-emergency-requests', { body: { reason } })).body.data.request;
            assert.equal((await O('PATCH', `/orders/${o2._id}/reject`, { body: { reason: 'cannot go' } })).status, 200);
            const done = await sa('PATCH', `/delivery/order-emergency-requests/${c2.id}/deassign-resend`);
            assert.equal(done.status, 200, done.text);
            assert.equal(done.body.data.reassigned, false);
            assert.equal(done.body.data.request.status, 'resolved');
        });

        test('a rider handing an order back after reaching the restaurant puts it back to ready_for_pickup (it used to stay reached_pickup with no rider, never offered again)', async () => {
            const o = await held();
            const r = await R('PATCH', `/orders/${o._id}/reject`, { body: { reason: 'family emergency' } });
            assert.equal(r.status, 200, r.text);
            const after_ = await FoodOrder.findById(o._id).lean();
            assert.equal(after_.orderStatus, 'ready_for_pickup');
            assert.equal(after_.dispatch.status, 'unassigned');
            assert.equal(after_.deliveryState.reachedPickupAt, null);
            assert.equal(after_.statusHistory.at(-1).to, 'ready_for_pickup');
            // an order released before the rider arrived keeps its status and gets no history row
            const o2 = await held(rider, { status: 'preparing' });
            await R('PATCH', `/orders/${o2._id}/reject`, { body: {} });
            const a2 = await FoodOrder.findById(o2._id).lean();
            assert.deepEqual([a2.orderStatus, a2.statusHistory.length], ['preparing', 0]);
        });
    });

    // ====================================================================================================== bill photo
    describe('bill photo at pickup', () => {
        test('multipart or base64; stored on the order; only images; only the holder; only a live order; confirm-pickup keeps only links this server issued', async () => {
            const o = await held();
            const up = await R('POST', `/orders/${o._id}/bill-photo`, { mp: multipart({}, [{ name: 'file', buffer: JPG, type: 'image/jpeg' }]) });
            assert.equal(up.status, 200, up.text);
            assert.match(up.body.data.url, /\/api\/v1\/files\/public\/pickup-bills\//);
            assert.equal((await FoodOrder.findById(o._id).lean()).deliveryState.billImageUrl, up.body.data.url);

            const b64 = await R('POST', `/orders/${o._id}/bill-photo`, { body: { base64: `data:image/png;base64,${PNG.toString('base64')}` } });
            assert.equal(b64.status, 200, b64.text);
            assert.notEqual(b64.body.data.url, up.body.data.url);

            assert.equal((await R('POST', `/orders/${o._id}/bill-photo`, { mp: multipart({}, [{ name: 'file', buffer: PDF, type: 'application/pdf' }]) })).status, 400, 'not an image');
            assert.equal((await R('POST', `/orders/${o._id}/bill-photo`, { body: {} })).status, 400);
            assert.equal((await R('POST', `/orders/${o._id}/bill-photo`, { body: { base64: 'bm90IGFuIGltYWdl' } })).status, 400);
            assert.equal((await O('POST', `/orders/${o._id}/bill-photo`, { body: { base64: PNG.toString('base64') } })).status, 404);
            assert.equal((await R('POST', '/orders/nope/bill-photo', { body: { base64: PNG.toString('base64') } })).status, 404, 'a malformed id is not found (as every rider order route)');

            const outside = await R('PATCH', `/orders/${o._id}/confirm-pickup`, { body: { billImageUrl: 'https://evil.example.com/x.png' } });
            assert.equal(outside.status, 400);
            assert.equal(code(outside), 'BAD_IMAGE');
            const ok = await R('PATCH', `/orders/${o._id}/confirm-pickup`, { body: { billImageUrl: up.body.data.url } });
            assert.equal(ok.status, 200, ok.text);
            const after_ = await FoodOrder.findById(o._id).lean();
            assert.equal(after_.orderStatus, 'picked_up');
            assert.equal(after_.deliveryState.billImageUrl, up.body.data.url);

            const done = await held(rider, { status: 'delivered' });
            const late = await R('POST', `/orders/${done._id}/bill-photo`, { body: { base64: PNG.toString('base64') } });
            assert.equal(late.status, 409);
        });
    });

    // ====================================================================================================== route
    describe('route for the current leg', () => {
        test('before pickup: to the restaurant; after: to the customer; the caller position wins over the last ping; no key = no line but the points; others 404', async () => {
            const o = await held(rider, { status: 'confirmed', lastRiderLocation: { type: 'Point', coordinates: [75.80, 22.70] } });
            const r = await R('GET', `/orders/${o._id}/route`);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.target, 'restaurant');
            assert.deepEqual(r.body.data.origin, { lat: 22.70, lng: 75.80 });
            assert.deepEqual(r.body.data.destination, { lat: 22.72, lng: 75.85 });
            assert.equal(r.body.data.polyline, '');

            const mine = await R('GET', `/orders/${o._id}/route?lat=22.71&lng=75.81&target=customer`);
            assert.equal(mine.body.data.target, 'customer');
            assert.deepEqual(mine.body.data.origin, { lat: 22.71, lng: 75.81 });
            assert.deepEqual(mine.body.data.destination, { lat: 22.75, lng: 75.88 });
            assert.equal((await R('GET', `/orders/${o._id}/route?lat=999&lng=abc&target=moon`)).body.data.target, 'restaurant', 'junk ignored');

            await FoodOrder.updateOne({ _id: o._id }, { $set: { 'deliveryState.currentPhase': 'en_route_to_delivery' }, $unset: { lastRiderLocation: '' } });
            const after_ = (await R('GET', `/orders/${o._id}/route`)).body.data;
            assert.equal(after_.target, 'customer');
            assert.deepEqual(after_.origin, { lat: 22.73, lng: 75.86 }, 'falls back to the rider position');

            assert.equal((await O('GET', `/orders/${o._id}/route`)).status, 404);
            assert.equal((await R('GET', '/orders/xyz/route')).status, 404);
        });
    });

    // ====================================================================================================== customer rating
    describe('rating the customer', () => {
        test('only after delivery, only the rider who delivered, once (also when two taps race); the customer average moves', async () => {
            const live = await held();
            const early = await R('PATCH', `/orders/${live._id}/rate-customer`, { body: { rating: 5 } });
            assert.equal(early.status, 409);
            assert.equal(code(early), 'NOT_DELIVERED');

            await Customer.collection.updateOne({ _id: customer._id }, { $set: { rating: 4, totalRatings: 1 } });
            const o = await held(rider, { status: 'delivered' });
            assert.equal((await R('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: 6 } })).status, 400);
            assert.equal((await R('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: '5' } })).status, 400, 'a string is not a rating');
            assert.equal((await R('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: 3, comment: { $gt: '' } } })).status, 400);
            assert.equal((await O('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: 1 } })).status, 404);

            const [a, b] = await Promise.all([
                R('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: 2, comment: 'Kept me waiting' } }),
                R('PATCH', `/orders/${o._id}/rate-customer`, { body: { rating: 5 } }),
            ]);
            assert.deepEqual([a.status, b.status].sort(), [200, 409]);
            const won = [a, b].find((x) => x.status === 200);
            const stored = (await FoodOrder.findById(o._id).lean()).ratings.customer;
            assert.equal(stored.rating, won.body.data.customerRating.rating);
            const c = await Customer.collection.findOne({ _id: customer._id });
            assert.equal(c.totalRatings, 2);
            assert.equal(c.rating, stored.rating === 2 ? 3 : 4.5);
            assert.equal(code([a, b].find((x) => x.status === 409)), 'ALREADY_RATED');
        });
    });

    // ====================================================================================================== incentives
    describe('incentive ladders', () => {
        /** A held order at the door, code verified: completing it is a real delivery through the real route. */
        const atDoor = (zone = zoneA) => held(rider, { status: 'reached_drop', zone, deliveryVerification: { dropOtp: { required: true, verified: true } } });
        const deliver = async (zone) => {
            const o = await atDoor(zone);
            const r = await R('PATCH', `/orders/${o._id}/complete`, { body: {} });
            assert.equal(r.status, 200, r.text);
            return o;
        };
        const paidPaise = async (id = rider._id) => (await WalletTransaction.find({ ownerId: id, key: /^incentive:/ }).lean()).reduce((t, x) => t + x.amountPaise, 0);
        const ladder = { title: 'Daily ladder', tiers: [{ fromOrders: 1, toOrders: 1, rewardAmount: 50 }, { fromOrders: 2, toOrders: 2, rewardAmount: 70.5 }] };

        test('admin sets a ladder (validated, food segment only, previous one kept as history); rider card shows progress; each tier is paid once into the wallet with a balanced ledger posting', async () => {
            const sa = A(await admin());
            assert.equal((await sa('PUT', '/incentive-rules', { tiers: [] })).status, 400);
            assert.equal((await sa('PUT', '/incentive-rules', { tiers: [{ fromOrders: 1, toOrders: 5, rewardAmount: 10 }, { fromOrders: 5, toOrders: 5, rewardAmount: 20 }] })).status, 400, 'each "to" must rise');
            assert.equal((await sa('PUT', '/incentive-rules', { tiers: [{ fromOrders: 5, toOrders: 2, rewardAmount: 10 }] })).status, 400);
            assert.equal((await sa('PUT', '/incentive-rules', { ...ladder, segment: 'taxiAndPorter' })).status, 400, 'not food');
            assert.equal((await sa('PUT', '/incentive-rules', { ...ladder, zoneId: String(new mongoose.Types.ObjectId()) })).status, 400, 'unknown zone');
            assert.equal((await sa('PUT', '/incentive-rules', { ...ladder, startsAt: '2026-01-02', endsAt: '2026-01-01' })).status, 400);
            assert.equal((await app.call('PUT', '/food/admin/incentive-rules', { auth: rt, body: ladder })).status, 403);

            const first = await sa('PUT', '/incentive-rules', { ...ladder, tiers: [{ fromOrders: 1, toOrders: 9, rewardAmount: 1 }] });
            assert.equal(first.status, 201, first.text);
            const saved = await sa('PUT', '/incentive-rules', ladder);
            assert.equal(saved.status, 201);
            const list = (await sa('GET', '/incentive-rules')).body.data;
            assert.equal(list.active.length, 1, 'the earlier ladder was turned off');
            assert.equal(list.recent.length, 2);

            const card0 = (await R('GET', '/incentives/current')).body.data;
            assert.equal(card0.completedOrders, 0);
            assert.deepEqual(card0.tiers.map((t) => [t.toOrders, t.achieved, t.credited]), [[1, false, false], [2, false, false]]);
            assert.equal(card0.totalRewardAmount, 120.5);

            await deliver();
            assert.equal(await paidPaise(), 5000);
            await deliver();
            assert.equal(await paidPaise(), 5000 + 7050);
            const card = (await R('GET', '/incentives/current')).body.data;
            assert.equal(card.completedOrders, 2);
            assert.deepEqual(card.tiers.map((t) => [t.achieved, t.credited]), [[true, true], [true, true]]);

            // replaying the check (a retry, or two deliveries finishing together) pays nothing more
            const again = await Promise.all([1, 2, 3].map(() => createRiderIncentives().onCompleted(String(rider._id), { zoneId: zoneA._id })));
            assert.equal(again.reduce((s, x) => s + x.paid, 0), 0);
            assert.equal(await paidPaise(), 12050);
            assert.equal(await DriverIncentiveCredit.countDocuments(), 2);
            const legs = await LedgerEntry.find({ kind: 'rider.incentive' }).lean();
            assert.equal(legs.length, 4);
            assert.equal(legs.filter((l) => l.direction === 'debit').reduce((s, l) => s + l.amountPaise, 0), legs.filter((l) => l.direction === 'credit').reduce((s, l) => s + l.amountPaise, 0));
            assert.equal((await R('GET', '/incentives/current', { auth: ot })).body.data.completedOrders, 0, 'another rider has their own count');
        });

        test('a zone ladder beats the default one, and the default one does not count that zone; turning a ladder off removes the card', async () => {
            const sa = A(await admin());
            const def = (await sa('PUT', '/incentive-rules', { title: 'Default', tiers: [{ fromOrders: 1, toOrders: 2, rewardAmount: 10 }] })).body.data;
            await sa('PUT', '/incentive-rules', { title: 'Zone A', zoneId: String(zoneA._id), tiers: [{ fromOrders: 1, toOrders: 2, rewardAmount: 100 }] });
            await deliver(zoneA);
            const card = (await R('GET', '/incentives/current')).body.data;
            assert.deepEqual([card.title, card.completedOrders], ['Zone A', 1]);
            await deliver(zoneB);
            assert.equal(await paidPaise(), 0, 'the default ladder counts only zone B (1 of 2), not the zone A order');
            await deliver(zoneA);
            assert.equal(await paidPaise(), 10000, 'zone A ladder reached');
            await deliver(zoneB);
            assert.equal(await paidPaise(), 11000, 'default ladder reached with two zone B orders');

            assert.equal((await sa('DELETE', `/incentive-rules/${def.id}`)).status, 200);
            assert.equal((await DriverIncentiveRule.findById(def.id).lean()).isActive, false);
            assert.equal((await sa('DELETE', `/incentive-rules/${def.id}?permanent=1`)).body.data.deleted, true);
            assert.equal(await DriverIncentiveRule.countDocuments({ _id: def.id }), 0);
            assert.equal((await sa('DELETE', '/incentive-rules/bad')).status, 400);
            await DriverIncentiveRule.updateMany({}, { $set: { isActive: false } });
            assert.equal((await R('GET', '/incentives/current')).body.data, null);
        });

        test('the old earning-addons path answers like earning-extras', async () => {
            const a = await R('GET', '/earning-addons/active');
            const b = await R('GET', '/earning-extras/active');
            assert.equal(a.status, 200);
            assert.deepEqual(a.body.data, b.body.data);
        });
    });
    // ====================================================================================================== earning add-ons
    describe('earning add-ons', () => {
        const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
        const inDays = (d) => new Date(Date.now() + 5.5 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
        const offer = (over = {}) => ({ title: 'Weekend 2 orders', requiredOrders: 2, earningAmount: 150, startDate: today(), endDate: inDays(3), ...over });
        const deliverFor = async (partner, token) => {
            const o = await held(partner, { status: 'reached_drop', deliveryVerification: { dropOtp: { required: true, verified: true } } });
            const r = await app.call('PATCH', `/food/delivery/orders/${o._id}/complete`, { auth: token, body: {} });
            assert.equal(r.status, 200, r.text);
        };
        const addonPaid = async (id = rider._id) => (await WalletTransaction.find({ ownerId: id, key: /^earning-addon:/ }).lean()).reduce((t, x) => t + x.amountPaise, 0);

        test('admin manages offers (validated; a date-only end includes that IST day); rider sees live ones with progress; reaching the target records a pending completion; credit pays once; cancel is refused after credit', async () => {
            const sa = A(await admin());
            assert.equal((await sa('POST', '/delivery/earning-addons', offer({ title: '' }))).status, 400);
            assert.equal((await sa('POST', '/delivery/earning-addons', offer({ requiredOrders: 0 }))).status, 400);
            assert.equal((await sa('POST', '/delivery/earning-addons', offer({ earningAmount: -5 }))).status, 400);
            assert.equal((await sa('POST', '/delivery/earning-addons', offer({ endDate: 'soon' }))).status, 400);
            assert.equal((await sa('POST', '/delivery/earning-addons', offer({ startDate: inDays(2), endDate: inDays(1) }))).status, 400);
            const c = await sa('POST', '/delivery/earning-addons', offer());
            assert.equal(c.status, 201, c.text);
            const id = c.body.data.earningAddon.id;
            const end = new Date(c.body.data.earningAddon.endDate);
            assert.equal(new Date(end.getTime() + 5.5 * 3600_000).toISOString().slice(11, 23), '23:59:59.999', 'end of that IST day');
            const listed = (await sa('GET', '/delivery/earning-addons')).body.data.earningAddons;
            assert.deepEqual([listed.length, listed[0].isValid, listed[0].status], [1, true, 'active']);

            let view = (await R('GET', '/earning-addons/active')).body.data;
            assert.deepEqual([view.offers.length, view.activeOffer.currentOrders, view.activeOffer.targetOrders, view.activeOffer.rewardStatus], [1, 0, 2, null]);
            await deliverFor(rider, rt);
            assert.equal((await FoodEarningAddonHistory.countDocuments()), 0, 'one of two');
            await deliverFor(rider, rt);
            view = (await R('GET', '/earning-extras/active')).body.data;
            assert.deepEqual([view.activeOffer.currentOrders, view.activeOffer.achieved, view.activeOffer.rewardStatus], [2, true, 'pending']);
            assert.equal((await FoodEarningAddon.findById(id).lean()).currentRedemptions, 1);

            const hist = (await sa('GET', '/delivery/earning-addon-history?status=pending')).body.data;
            assert.equal(hist.history.length, 1);
            assert.deepEqual([hist.history[0].deliveryman, hist.history[0].offerTitle, hist.history[0].ordersCompleted], ['Imran', 'Weekend 2 orders', 2]);
            const hid = hist.history[0].id;

            const deliveryOnly = A(await admin({ adminLevel: 'subadmin', role: 'Sub', permissions: ['delivery.read', 'delivery.write'] }));
            assert.equal((await deliveryOnly('POST', `/delivery/earning-addon-history/${hid}/credit`, {})).status, 403, 'paying needs wallet access');
            const [x, y] = await Promise.all([sa('POST', `/delivery/earning-addon-history/${hid}/credit`, { notes: 'ok' }), sa('POST', `/delivery/earning-addon-history/${hid}/credit`, {})]);
            assert.deepEqual([x.status, y.status], [200, 200]);
            assert.equal([x, y].filter((r) => r.body.data.changed).length, 1);
            assert.equal(await addonPaid(), 15000, 'paid once');
            const legs = await LedgerEntry.find({ kind: 'rider.earning_addon' }).lean();
            assert.deepEqual(legs.map((l) => [l.direction, l.amountPaise]).sort(), [['credit', 15000], ['debit', 15000]]);
            assert.equal((await sa('POST', `/delivery/earning-addon-history/${hid}/credit`, {})).body.data.changed, false);
            assert.equal(await addonPaid(), 15000);
            assert.equal((await sa('POST', `/delivery/earning-addon-history/${hid}/cancel`, { reason: 'late' })).status, 409);
            assert.equal((await R('GET', '/earning-addons/active')).body.data.activeOffer.rewardStatus, 'credited');
            assert.equal(await AuditLog.countDocuments({ action: 'delivery.earning_addon_credit' }), 1);
        });

        test('the cap holds when riders finish together; a cancelled completion is final for that rider and frees the slot; inactive and full offers leave the rider list; delete waits for pending ones', async () => {
            const sa = A(await admin());
            const id = (await sa('POST', '/delivery/earning-addons', offer({ requiredOrders: 1, maxRedemptions: 1 }))).body.data.earningAddon.id;
            // both riders have delivered before anyone checked
            for (const p of [rider, other]) await held(p, { status: 'delivered', deliveryState: { deliveredAt: new Date(), currentPhase: 'completed' } });
            const [a, b] = await Promise.all([
                sa('POST', '/delivery/earning-addon-completions/check', { deliveryPartnerId: String(rider._id) }),
                sa('POST', '/delivery/earning-addon-completions/check', { deliveryPartnerId: String(other._id) }),
            ]);
            assert.equal(a.body.data.completionsFound + b.body.data.completionsFound, 1, 'one slot');
            assert.equal(await FoodEarningAddonHistory.countDocuments(), 1);
            assert.equal((await FoodEarningAddon.findById(id).lean()).currentRedemptions, 1);
            const winner = (await FoodEarningAddonHistory.findOne().lean());
            const loserToken = String(winner.deliveryPartnerId) === String(rider._id) ? ot : rt;
            assert.equal((await app.call('GET', '/food/delivery/earning-addons/active', { auth: loserToken })).body.data.offers.length, 0, 'full: nothing to earn');

            assert.equal((await sa('DELETE', `/delivery/earning-addons/${id}`)).status, 409, 'pending completion');
            assert.equal((await sa('POST', `/delivery/earning-addon-history/${winner._id}/cancel`, { reason: 'Fake orders' })).status, 200);
            assert.equal((await FoodEarningAddon.findById(id).lean()).currentRedemptions, 0, 'slot given back');
            const again = await sa('POST', '/delivery/earning-addon-completions/check', { deliveryPartnerId: 'all' });
            assert.equal(again.body.data.completionsFound, 1, 'the other rider gets the freed slot');
            assert.equal(await FoodEarningAddonHistory.countDocuments({ deliveryPartnerId: winner.deliveryPartnerId }), 1, 'cancelled is final: not recreated');
            assert.equal((await sa('POST', '/delivery/earning-addon-completions/check', { deliveryPartnerId: 'nope' })).status, 400);

            assert.equal((await sa('PATCH', `/delivery/earning-addons/${id}/status`, { status: 'inactive' })).status, 200);
            assert.equal((await R('GET', '/earning-addons/active')).body.data.offers.length, 0);
            assert.equal((await sa('PATCH', `/delivery/earning-addons/${id}/status`, { status: 'paused' })).status, 400);
            const edited = await sa('PATCH', `/delivery/earning-addons/${id}`, offer({ title: 'Renamed', requiredOrders: 3 }));
            assert.equal(edited.body.data.earningAddon.title, 'Renamed');
            const pend = await FoodEarningAddonHistory.findOne({ status: 'pending' }).lean();
            await sa('POST', `/delivery/earning-addon-history/${pend._id}/cancel`, {});
            assert.equal((await sa('DELETE', `/delivery/earning-addons/${id}`)).status, 200);
            assert.equal((await sa('DELETE', `/delivery/earning-addons/${id}`)).status, 404);
            assert.equal((await sa('GET', '/delivery/earning-addon-history')).body.data.history[0].offerTitle, '(deleted offer)');
        });
    });

    // ====================================================================================================== reverify
    describe('a rejected rider sends the application back for review', () => {
        const PH = '9877100055';
        const signIn = async () => {
            await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone: PH } });
            return app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone: PH, otp: app.lastCode() } });
        };

        test('proven by the phone code (no token); rejected -> pending once; documents kept unless new ones are sent; pending or approved riders are refused', async () => {
            await FoodDeliveryPartner.create({
                phone: PH, name: 'Rejected Rider', status: 'rejected', rejectionReason: 'Blurry licence', rejectedAt: new Date(),
                profilePhoto: 'http://localhost/api/v1/files/public/rider-photo/a.png', aadharPhoto: 'private/rider-docs/a.jpg', drivingLicensePhoto: 'private/rider-docs/c.jpg', rcPhoto: 'private/rider-docs/d.jpg', vehicleFrontPhoto: 'private/rider-docs/e.jpg', vehicleBackPhoto: 'private/rider-docs/f.jpg',
            });
            const noProof = await P('POST', '/reverify', { body: { phone: PH } });
            assert.equal(noProof.status, 403);
            assert.equal(code(noProof), 'PHONE_NOT_VERIFIED');

            const s = await signIn();
            assert.equal(s.body.data.isRejected, true);
            const r = await P('POST', '/reverify', { mp: multipart({ phone: PH }, [{ name: 'drivingLicensePhoto', buffer: JPG, type: 'image/jpeg' }]) });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.status, 'pending');
            const doc = await FoodDeliveryPartner.findOne({ phone: PH }).lean();
            assert.deepEqual([doc.status, doc.rejectionReason, doc.rejectedAt], ['pending', '', null]);
            assert.notEqual(doc.drivingLicensePhoto, 'private/rider-docs/c.jpg', 'new licence photo stored');
            assert.match(doc.drivingLicensePhoto, /^private\//);
            assert.equal(doc.aadharPhoto, 'private/rider-docs/a.jpg', 'others kept');
            assert.equal((await P('POST', '/reverify', { body: { phone: PH } })).status, 403, 'the code was used');

            await signIn(); // pending: no proof granted
            assert.equal((await P('POST', '/reverify', { body: { phone: PH } })).status, 403);
            await FoodDeliveryPartner.updateOne({ phone: PH }, { $set: { status: 'rejected' } });
            await signIn();
            await FoodDeliveryPartner.updateOne({ phone: PH }, { $set: { status: 'approved' } });
            const approved = await P('POST', '/reverify', { body: { phone: PH } });
            assert.equal(approved.status, 409);
            assert.equal(code(approved), 'NOT_REJECTED');
            assert.equal((await P('POST', '/reverify', { body: { phone: 'abc' } })).status, 400);
        });

        test('the admin turns away specific photos: the rider sees which and why, only those can be sent again, the rest stay as accepted', async () => {
            const PH2 = '9877100056';
            const row = await FoodDeliveryPartner.create({
                phone: PH2, name: 'Targeted', status: 'pending',
                profilePhoto: 'http://localhost/api/v1/files/public/rider-photo/a.png', aadharPhoto: 'private/rider-docs/a.jpg', drivingLicensePhoto: 'private/rider-docs/c.jpg',
                rcPhoto: 'private/rider-docs/d.jpg', vehicleFrontPhoto: 'private/rider-docs/e.jpg', vehicleBackPhoto: 'private/rider-docs/f.jpg',
            });
            const sa = A(await admin());
            assert.equal((await sa('PATCH', `/delivery/${row._id}/reject`, {})).status, 400, 'a reason or photos are needed');
            assert.equal((await sa('PATCH', `/delivery/${row._id}/reject`, { docs: [{ key: 'passport', reason: 'no good' }] })).status, 400, 'unknown photo');
            const rej = await sa('PATCH', `/delivery/${row._id}/reject`, { docs: [{ key: 'rcPhoto', reason: 'RC is cut off' }, { key: 'vehicleBackPhoto', reason: 'Number plate not visible' }] });
            assert.equal(rej.status, 200, rej.text);
            const saved = await FoodDeliveryPartner.findById(row._id).lean();
            assert.deepEqual(saved.rejectedDocs.map((d) => d.key), ['rcPhoto', 'vehicleBackPhoto']);
            assert.match(saved.rejectionReason, /RC is cut off/);

            const login = async () => {
                await app.call('POST', '/food/auth/delivery/request-otp', { body: { phone: PH2 } });
                return app.call('POST', '/food/auth/delivery/verify-otp', { body: { phone: PH2, otp: app.lastCode() } });
            };
            const s = await login();
            assert.equal(s.body.data.isRejected, true);
            assert.deepEqual(s.body.data.deliveryPartner.rejectedDocs.map((d) => d.key), ['rcPhoto', 'vehicleBackPhoto']);
            assert.equal(s.body.data.deliveryPartner.rejectedDocs[0].reason, 'RC is cut off');

            // only one of the two turned-away photos: refused, nothing changes
            const half = await P('POST', '/reverify', { mp: multipart({ phone: PH2 }, [{ name: 'rcPhoto', buffer: JPG, type: 'image/jpeg' }]) });
            assert.equal(half.status, 400, half.text);
            assert.equal(code(half), 'DOCUMENTS_MISSING');
            assert.equal((await FoodDeliveryPartner.findById(row._id).lean()).status, 'rejected');

            // an accepted photo cannot be swapped here: it is ignored while the turned-away ones are replaced
            const ok = await P('POST', '/reverify', { mp: multipart({ phone: PH2 }, [
                { name: 'rcPhoto', buffer: JPG, type: 'image/jpeg' }, { name: 'vehicleBackPhoto', buffer: JPG, type: 'image/jpeg' }, { name: 'aadharPhoto', buffer: JPG, type: 'image/jpeg' },
            ]) });
            assert.equal(ok.status, 200, ok.text);
            const after = await FoodDeliveryPartner.findById(row._id).lean();
            assert.deepEqual([after.status, after.rejectedDocs.length, after.rejectionReason], ['pending', 0, '']);
            assert.notEqual(after.rcPhoto, 'private/rider-docs/d.jpg');
            assert.notEqual(after.vehicleBackPhoto, 'private/rider-docs/f.jpg');
            assert.equal(after.aadharPhoto, 'private/rider-docs/a.jpg', 'accepted photo untouched');
            assert.equal(after.vehicleFrontPhoto, 'private/rider-docs/e.jpg');
        });
    });

    // ====================================================================================================== rider referral
    describe('rider referral reward', () => {
        const applicant = (phone, over = {}) => FoodDeliveryPartner.create({ phone, name: `Applicant ${phone}`, status: 'pending', referredBy: rider._id, ...over });
        const referralPaid = async () => (await WalletTransaction.find({ ownerId: rider._id, key: /^referral:DELIVERY_PARTNER:/ }).lean()).reduce((t, x) => t + x.amountPaise, 0);

        test('paid to the referrer when the admin approves the new rider, once; the cap holds under parallel approvals; every decision is logged; never blocks the approval', async () => {
            await writeFoodReferralSettings({ referralRewardDelivery: 30, referralLimitDelivery: 2 });
            const sa = A(await admin());
            const b1 = await applicant('9877200001');
            const ok1 = await sa('PATCH', `/delivery/${b1._id}/approve`);
            assert.equal(ok1.status, 200, ok1.text);
            assert.equal(ok1.body.data.referral.status, 'credited');
            assert.equal(await referralPaid(), 3000);
            assert.equal((await FoodDeliveryPartner.findById(rider._id).lean()).referralCount, 1);
            assert.equal((await sa('PATCH', `/delivery/${b1._id}/approve`)).body.data.changed, false);
            await sa('PATCH', `/delivery/${b1._id}/reject`, { reason: 'test reject' });
            await sa('PATCH', `/delivery/${b1._id}/approve`);
            assert.equal(await referralPaid(), 3000, 're-approval pays nothing more');

            const [b2, b3] = await Promise.all([applicant('9877200002'), applicant('9877200003')]);
            const both = await Promise.all([sa('PATCH', `/delivery/${b2._id}/approve`), sa('PATCH', `/delivery/${b3._id}/approve`)]);
            assert.deepEqual(both.map((r) => r.status), [200, 200], 'approval never blocked');
            assert.equal(await referralPaid(), 6000, 'cap of 2 rewards');
            const logs = await FoodReferralLog.find({ role: 'DELIVERY_PARTNER' }).lean();
            assert.equal(logs.length, 3);
            assert.deepEqual(logs.map((l) => l.status).sort(), ['credited', 'credited', 'rejected']);
            assert.equal(logs.find((l) => l.status === 'rejected').reason, 'limit_reached');
            const legs = await LedgerEntry.find({ kind: 'rider.referral' }).lean();
            assert.equal(legs.reduce((t, l) => t + (l.direction === 'credit' ? l.amountPaise : -l.amountPaise), 0), 0, 'balanced');

            const stats = (await R('GET', '/referrals/stats')).body.data;
            assert.deepEqual([stats.rewardAmount, stats.referralCount, stats.totalReferralEarnings, stats.stats.totalReferrals], [30, 2, 60, 3]);

            // reward switched off: logged as rejected, approval still fine
            await writeFoodReferralSettings({ referralRewardDelivery: 0 });
            const b4 = await applicant('9877200004');
            assert.equal((await sa('PATCH', `/delivery/${b4._id}/approve`)).body.data.referral.reason, 'reward_disabled');
        });

        test('one reward per phone ever; a referrer who is no longer active earns nothing', async () => {
            await writeFoodReferralSettings({ referralRewardDelivery: 25, referralLimitDelivery: 10 });
            const sa = A(await admin());
            const b1 = await applicant('9877300001');
            await sa('PATCH', `/delivery/${b1._id}/approve`);
            // the same person closes the account and signs up again with the same phone
            await FoodDeliveryPartner.updateOne({ _id: b1._id }, { $set: { deletedAt: new Date(), phone: 'deleted:1' } });
            const again = await applicant('9877300001');
            assert.equal((await sa('PATCH', `/delivery/${again._id}/approve`)).body.data.referral.reason, 'phone_already_rewarded');
            await FoodDeliveryPartner.updateOne({ _id: rider._id }, { $set: { status: 'deactivated' } });
            const b2 = await applicant('9877300002');
            assert.equal((await sa('PATCH', `/delivery/${b2._id}/approve`)).body.data.referral.reason, 'referrer_not_active');
            assert.equal(await referralPaid(), 2500);
        });
    });
});
