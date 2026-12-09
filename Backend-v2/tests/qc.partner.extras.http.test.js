import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, PDF } from './helpers/qcPartnerHarness.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCAddon } from '../src/verticals/quickCommerce/domains/menu/addon.model.js';
import { QCOffer } from '../src/verticals/quickCommerce/domains/offers/offers.models.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { QCFeeSettings } from '../src/verticals/quickCommerce/domains/admin/feeSettings.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { FeedbackExperience } from '../src/verticals/quickCommerce/domains/admin/engage.models.js';
import { LandingSettings } from '../src/core/content/cms.models.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { setWalletBalance } from './helpers/wallet.js';
import { Wallet } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { Counter } from '../src/core/counters/counter.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Notification, notify } from '../src/core/notifications/inbox.js';
import { PushOutbox } from '../src/core/notifications/push.js';
import { settings } from '../src/core/settings/resolver.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('restaurant partner: media, feedback, rider re-notify, old path names, push and inbox extras (real app, real replica set)', () => {
    let db; let app; let a; let b; let ta; let tb; let zone; let seq = 0;
    before(async () => {
        db = await startTestDb();
        await Promise.all([QCSeller.init(), QCOffer.init(), QCOrder.init(), QCItem.init(), QCDeliveryPartner.init(), Customer.init(), CustomerWallet.init(),
            Wallet.init(), LedgerEntry.init(), IdempotencyKey.init(), Counter.init(), AuthSession.init(), Notification.init(), PushOutbox.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        settings.invalidateCache();
        zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        a = await makeRestaurant({ restaurantName: 'Spice Garden', location: point(75.86, 22.72), zoneId: zone._id, coverImages: ['https://cdn.example.com/old-cover.jpg'] });
        b = await makeRestaurant({ restaurantName: 'Other Place', location: point(75.87, 22.73), zoneId: zone._id });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
        tb = signAccessToken({ userId: String(b._id), role: 'RESTAURANT' });
    });

    const A = (method, path, opts = {}) => app.call(method, `/qc/restaurant${path}`, { auth: ta, ...opts });
    const B = (method, path, opts = {}) => app.call(method, `/qc/restaurant${path}`, { auth: tb, ...opts });
    const PUB = (path) => app.call('GET', `/qc/restaurant${path}`);
    const code = (r) => r.body?.code ?? r.body?.error?.code;
    const png = (name = 'files', n = 1) => Array.from({ length: n }, (_, i) => ({ name, filename: `p${i}.png`, buffer: PNG }));

    // ====================================================================================================== media
    describe('media: cover photo and premises gallery', () => {
        test('GET /media falls back to the first legacy cover image and starts with an empty gallery', async () => {
            const r = await A('GET', '/media');
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(r.body.data, { coverImage: 'https://cdn.example.com/old-cover.jpg', galleryImages: [], maxGalleryImages: 10 });
        });

        test('cover upload replaces the main cover and does NOT send an approved restaurant back to review', async () => {
            const r = await A('POST', '/media/cover-image', { mp: multipart({}, png('file')) });
            assert.equal(r.status, 200, r.text);
            assert.match(r.body.data.coverImage, /restaurant-cover/);
            const doc = await QCSeller.findById(a._id).lean();
            assert.equal(doc.coverImage, r.body.data.coverImage);
            assert.equal(doc.status, 'approved');
            assert.equal((await A('GET', '/media')).body.data.coverImage, doc.coverImage);
        });

        test('cover upload without a file, or with a PDF, is 400 and changes nothing', async () => {
            assert.equal((await A('POST', '/media/cover-image', { mp: multipart({ x: '1' }) })).status, 400);
            const pdf = await A('POST', '/media/cover-image', { mp: multipart({}, [{ name: 'file', filename: 'a.pdf', buffer: PDF, type: 'application/pdf' }]) });
            assert.ok(pdf.status >= 400 && pdf.status < 500, pdf.text);
            assert.equal((await QCSeller.findById(a._id).lean()).coverImage, '');
        });

        test('gallery: append, report the photos past the 10 limit as skipped, then refuse when full', async () => {
            const r1 = await A('POST', '/media/gallery', { mp: multipart({}, png('files', 3)) });
            assert.equal(r1.status, 201, r1.text);
            assert.equal(r1.body.data.galleryImages.length, 3);
            assert.equal(r1.body.data.skipped, 0);
            const r2 = await A('POST', '/media/gallery', { mp: multipart({}, png('files', 9)) });
            assert.equal(r2.status, 201, r2.text);
            assert.equal(r2.body.data.galleryImages.length, 10);
            assert.equal(r2.body.data.uploaded.length, 7);
            assert.equal(r2.body.data.skipped, 2);
            const r3 = await A('POST', '/media/gallery', { mp: multipart({}, png('files', 1)) });
            assert.equal(r3.status, 409);
            assert.equal(code(r3), 'GALLERY_FULL');
            assert.equal((await QCSeller.findById(a._id).lean()).galleryImages.length, 10);
        });

        test('two gallery uploads racing cannot push the gallery past the limit', async () => {
            await QCSeller.updateOne({ _id: a._id }, { $set: { galleryImages: Array.from({ length: 9 }, (_, i) => `https://cdn.example.com/g${i}.jpg`) } });
            const [x, y] = await Promise.all([A('POST', '/media/gallery', { mp: multipart({}, png()) }), A('POST', '/media/gallery', { mp: multipart({}, png()) })]);
            assert.deepEqual([x.status, y.status].sort(), [201, 409]);
            assert.equal((await QCSeller.findById(a._id).lean()).galleryImages.length, 10);
        });

        test('gallery delete takes the url in the body; an unknown url or another restaurant\'s photo is 404', async () => {
            const up = await A('POST', '/media/gallery', { mp: multipart({}, png('files', 2)) });
            const [first, second] = up.body.data.galleryImages;
            assert.equal((await A('DELETE', '/media/gallery', { body: {} })).status, 400);
            assert.equal((await A('DELETE', '/media/gallery', { body: { imageUrl: 'https://cdn.example.com/nope.jpg' } })).status, 404);
            assert.equal((await B('DELETE', '/media/gallery', { body: { imageUrl: first } })).status, 404, 'B cannot touch A\'s gallery');
            const del = await A('DELETE', '/media/gallery', { body: { imageUrl: first } });
            assert.equal(del.status, 200, del.text);
            assert.deepEqual(del.body.data.galleryImages, [second]);
            assert.equal(del.body.data.deleted, first);
        });

        test('media routes need a restaurant sign-in', async () => {
            assert.equal((await app.call('GET', '/qc/restaurant/media')).status, 401);
            const user = signAccessToken({ userId: String((await Customer.create({ phone: '9400000099', name: 'C' }))._id), role: 'USER' });
            assert.equal((await app.call('GET', '/qc/restaurant/media', { auth: user })).status, 403);
        });
    });

    // ====================================================================================================== account
    describe('DELETE /current (old alias of closing the account)', () => {
        test('closes the account like DELETE /profile/account, then the token stops working', async () => {
            const r = await A('DELETE', '/current');
            assert.equal(r.status, 200, r.text);
            const doc = await QCSeller.findById(a._id).lean();
            assert.ok(doc.deletedAt);
            assert.equal(doc.isAcceptingOrders, false);
            // the sign-in check remembers an account for 15 s: right after closing it is a 404 from the service, later a 401
            assert.ok([401, 404].includes((await A('GET', '/current')).status));
        });

        test('is refused while an order is still open', async () => {
            await QCOrder.collection.insertOne({ restaurantId: a._id, userId: b._id, orderStatus: 'preparing', order_id: 'X1', createdAt: new Date() });
            const r = await A('DELETE', '/current');
            assert.equal(r.status, 409);
            assert.equal(code(r), 'OPEN_ORDERS');
            assert.equal((await QCSeller.findById(a._id).lean()).deletedAt, null);
        });
    });

    // ====================================================================================================== feedback
    describe('POST /feedback-experience', () => {
        test('stores a restaurant row the admin report can read, with module and owner taken from the token', async () => {
            const r = await A('POST', '/feedback-experience', { body: { rating: 4, comment: 'Rated 8/10', module: 'user', userId: String(b._id) } });
            assert.equal(r.status, 201, r.text);
            const rows = await FeedbackExperience.find().lean();
            assert.equal(rows.length, 1);
            assert.equal(rows[0].module, 'restaurant');
            assert.equal(String(rows[0].userId), String(a._id));
            assert.equal(String(rows[0].restaurantId), String(a._id));
            assert.equal(rows[0].rating, 4);
            assert.equal(rows[0].comment, 'Rated 8/10');
            assert.equal(r.body.data.feedback.module, 'restaurant');
        });

        test('keeps the category the partner picked (trimmed, up to 60 characters); none is stored as empty', async () => {
            const r = await A('POST', '/feedback-experience', { body: { rating: 5, comment: 'Smooth', category: '  Order Processing ' } });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.feedback.category, 'Order Processing');
            assert.equal((await FeedbackExperience.findOne().lean()).category, 'Order Processing');
            assert.equal((await A('POST', '/feedback-experience', { body: { rating: 4, category: 'x'.repeat(61) } })).status, 400);
            const plain = await A('POST', '/feedback-experience', { body: { rating: 4 } });
            assert.equal(plain.body.data.feedback.category, '');
        });

        test('a rating outside 1-5, a fraction or no rating is 400 and stores nothing', async () => {
            for (const rating of [0, 6, 2.5, 'abc', null, undefined]) {
                assert.equal((await A('POST', '/feedback-experience', { body: { rating } })).status, 400, `rating ${rating}`);
            }
            assert.equal((await A('POST', '/feedback-experience', { body: { rating: 3, comment: 'x'.repeat(2001) } })).status, 400);
            assert.equal(await FeedbackExperience.countDocuments(), 0);
            assert.equal((await app.call('POST', '/qc/restaurant/feedback-experience', { body: { rating: 3 } })).status, 401);
        });
    });

    // ====================================================================================================== old names
    describe('old path names the apps use', () => {
        test('/my-offers is the same coupon list as /my-deals (create, status, delete, scoped to the owner)', async () => {
            const body = { couponCode: `SAVE${(seq += 1)}`, discountType: 'percentage', discountValue: 10, minOrderValue: 100, maxDiscount: 50 };
            const c = await A('POST', '/my-offers', { body });
            assert.equal(c.status, 201, c.text);
            const viaDeals = await A('GET', '/my-deals');
            const viaOffers = await A('GET', '/my-offers');
            assert.equal(viaOffers.status, 200);
            assert.deepEqual(viaOffers.body.data, viaDeals.body.data);
            const id = String((await QCOffer.findOne({ couponCode: body.couponCode }).lean())._id);
            assert.equal((await B('DELETE', `/my-offers/${id}`)).status, 404, 'another restaurant cannot delete it');
            assert.equal((await A('PATCH', `/my-offers/${id}/status`, { body: { status: 'paused' } })).status, 200);
            assert.equal((await A('DELETE', `/my-offers/${id}`)).status, 200);
        });

        test('/addons is the same add-on CRUD as /item-extras, scoped to the owner', async () => {
            const c = await A('POST', '/addons', { body: { name: 'Extra Cheese', price: 40 } });
            assert.equal(c.status, 201, c.text);
            const one = await A('GET', '/addons'); const two = await A('GET', '/item-extras');
            assert.equal(one.status, 200);
            assert.deepEqual(one.body.data, two.body.data);
            const id = String((await QCAddon.findOne({ restaurantId: a._id }).lean())._id);
            assert.equal((await B('DELETE', `/addons/${id}`)).status, 404, 'another restaurant cannot delete it');
            assert.equal((await A('PATCH', `/addons/${id}`, { body: { price: 45 } })).status, 200);
            assert.equal((await A('DELETE', `/addons/${id}`)).status, 200);
        });

        test('public /offers answers like /deals and /restaurants/:id/addons like /item-extras, without a sign-in', async () => {
            await QCOffer.create({ couponCode: 'WELCOME', discountType: 'flat-price', discountValue: 50, status: 'active', restaurantScope: 'all' });
            const deals = await PUB('/deals'); const offers = await PUB('/offers');
            assert.equal(offers.status, 200, offers.text);
            assert.deepEqual(offers.body.data, deals.body.data);
            assert.equal(offers.body.data.allOffers.length, 1);
            await QCAddon.create({ restaurantId: a._id, approvalStatus: 'approved', draft: { name: 'Cheese', price: 30 }, published: { name: 'Cheese', price: 30 } });
            const x = await PUB(`/restaurants/${a._id}/item-extras`); const y = await PUB(`/restaurants/${a._id}/addons`);
            assert.equal(y.status, 200, y.text);
            assert.deepEqual(y.body.data, x.body.data);
            assert.equal(y.body.data.addons.length, 1);
            assert.equal((await PUB(`/restaurants/${b._id}0/addons`)).status, 404);
        });
    });

    // ====================================================================================================== public dish feed
    describe('GET /public/foods', () => {
        test('approved, listed dishes of approved restaurants only; out-of-stock is sent greyed out; zone filter works', async () => {
            const pending = await makeRestaurant({ status: 'pending' });
            const otherZone = await QCZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) });
            const far = await makeRestaurant({ zoneId: otherZone._id, location: point(77.4, 23.2) }); // a store customers see has a zone and a map position (Q48)
            await makeItem(a._id, { name: 'Paneer Tikka', price: 220 });
            await makeItem(a._id, { name: 'Sold Out Soup', price: 120, isAvailable: false });
            await makeItem(a._id, { name: 'Delisted', price: 90, isActive: false });
            await makeItem(a._id, { name: 'Waiting', price: 90, approvalStatus: 'pending' });
            await makeItem(pending._id, { name: 'Hidden Kitchen Dish', price: 90 });
            await makeItem(far._id, { name: 'Bhopal Poha', price: 60 });
            const all = await PUB('/public/foods');
            assert.equal(all.status, 200, all.text);
            const names = all.body.data.foods.map((f) => f.name).sort();
            assert.deepEqual(names, ['Bhopal Poha', 'Paneer Tikka', 'Sold Out Soup']);
            const soup = all.body.data.foods.find((f) => f.name === 'Sold Out Soup');
            assert.equal(soup.isAvailable, false);
            assert.equal(soup.restaurantName, 'Spice Garden');
            const zoned = await PUB(`/public/foods?zoneId=${zone._id}`);
            assert.deepEqual(zoned.body.data.foods.map((f) => f.name).sort(), ['Paneer Tikka', 'Sold Out Soup']);
            assert.equal(zoned.body.data.total, 2);
        });

        test('a delivery point shows only the products of stores that serve it; outside every zone the feed says so', async () => {
            const otherZone = await QCZone.create({ name: 'Bhopal', coordinates: box(23.1, 23.3, 77.3, 77.5) });
            const far = await makeRestaurant({ zoneId: otherZone._id, location: point(77.4, 23.2) });
            await makeItem(a._id, { name: 'Indore Atta', price: 60 });
            await makeItem(far._id, { name: 'Bhopal Poha', price: 60 });
            const names = async (query) => (await PUB(`/public/foods${query}`)).body.data.foods.map((f) => f.name);
            assert.deepEqual(await names('?lat=22.72&lng=75.86'), ['Indore Atta']);
            assert.deepEqual(await names('?lat=23.2&lng=77.4'), ['Bhopal Poha']);
            const nowhere = (await PUB('/public/foods?lat=19.07&lng=72.87')).body.data;
            assert.deepEqual([nowhere.foods.length, nowhere.total, nowhere.serviceable], [0, 0, false]);
            assert.match(nowhere.message, /\S/);
        });

        test('category keywords match dish or category name; regex characters are literal', async () => {
            await makeItem(a._id, { name: 'Chicken Biryani', price: 250, categoryName: 'Biryani' });
            await makeItem(a._id, { name: 'Veg Pulao', price: 180, categoryName: 'Rice & Biryani' });
            await makeItem(a._id, { name: 'Cold Coffee', price: 120, categoryName: 'Beverages' });
            const r = await PUB('/public/foods?categorySlug=biryani');
            assert.deepEqual(r.body.data.foods.map((f) => f.name).sort(), ['Chicken Biryani', 'Veg Pulao']);
            assert.equal((await PUB('/public/foods?category=.*')).body.data.foods.length, 0);
            assert.equal((await PUB('/public/foods?categorySlug=all')).body.data.foods.length, 3);
        });

        test('99 store = admin flag AND price under the landing ceiling; under-250 is a price band; cheapest size counts', async () => {
            await makeItem(a._id, { name: 'Flagged 89', price: 89, showIn99Store: true });
            await makeItem(a._id, { name: 'Flagged 199', price: 199, showIn99Store: true });
            await makeItem(a._id, { name: 'Unflagged 49', price: 49 });
            await makeItem(a._id, { name: 'Excluded 79', price: 79, showIn99Store: true, ninetyNineStoreExcluded: true });
            await makeItem(a._id, { name: 'Pizza Sizes', price: 400, basePrice: 450, variantsEnabled: true, variants: [{ name: 'Small', price: 240 }, { name: 'Large', price: 400 }] });
            const s99 = await PUB('/public/foods?promo=99-store');
            assert.deepEqual(s99.body.data.foods.map((f) => f.name), ['Flagged 89']);
            await LandingSettings.create({ _id: 'landing', ninetyNineStoreMaxPrice: 199 });
            assert.deepEqual((await PUB('/public/foods?promo=switch99')).body.data.foods.map((f) => f.name).sort(), ['Flagged 199', 'Flagged 89']);
            const u = await PUB('/public/foods?promo=under-250');
            // the 99-store exclusion does not apply to the price band
            assert.deepEqual(u.body.data.foods.map((f) => f.name).sort(), ['Excluded 79', 'Flagged 199', 'Flagged 89', 'Pizza Sizes', 'Unflagged 49']);
            const pizza = u.body.data.foods.find((f) => f.name === 'Pizza Sizes');
            assert.equal(pizza.price, 240, 'cheapest size');
            assert.equal(pizza.strikePrice, 450);
            assert.equal(pizza.variants.length, 2);
        });

        test('limit is clamped and nothing private leaks', async () => {
            for (let i = 0; i < 5; i += 1) await makeItem(a._id, { name: `Dish L${i}`, price: 100, petpoojaItemId: 'pp-1', rejectionReason: 'secret' });
            const r = await PUB('/public/foods?limit=2');
            assert.equal(r.body.data.foods.length, 2);
            assert.equal((await PUB('/public/foods?limit=-5')).body.data.foods.length, 1);
            assert.equal(r.body.data.foods[0].petpoojaItemId, undefined);
            assert.equal(r.body.data.foods[0].rejectionReason, undefined);
        });
    });

    // ====================================================================================================== re-notify riders
    describe('POST /orders/:id/resend-notification', () => {
        let uid; let utok; let dish; let rider;
        beforeEach(async () => {
            uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
            utok = signAccessToken({ userId: uid, role: 'USER' });
            dish = await makeItem(a._id, { name: 'Chicken Biryani', price: 280 });
            await QCFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
            await QCDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
            await setWalletBalance(uid, 5000);
            rider = await QCDeliveryPartner.create({ phone: '9500000001', name: 'Rider', status: 'approved', isOnline: true, location: point(75.861, 22.72) });
        });
        const place = async () => {
            const r = await app.call('POST', '/qc/orders', { auth: utok, body: { restaurantId: String(a._id), items: [{ itemId: String(dish._id), quantity: 1 }], paymentMethod: 'wallet', note: `n${(seq += 1)}`,
                address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) } } });
            assert.equal(r.status, 201, r.text);
            return r.body.data.order;
        };
        const accept = async (id) => assert.equal((await A('PATCH', `/orders/${id}/status`, { body: { orderStatus: 'preparing' } })).status, 200);
        const resend = (id, who = A) => who('POST', `/orders/${id}/resend-notification`);
        const age = (id) => QCOrder.updateOne({ _id: id }, { $set: { 'dispatch.dispatchingAt': new Date(Date.now() - 60_000) } });

        test('a brand-new order (not accepted yet) is 409; another restaurant\'s order and a bad id are 404', async () => {
            const o = await place();
            const r = await resend(o._id);
            assert.equal(r.status, 409);
            assert.equal(code(r), 'BAD_STATE');
            assert.equal((await resend(o._id, B)).status, 404);
            assert.equal((await A('POST', '/orders/not-an-id/resend-notification')).status, 404);
            assert.equal((await A('POST', `/orders/${'a'.repeat(24)}/resend-notification`)).status, 404);
        });

        test('right after riders were offered it is 429 (cooldown); after the cooldown the pending rider is asked again', async () => {
            const o = await place();
            await accept(o._id);
            const offeredFirst = (await QCOrder.findById(o._id).lean()).dispatch.offeredTo;
            assert.equal(offeredFirst.length, 1, 'accepting offered the nearby rider');
            const soon = await resend(o._id);
            assert.equal(soon.status, 429);
            assert.equal(code(soon), 'RESEND_TOO_SOON');
            await age(o._id);
            const r = await resend(o._id);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.notifiedCount, 1);
            const d = (await QCOrder.findById(o._id).lean()).dispatch;
            assert.equal(d.status, 'unassigned');
            assert.equal(d.offeredTo.filter((x) => x.action === 'offered').length, 1);
        });

        test('a rider who said no is not asked again; with nobody free it says so', async () => {
            const o = await place();
            await accept(o._id);
            const rt = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
            assert.equal((await app.call('PATCH', `/qc/delivery/orders/${o._id}/reject`, { auth: rt, body: { reason: 'far' } })).status, 200);
            await age(o._id);
            const r = await resend(o._id);
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.notifiedCount, 0);
            assert.equal(r.body.data.noRidersNearby, true);
            const offers = (await QCOrder.findById(o._id).lean()).dispatch.offeredTo;
            assert.deepEqual(offers.map((x) => x.action), ['rejected']);
        });

        test('once a rider has accepted it is 409 and the assignment is untouched', async () => {
            const o = await place();
            await accept(o._id);
            const rt = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
            assert.equal((await app.call('PATCH', `/qc/delivery/orders/${o._id}/accept`, { auth: rt })).status, 200);
            await age(o._id);
            const r = await resend(o._id);
            assert.equal(r.status, 409);
            assert.equal(code(r), 'RIDER_ASSIGNED');
            const d = (await QCOrder.findById(o._id).lean()).dispatch;
            assert.equal(d.status, 'accepted');
            assert.equal(String(d.deliveryPartnerId), String(rider._id));
        });

        test('an admin\'s manual pick still inside its answer window is 409; a delivered order is 409', async () => {
            const o = await place();
            await accept(o._id);
            await QCOrder.updateOne({ _id: o._id }, { $set: { 'dispatch.status': 'assigned', 'dispatch.assignMode': 'manual', 'dispatch.manualDeadlineAt': new Date(Date.now() + 60_000), 'dispatch.dispatchingAt': new Date(Date.now() - 60_000) } });
            const r = await resend(o._id);
            assert.equal(r.status, 409);
            assert.equal(code(r), 'MANUAL_ASSIGN_PENDING');
            await QCOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'delivered' } });
            assert.equal(code(await resend(o._id)), 'BAD_STATE');
        });

        test('two taps at once: exactly one resets the round', async () => {
            const o = await place();
            await accept(o._id);
            await age(o._id);
            const [x, y] = await Promise.all([resend(o._id), resend(o._id)]);
            assert.deepEqual([x.status, y.status].sort(), [200, 429]);
        });
    });

    // ====================================================================================================== push + inbox
    describe('push tokens and inbox extras', () => {
        test('GET /fcm-tokens/check is public; the rest still needs a sign-in', async () => {
            const r = await app.call('GET', '/qc/fcm-tokens/check');
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(r.body.data.endpoints, ['/save', '/mobile/save', '/remove', '/test']);
            assert.equal((await app.call('POST', '/qc/fcm-tokens/save', { body: { token: 'abc' } })).status, 401);
            const admin = signAccessToken({ userId: String(a._id), role: 'ADMIN' });
            assert.equal((await app.call('POST', '/qc/fcm-tokens/save', { auth: admin, body: { token: 'abc' } })).status, 403);
        });

        test('DELETE /fcm-tokens/remove takes the token in the body; without a platform it leaves both lists', async () => {
            const t = 'device-token-123456789';
            assert.equal((await app.call('POST', '/qc/fcm-tokens/save', { auth: ta, body: { token: t } })).status, 200);
            assert.equal((await app.call('POST', '/qc/fcm-tokens/mobile/save', { auth: ta, body: { token: t } })).status, 200);
            let doc = await QCSeller.findById(a._id).lean();
            assert.ok(doc.fcmTokens.includes(t) && doc.fcmTokenMobile.includes(t));
            assert.equal((await app.call('DELETE', '/qc/fcm-tokens/remove', { auth: ta, body: {} })).status, 400);
            assert.equal((await app.call('DELETE', '/qc/fcm-tokens/remove', { auth: ta, body: { token: t } })).status, 200);
            doc = await QCSeller.findById(a._id).lean();
            assert.ok(!doc.fcmTokens.includes(t) && !doc.fcmTokenMobile.includes(t));
            // the path form keeps working, with a platform
            await app.call('POST', '/qc/fcm-tokens/save', { auth: ta, body: { token: t } });
            assert.equal((await app.call('DELETE', `/qc/fcm-tokens/remove/${t}`, { auth: ta, body: { platform: 'web' } })).status, 200);
            assert.ok(!(await QCSeller.findById(a._id).lean()).fcmTokens.includes(t));
        });

        test('POST /fcm-tokens/test: 400 with no device; with a device it answers (push off in tests) and writes no inbox row', async () => {
            const none = await app.call('POST', '/qc/fcm-tokens/test', { auth: ta, body: {} });
            assert.equal(none.status, 400);
            assert.equal(code(none), 'NO_DEVICE');
            await app.call('POST', '/qc/fcm-tokens/save', { auth: ta, body: { token: 'device-token-abcdefgh' } });
            const r = await app.call('POST', '/qc/fcm-tokens/test', { auth: ta, body: {} });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.devices, 1);
            assert.equal(typeof r.body.data.queued, 'boolean');
            assert.equal(await Notification.countDocuments(), 0);
        });

        test('PATCH /qc/notifications/inbox/read-all marks only the caller\'s unread rows', async () => {
            await notify('RESTAURANT', a._id, { title: 'one' });
            await notify('RESTAURANT', a._id, { title: 'two' });
            await notify('RESTAURANT', b._id, { title: 'theirs' });
            const r = await app.call('PATCH', '/qc/notifications/inbox/read-all', { auth: ta });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.updated, 2);
            assert.equal(await Notification.countDocuments({ recipientId: a._id, isRead: false }), 0);
            assert.equal(await Notification.countDocuments({ recipientId: b._id, isRead: false }), 1);
            assert.equal((await app.call('PATCH', '/qc/notifications/inbox/read-all', { auth: ta })).body.data.updated, 0);
            const inbox = await app.call('GET', '/qc/notifications/inbox', { auth: ta });
            assert.equal(inbox.body.data.unreadCount, 0);
        });
    });
});
