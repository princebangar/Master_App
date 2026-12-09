import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance } from './helpers/wallet.js';
import { FoodItem } from '../src/verticals/food/domains/menu/food.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { LandingSettings } from '../src/core/content/cms.models.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';
import { computeSplit } from '../src/verticals/food/domains/orders/settlement.service.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const DAY = 86_400_000;

describe('99 Store (admin ceiling, restaurant special price) and combos (window, stock, snapshot) (real app, real replica set)', () => {
    let app; let sa; let uid; let ctoken; let restaurant; let other; let rtoken; let otherToken; let dal; let naan;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([Customer.init(), FoodOrder.init(), FoodItem.init(), CustomerWallet.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        mapSettings.invalidateCache();
        sa = await app.superAdmin();
        uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
        ctoken = signAccessToken({ userId: uid, role: 'USER' });
        const zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id, status: 'approved' });
        other = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id, status: 'approved' });
        rtoken = signAccessToken({ userId: String(restaurant._id), role: 'RESTAURANT' });
        otherToken = signAccessToken({ userId: String(other._id), role: 'RESTAURANT' });
        dal = await makeItem(restaurant._id, { name: 'Dal Tadka', price: 120, basePrice: 120, approvalStatus: 'approved', foodType: 'Veg' });
        naan = await makeItem(restaurant._id, { name: 'Butter Naan', price: 60, basePrice: 60, approvalStatus: 'approved', foodType: 'Veg' });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
    });
    const admin = (method, path, body) => app.call(method, `/food/admin${path}`, { token: sa.token, body });
    const mine = (method, path, body, token = rtoken) => app.call(method, `/food/restaurant${path}`, { token, body });
    const cust = (method, path, body) => app.call(method, `/food${path}`, { token: ctoken, body });
    const pub = (path) => app.call('GET', `/food${path}`, {});
    const address = { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) };
    const cart = (items, over = {}) => ({ restaurantId: String(restaurant._id), items, address, ...over });
    const setStore = (b) => admin('PUT', '/store99', b);
    const shelf = async () => (await pub('/restaurant/public/foods?promo=99-store')).body.data;
    /** The restaurant puts a dish on the shelf; for a live dish that is a change the admin approves first. */
    const putOnShelf = async (item, price, token = rtoken) => {
        const r = await mine('PATCH', `/foods/${item._id}`, { showIn99Store: true, store99Price: price }, token);
        if (r.status === 200) await admin('PATCH', `/foods/${item._id}/approve`, {});
        return r;
    };

    describe('99 Store: the admin\'s settings and ceiling', () => {
        test('the admin sets the name, banner, description, ceiling and on / off; nothing is hardcoded to 99; bad values and other roles are refused', async () => {
            const first = await admin('GET', '/store99');
            assert.equal(first.status, 200, first.text);
            assert.deepEqual([first.body.data.store.maxPrice, first.body.data.store.active, first.body.data.store.name], [99, true, '99 Store']);
            const r = await setStore({ name: 'Value Shelf', banner: 'https://cdn.example.com/b.jpg', description: 'Everything at or under 79', maxPrice: 79, active: true });
            assert.equal(r.status, 200, r.text);
            assert.deepEqual(r.body.data.store, { maxPrice: 79, active: true, name: 'Value Shelf', banner: 'https://cdn.example.com/b.jpg', description: 'Everything at or under 79' });
            assert.equal((await pub('/landing/settings/public')).body.data.ninetyNineStore.maxPrice, 79, 'the customer app reads the same ceiling');
            assert.equal((await mine('GET', '/store99')).body.data.store.name, 'Value Shelf', 'and so does the restaurant app');
            for (const bad of [{ maxPrice: 0 }, { maxPrice: 'abc' }, { maxPrice: 1.5 }, { name: 'x' }, {}]) assert.equal((await setStore(bad)).status, 400, JSON.stringify(bad));
            assert.equal((await app.call('PUT', '/food/admin/store99', { token: rtoken, body: { maxPrice: 10 } })).status, 403, 'a restaurant cannot change the shelf');
            assert.equal((await app.call('PUT', '/food/admin/store99', { body: { maxPrice: 10 } })).status, 401);
            assert.equal((await LandingSettings.findById('landing').lean()).ninetyNineStoreMaxPrice, 79);
        });
    });

    describe('99 Store: the restaurant\'s switch and special price', () => {
        test('a dish goes on the shelf at its own special price: validated against the ceiling and the normal price, reviewed by the admin like any price change', async () => {
            await setStore({ maxPrice: 79 });
            const tooHigh = await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true, store99Price: 90 });
            assert.equal(tooHigh.status, 400); assert.equal(tooHigh.body.code, 'STORE99_CEILING');
            const noPrice = await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true });
            assert.equal(noPrice.status, 400); assert.equal(noPrice.body.code, 'STORE99_PRICE');
            const cheap = await makeItem(restaurant._id, { name: 'Chai', price: 30, basePrice: 30, approvalStatus: 'approved' });
            const aboveNormal = await mine('PATCH', `/foods/${cheap._id}`, { showIn99Store: true, store99Price: 49 });
            assert.equal(aboveNormal.status, 400); assert.equal(aboveNormal.body.code, 'STORE99_ABOVE_NORMAL');
            const sized = await makeItem(restaurant._id, { name: 'Pizza', price: 100, approvalStatus: 'approved', variantsEnabled: true, variants: [{ name: 'S', price: 60 }, { name: 'L', price: 90 }] });
            assert.equal((await mine('PATCH', `/foods/${sized._id}`, { showIn99Store: true, store99Price: 59 })).body.code, 'STORE99_VARIANTS');

            const ok = await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true, store99Price: 79 });
            assert.equal(ok.status, 200, ok.text);
            assert.equal(ok.body.data.food.review.status, 'pending', 'a live dish keeps its normal listing while the change waits');
            assert.equal((await FoodItem.findById(dal._id).lean()).showIn99Store, false);
            assert.equal((await shelf()).foods.length, 0, 'not on the shelf until approved');
            assert.equal((await admin('PATCH', `/foods/${dal._id}/approve`, {})).status, 200);
            const live = await FoodItem.findById(dal._id).lean();
            assert.deepEqual([live.showIn99Store, live.store99Price, live.price], [true, 79, 120], 'the normal price is untouched');
            const feed = await shelf();
            assert.deepEqual([feed.foods.length, feed.foods[0].price, feed.foods[0].store99Price, feed.foods[0].normalPrice, feed.foods[0].strikePrice], [1, 79, 79, 120, 120]);
            assert.equal(feed.store.maxPrice, 79);
        });

        test('only your own dishes; off clears the special price; the shelf closed by the admin refuses new items and hides the old ones; a lower ceiling drops dishes on its own', async () => {
            await setStore({ maxPrice: 99 });
            assert.equal((await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true, store99Price: 80 }, otherToken)).status, 404, 'a dish of another restaurant');
            await putOnShelf(dal, 80);
            await putOnShelf(naan, 49);
            assert.equal((await shelf()).foods.length, 2);
            await setStore({ maxPrice: 60 });
            assert.deepEqual((await shelf()).foods.map((f) => f.name), ['Butter Naan'], 'a special price above the new ceiling drops off by itself');
            await setStore({ maxPrice: 99, active: false });
            assert.equal((await shelf()).foods.length, 0, 'closed: nothing on the shelf');
            const closed = await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true, store99Price: 70 });
            assert.equal(closed.status, 400); assert.equal(closed.body.code, 'STORE99_OFF');
            await setStore({ active: true });
            const off = await mine('PATCH', `/foods/${naan._id}`, { showIn99Store: false });
            assert.equal(off.status, 200, off.text);
            await admin('PATCH', `/foods/${naan._id}/approve`, {});
            assert.deepEqual([(await FoodItem.findById(naan._id).lean()).showIn99Store, (await FoodItem.findById(naan._id).lean()).store99Price], [false, null]);
        });

        test('the admin can take a dish off the shelf and put it back; the list shows both prices and the ceiling check', async () => {
            await setStore({ maxPrice: 99 });
            await putOnShelf(dal, 80);
            const list = (await admin('GET', '/store99')).body.data;
            assert.deepEqual([list.stats.onShelf, list.items[0].normalPrice, list.items[0].store99Price, list.items[0].shelfPrice, list.items[0].excluded], [1, 120, 80, 80, false]);
            assert.equal((await admin('PATCH', `/store99/items/${dal._id}/exclusion`, { excluded: true })).status, 200);
            assert.equal((await shelf()).foods.length, 0);
            const blocked = await mine('PATCH', `/foods/${dal._id}`, { showIn99Store: true, store99Price: 70 });
            assert.equal(blocked.body.code, 'STORE99_EXCLUDED');
            await admin('PATCH', `/store99/items/${dal._id}/exclusion`, { excluded: false });
            assert.equal((await shelf()).foods.length, 1);
            assert.equal((await admin('GET', '/store99?search=Dal')).body.data.items.length, 1);
            assert.equal((await admin('GET', '/store99?search=nothing')).body.data.items.length, 0);
        });
    });

    describe('99 Store: orders are charged the special price, with the normal rules around it', () => {
        test('only a line asked for from the shelf gets the special price; the order keeps the price and the normal price it was sold at; later price changes do not touch it', async () => {
            await putOnShelf(dal, 79);
            const normal = await cust('POST', '/orders/calculate', cart([{ itemId: String(dal._id), quantity: 2 }]));
            assert.equal(normal.status, 200, JSON.stringify(normal.body));
            assert.equal(normal.body.data.pricing.subtotal, 240, 'the normal listing is the normal price');
            const special = await cust('POST', '/orders/calculate', cart([{ itemId: String(dal._id), quantity: 2, store99: true }]));
            assert.equal(special.status, 200, JSON.stringify(special.body));
            assert.equal(special.body.data.pricing.subtotal, 158, 'the shelf price');
            const placed = await cust('POST', '/orders', { ...cart([{ itemId: String(dal._id), quantity: 2, store99: true }]), paymentMethod: 'cash' });
            assert.equal(placed.status, 201, JSON.stringify(placed.body));
            const line = (await FoodOrder.findById(placed.body.data.order._id).lean()).items[0];
            assert.deepEqual([line.price, line.listPrice, line.store99, line.quantity], [79, 120, true, 2]);
            await FoodItem.updateOne({ _id: dal._id }, { $set: { price: 150, store99Price: 99 } });
            assert.equal((await FoodOrder.findById(placed.body.data.order._id).lean()).items[0].price, 79, 'the old order never moves');
        });

        test('a client cannot make up a shelf price: a dish that is not on the shelf, or no longer within the ceiling, is refused; nothing leaks into a normal line', async () => {
            const refused = await cust('POST', '/orders/calculate', cart([{ itemId: String(dal._id), quantity: 1, store99: true }]));
            assert.equal(refused.status, 400); assert.equal(refused.body.code, 'STORE99_UNAVAILABLE');
            await putOnShelf(dal, 79);
            await setStore({ maxPrice: 60 });
            assert.equal((await cust('POST', '/orders/calculate', cart([{ itemId: String(dal._id), quantity: 1, store99: true }]))).body.code, 'STORE99_UNAVAILABLE');
            const normal = await cust('POST', '/orders', { ...cart([{ itemId: String(dal._id), quantity: 1, listPrice: 1, store99: false }]), paymentMethod: 'cash' });
            assert.equal(normal.status, 201, JSON.stringify(normal.body));
            const line = (await FoodOrder.findById(normal.body.data.order._id).lean()).items[0];
            assert.deepEqual([line.price, line.store99, line.listPrice], [120, false, undefined]);
        });

        test('commission, tax, delivery and refund follow the special price: the totals are built from it, and a wallet order cancelled gives the same amount back', async () => {
            await putOnShelf(dal, 79);
            await setWalletBalance(uid, 1000);
            const q = (await cust('POST', '/orders/calculate', cart([{ itemId: String(dal._id), quantity: 1, store99: true }]))).body.data.pricing;
            assert.equal(q.subtotal, 79);
            assert.ok(q.total > 79 && q.total < 79 + 80, 'tax, fees and delivery sit on top of the special price');
            const placed = await cust('POST', '/orders', { ...cart([{ itemId: String(dal._id), quantity: 1, store99: true }]), paymentMethod: 'wallet' });
            assert.equal(placed.status, 201, JSON.stringify(placed.body));
            const order = placed.body.data.order;
            assert.equal(order.pricing.subtotal, 79);
            assert.equal((await walletBalance(uid)), 1000 - order.pricing.total);
            await cust('PATCH', `/orders/${order._id}/cancel`, { reason: 'changed my mind' });
            await cust('PATCH', `/orders/${order._id}/cancel`, {});
            const w = (await walletBalance(uid));
            assert.ok(w > 1000 - order.pricing.total && w <= 1000, 'the refund follows the cancellation rules of the order that was paid');
        });
    });

    describe('combos: window, stock, on / off, snapshot', () => {
        const comboBody = (over = {}) => ({ name: 'Dal + Naan', comboPrice: 150, components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(naan._id), quantity: 1 }], ...over });
        const makeCombo = async (over = {}) => {
            const r = await mine('POST', '/combos', comboBody(over));
            assert.equal(r.status, 201, r.text);
            const id = r.body.data.combo.id;
            assert.equal((await admin('PATCH', `/foods/${id}/approve`, {})).status, 200);
            return id;
        };
        // a different note each time: two identical bodies within seconds are one click to the platform (implicit idempotency)
        let seq = 0;
        const order = (id, quantity = 1, method = 'cash') => cust('POST', '/orders', { ...cart([{ itemId: String(id), quantity }]), paymentMethod: method, note: `n${(seq += 1)}` });
        const stockOf = async (id) => (await FoodItem.findById(id).lean()).comboStock;

        test('create and edit with a window, a stock and a status; the original total is worked out from the dishes; bad dates, quantity and prices are refused', async () => {
            const r = await mine('POST', '/combos', comboBody({ startDate: new Date(Date.now() + DAY).toISOString(), endDate: new Date(Date.now() + 5 * DAY).toISOString(), availableQuantity: 10 }));
            assert.equal(r.status, 201, r.text);
            const c = r.body.data.combo;
            assert.deepEqual([c.formulationStrikePrice, c.price, c.comboStock, c.comboStockTotal, c.isActive], [180, 150, 10, 10, true], 'original 120 + 60, the combo cheaper');
            assert.ok(c.comboStartDate && c.comboEndDate);
            const bad = [
                { endDate: new Date(Date.now() - DAY).toISOString() }, { startDate: new Date(Date.now() + 3 * DAY).toISOString(), endDate: new Date(Date.now() + 1 * DAY).toISOString() },
                { startDate: 'nope' }, { availableQuantity: -1 }, { availableQuantity: 1.5 }, { availableQuantity: 'many' }, { comboPrice: 180 }, { comboPrice: 0 },
                { components: [{ itemId: String(dal._id), quantity: 1 }] }, { components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(other._id), quantity: 1 }] },
            ];
            for (const b of bad) assert.equal((await mine('POST', '/combos', comboBody(b))).status, 400, JSON.stringify(b));
            const theirs = await makeItem(other._id, { name: 'Their Dish', price: 50, approvalStatus: 'approved' });
            assert.equal((await mine('POST', '/combos', comboBody({ components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(theirs._id), quantity: 1 }] }))).status, 400, 'a dish of another restaurant');
            const unavailable = await makeItem(restaurant._id, { name: 'Gone', price: 40, approvalStatus: 'approved', isActive: false });
            assert.equal((await mine('POST', '/combos', comboBody({ components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(unavailable._id), quantity: 1 }], comboPrice: 100 }))).status, 400, 'a dish that is not on the menu');
            const edit = await mine('PUT', `/combos/${c.id}`, comboBody({ availableQuantity: '' }));
            assert.equal((await FoodItem.findById(c.id).lean()).comboStock, null, 'empty means no limit');
            assert.equal(edit.status, 200, edit.text);
        });

        test('stock: taken when an order is placed, refused with how many are left, put back once when the order is cancelled', async () => {
            const id = await makeCombo({ availableQuantity: 3 });
            const a = await order(id, 2);
            assert.equal(a.status, 201, JSON.stringify(a.body));
            assert.equal(await stockOf(id), 1);
            const over = await order(id, 2);
            assert.equal(over.status, 409); assert.equal(over.body.code, 'COMBO_SOLD_OUT'); assert.match(over.body.message, /Only 1 left/);
            assert.equal(await stockOf(id), 1, 'a refused order takes nothing');
            await cust('PATCH', `/orders/${a.body.data.order._id}/cancel`, { reason: 'changed my mind' });
            await cust('PATCH', `/orders/${a.body.data.order._id}/cancel`, {});
            assert.equal(await stockOf(id), 3, 'given back once, never above the total');
            const last = await order(id, 3);
            assert.equal(last.status, 201);
            assert.equal(await stockOf(id), 0);
            const gone = await order(id, 1);
            assert.equal(gone.status, 400, 'sold out: the combo shows as unavailable');
            const menu = (await pub(`/restaurant/restaurants/${restaurant._id}/menu`)).body.data;
            assert.ok(JSON.stringify(menu).includes('Dal + Naan'), 'a sold-out combo stays on the menu, unavailable');
        });

        test('concurrent orders for the last units: exactly the stock is sold, never more', async () => {
            const id = await makeCombo({ availableQuantity: 3 });
            const results = await Promise.all(Array.from({ length: 6 }, () => order(id, 1)));
            const ok = results.filter((r) => r.status === 201).length;
            assert.equal(ok, 3, results.map((r) => r.status).join(','));
            assert.equal(await stockOf(id), 0);
            assert.equal(await FoodOrder.countDocuments({ 'items.isCombo': true }), 3);
        });

        test('the selling window and the on / off switch: outside the dates, or switched off, the combo is off the menu and cannot be ordered', async () => {
            const soon = await makeCombo({ name: 'Soon', startDate: new Date(Date.now() + DAY).toISOString() });
            const live = await makeCombo({ name: 'Live' });
            const names = async () => JSON.stringify((await pub(`/restaurant/restaurants/${restaurant._id}/menu`)).body.data);
            assert.ok((await names()).includes('Live') && !(await names()).includes('Soon'), 'not started yet: hidden');
            assert.equal((await order(soon)).status, 400);
            await FoodItem.updateOne({ _id: soon }, { $set: { comboStartDate: null, comboEndDate: new Date(Date.now() - 1000) } });
            assert.ok(!(await names()).includes('Soon'), 'ended: hidden');
            assert.equal((await order(soon)).status, 400);
            assert.equal((await mine('PATCH', `/combos/${live}/status`, { isActive: false })).status, 200);
            assert.equal((await mine('PATCH', `/combos/${live}/status`, { isActive: 'no' })).status, 400);
            assert.ok(!(await names()).includes('Live'), 'switched off');
            assert.equal((await order(live)).status, 400);
            assert.equal((await mine('PATCH', `/combos/${live}/status`, { isActive: true })).status, 200);
            assert.equal((await order(live)).status, 201, 'back on');
            assert.equal((await mine('PATCH', `/combos/${live}/status`, { isActive: false }, otherToken)).status, 404, 'only the owner');
        });

        test('the order keeps what was sold: the combo price and each dish with its price share, even after a dish is repriced; the parts add up to the line', async () => {
            const id = await makeCombo();
            const placed = await order(id, 2);
            assert.equal(placed.status, 201, JSON.stringify(placed.body));
            const line = (await FoodOrder.findById(placed.body.data.order._id).lean()).items[0];
            assert.deepEqual([line.isCombo, line.price, line.quantity, line.comboComponents.map((c) => c.name).sort()], [true, 150, 2, ['Butter Naan', 'Dal Tadka']]);
            assert.equal(line.comboComponents.reduce((n, c) => n + c.allocatedLineTotal, 0), 150, 'the shares add up to one combo');
            await FoodItem.updateOne({ _id: dal._id }, { $set: { price: 500 } });
            await FoodItem.updateOne({ _id: naan._id }, { $set: { name: 'Renamed' } });
            const again = (await FoodOrder.findById(placed.body.data.order._id).lean()).items[0];
            assert.deepEqual([again.price, again.comboComponents.map((c) => c.name).sort()], [150, ['Butter Naan', 'Dal Tadka']]);
        });
    });

    describe('combos: the admin\'s list', () => {
        test('every restaurant\'s combos in one list with search, filters, pagination and on / off; a restaurant cannot use it', async () => {
            const mk = async (token, rest, name, over = {}) => {
                const a = await makeItem(rest._id, { name: `${name} A`, price: 100, approvalStatus: 'approved' });
                const b = await makeItem(rest._id, { name: `${name} B`, price: 50, approvalStatus: 'approved' });
                const r = await mine('POST', '/combos', { name, comboPrice: 120, components: [{ itemId: String(a._id), quantity: 1 }, { itemId: String(b._id), quantity: 1 }], ...over }, token);
                assert.equal(r.status, 201, r.text);
                return r.body.data.combo.id;
            };
            const c1 = await mk(rtoken, restaurant, 'Family Feast', { availableQuantity: 5 });
            const c2 = await mk(rtoken, restaurant, 'Snack Box', { startDate: new Date(Date.now() + DAY).toISOString() });
            const c3 = await mk(otherToken, other, 'Lunch Pack');
            await admin('PATCH', `/foods/${c1}/approve`, {});
            await admin('PATCH', `/foods/${c3}/approve`, {});
            const all = (await admin('GET', '/combos')).body.data;
            assert.equal(all.total, 3);
            const row = all.combos.find((x) => x.id === c1);
            assert.deepEqual([row.restaurantName.length > 0, row.components.length, row.price, row.originalTotal, row.saving, row.approvalStatus, row.isActive, row.stock], [true, 2, 120, 150, 30, 'approved', true, 5]);
            assert.ok(row.createdAt);
            assert.deepEqual((await admin('GET', '/combos?search=Snack')).body.data.combos.map((x) => x.id), [c2]);
            assert.equal((await admin('GET', '/combos?approvalStatus=pending')).body.data.total, 1);
            assert.deepEqual((await admin('GET', `/combos?restaurantId=${other._id}`)).body.data.combos.map((x) => x.id), [c3]);
            assert.deepEqual((await admin('GET', '/combos?window=scheduled')).body.data.combos.map((x) => x.id), [c2]);
            const page = (await admin('GET', '/combos?limit=2&page=2')).body.data;
            assert.deepEqual([page.combos.length, page.total, page.meta.totalPages ?? page.meta.pages ?? 2], [1, 3, 2]);
            assert.equal((await admin('PATCH', `/combos/${c1}/status`, { isActive: false })).status, 200);
            assert.equal((await admin('GET', '/combos?isActive=false')).body.data.total, 1);
            assert.equal((await admin('PATCH', `/combos/${c1}/status`, { isActive: 'x' })).status, 400);
            assert.equal((await admin('PATCH', `/combos/${(await makeItem(restaurant._id))._id}/status`, { isActive: false })).status, 404, 'a plain dish is not a combo');
            assert.equal((await app.call('GET', '/food/admin/combos', { token: rtoken })).status, 403);
            assert.equal((await app.call('GET', '/food/admin/combos', {})).status, 401);
        });
    });

    describe('settlement: commission is taken on what the customer was actually charged for the food', () => {
        test('a 99 Store line is split on its special price, a combo on its combo price, and the shares add up', async () => {
            await putOnShelf(dal, 79);
            const special = await cust('POST', '/orders', { ...cart([{ itemId: String(dal._id), quantity: 1, store99: true }]), paymentMethod: 'cash' });
            const sOrder = await FoodOrder.findById(special.body.data.order._id).lean();
            const s = computeSplit(sOrder, 20);
            assert.equal(s.commission, 15.8, '20% of the 79 the customer paid, not of the normal 120');
            const normal = await cust('POST', '/orders', { ...cart([{ itemId: String(dal._id), quantity: 1 }]), paymentMethod: 'cash', note: 'again' });
            assert.equal(computeSplit(await FoodOrder.findById(normal.body.data.order._id).lean(), 20).commission, 24, 'the same dish at its normal price: 20% of 120');
            const r = await mine('POST', '/combos', { name: 'Dal + Naan', comboPrice: 150, components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(naan._id), quantity: 1 }] });
            await admin('PATCH', `/foods/${r.body.data.combo.id}/approve`, {});
            const c = await cust('POST', '/orders', { ...cart([{ itemId: String(r.body.data.combo.id), quantity: 2 }]), paymentMethod: 'cash', note: 'combo' });
            const cs = computeSplit(await FoodOrder.findById(c.body.data.order._id).lean(), 10);
            assert.equal(cs.commission, 30, '10% of 2 combos at 150');
        });
    });

    describe('combos: an edit of a live combo waits for the admin; one combo in several outlets', () => {
        const body = (over = {}) => ({ name: 'Dal + Naan', comboPrice: 150, components: [{ itemId: String(dal._id), quantity: 1 }, { itemId: String(naan._id), quantity: 1 }], ...over });
        const live = async () => {
            const r = await mine('POST', '/combos', body({ availableQuantity: 5 }));
            await admin('PATCH', `/foods/${r.body.data.combo.id}/approve`, {});
            return r.body.data.combo.id;
        };
        let seq = 0;
        const order = (id) => cust('POST', '/orders', { ...cart([{ itemId: String(id), quantity: 1 }]), paymentMethod: 'cash', note: `x${(seq += 1)}` });

        test('the live combo keeps selling as it is; the owner sees the new version in review; stock, dates and on / off apply at once; the admin approves or turns it down', async () => {
            const id = await live();
            const e = await mine('PUT', `/combos/${id}`, body({ name: 'Dal + Naan Deluxe', comboPrice: 140, availableQuantity: 9 }));
            assert.equal(e.status, 200, e.text);
            assert.deepEqual([e.body.data.combo.name, e.body.data.combo.price, e.body.data.combo.review.status], ['Dal + Naan Deluxe', 140, 'pending'], 'the owner sees what they sent');
            const row = await FoodItem.findById(id).lean();
            assert.deepEqual([row.name, row.price, row.approvalStatus, row.comboStock], ['Dal + Naan', 150, 'approved', 9], 'the live combo is untouched, but its stock applied at once');
            const placed = await order(id);
            assert.equal(placed.status, 201, JSON.stringify(placed.body));
            assert.equal((await FoodOrder.findById(placed.body.data.order._id).lean()).items[0].price, 150, 'customers still pay the live price');

            const q = (await admin('GET', '/foods/pending-approvals')).body.data.requests.find((x) => x.id === id);
            assert.ok(q?.isEdit);
            assert.deepEqual(q.edits.find((x) => x.key === 'price'), { key: 'price', label: 'Price (charged)', kind: 'text', before: '₹150', after: '₹140' });
            const listed = (await admin('GET', '/combos?approvalStatus=pending')).body.data.combos.find((x) => x.id === id);
            assert.deepEqual([listed.isEdit, listed.approvalStatus], [true, 'pending']);

            assert.equal((await admin('PATCH', `/foods/${id}/approve`, {})).status, 200);
            const now = await FoodItem.findById(id).lean();
            assert.deepEqual([now.name, now.price, now.pendingEdit], ['Dal + Naan Deluxe', 140, undefined]);

            await mine('PUT', `/combos/${id}`, body({ name: 'Dal + Naan Deluxe', comboPrice: 100 }));
            assert.equal((await admin('PATCH', `/foods/${id}/reject`, { reason: 'Too cheap' })).status, 200);
            const seen = (await mine('GET', '/combos')).body.data.combos.find((x) => x.id === id);
            assert.deepEqual([seen.price, seen.review.status, seen.review.rejectionReason], [140, 'rejected', 'Too cheap']);
            assert.equal((await FoodItem.findById(id).lean()).price, 140);
            assert.equal((await mine('PUT', `/combos/${id}`, body({ name: 'Dal + Naan Deluxe', comboPrice: 140 }))).body.data.combo.review, null, 'putting it back to what is live leaves nothing to review');
        });

        test('one combo for several outlets: each copy is built from that outlet own dishes, approved on its own, and a copy that cannot be made is reported without stopping the others', async () => {
            const rau = await makeRestaurant({ restaurantName: 'Rau', ownerPhone: restaurant.ownerPhone, status: 'approved' });
            await makeItem(rau._id, { name: 'Dal Tadka', price: 110, basePrice: 110, approvalStatus: 'approved' });
            await makeItem(rau._id, { name: 'Butter Naan', price: 55, basePrice: 55, approvalStatus: 'approved' });
            const palasia = await makeRestaurant({ restaurantName: 'Palasia', ownerPhone: restaurant.ownerPhone, status: 'approved' });
            await makeItem(palasia._id, { name: 'Dal Tadka', price: 110, basePrice: 110, approvalStatus: 'approved' });
            const r = await mine('POST', '/combos', body({ outletIds: 'all' }));
            assert.equal(r.status, 201, r.text);
            const byName = Object.fromEntries(r.body.data.copies.map((c) => [c.name, c]));
            assert.equal(byName.Rau.ok, true);
            assert.equal(byName.Palasia.ok, false);
            assert.match(byName.Palasia.error, /no dish named: Butter Naan/);
            const copy = await FoodItem.findOne({ restaurantId: rau._id, isCombo: true }).lean();
            assert.deepEqual([copy.name, copy.price, copy.approvalStatus, copy.comboComponents.length], ['Dal + Naan', 150, 'pending', 2]);
            assert.equal(await FoodItem.countDocuments({ restaurantId: palasia._id, isCombo: true }), 0);
            const queue = (await admin('GET', '/foods/pending-approvals')).body.data.requests.filter((x) => x.name === 'Dal + Naan');
            assert.equal(queue.length, 2, 'each outlet is approved on its own');
        });

        test('another owner outlet in the list is refused and nothing is created', async () => {
            const bad = await mine('POST', '/combos', body({ outletIds: [String(other._id)] }));
            assert.equal(bad.status, 400); assert.equal(bad.body.code, 'BAD_OUTLET');
            assert.equal(await FoodItem.countDocuments({ isCombo: true }), 0);
        });
    });
});
