import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/qcFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createQuickCommerceModule } from '../src/verticals/quickCommerce/quickCommerce.module.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { Wallet } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { QCItem } from '../src/verticals/quickCommerce/domains/menu/food.model.js';
import { QCFeeSettings } from '../src/verticals/quickCommerce/domains/admin/feeSettings.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { QCOffer, QCOfferUsage } from '../src/verticals/quickCommerce/domains/offers/offers.models.js';
import { QCStockMovement } from '../src/verticals/quickCommerce/domains/stock/stockMovement.model.js';
import { restoreOrderStock, reserveStockForItems } from '../src/verticals/quickCommerce/domains/stock/inventory.service.js';
import { adjustStock } from '../src/verticals/quickCommerce/domains/stock/stock.service.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('quick commerce stock: claimed at checkout, never oversold, given back once (real app, real replica set)', () => {
    let db; let server; let base;
    let uid; let token; let zone; let store; let rice; let rToken;

    before(async () => {
        db = await startTestDb();
        await Promise.all([Customer.init(), CustomerWallet.init(), LedgerEntry.init(), Wallet.init(), IdempotencyKey.init(), QCOrder.init(), QCOffer.init(), QCOfferUsage.init(), QCStockMovement.init()]);
        const gw = { isConfigured: async () => true, createCheckoutOrder: async ({ amountPaise }) => ({ key: 'k', orderId: 'o1', amount: amountPaise, currency: 'INR' }), refund: async () => ({ success: true, refundId: 'r1', status: 'processed' }) };
        const mods = modules.map((m) => (m.name === 'qc' ? createQuickCommerceModule({ gateway: gw }) : m));
        server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/qc`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        mapSettings.invalidateCache();
        uid = String((await Customer.create({ phone: '9400000001', name: 'Asha' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        store = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
        rice = await makeItem(store._id, { name: 'Basmati Rice', price: 120, stockQty: 3, lowStockThreshold: 1 });
        rToken = signAccessToken({ userId: String(store._id), role: 'RESTAURANT' });
        await QCFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await QCDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
    });

    const call = async (method, path, { body, auth = token } = {}) => {
        const h = { 'content-type': 'application/json' };
        if (auth) h.authorization = `Bearer ${auth}`;
        const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const lines = (items) => ({
        restaurantId: String(store._id), paymentMethod: 'cash',
        items, address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) },
    });
    // Each order carries its own note: an identical body twice within seconds is (rightly) treated as a double tap and refused.
    let n = 0;
    const buy = (itemId, quantity = 1, extra = {}) => { n += 1; return call('POST', '/orders', { body: { ...lines([{ itemId: String(itemId), quantity, ...extra }]), note: `order ${n}` } }); };
    const shelf = async (id = rice._id) => (await QCItem.findById(id).lean());

    test('an order takes its units off the shelf, writes a stock record, and marks the order', async () => {
        const r = await buy(rice._id, 2);
        assert.equal(r.status, 201, JSON.stringify(r.body));
        assert.equal((await shelf()).stockQty, 1);
        const order = await QCOrder.findById(r.body.data.order._id).lean();
        assert.ok(order.stockReservedAt, 'the order remembers it claimed stock');
        const moves = await QCStockMovement.find({ itemId: rice._id }).lean();
        assert.equal(moves.length, 1);
        assert.deepEqual([moves[0].delta, moves[0].after, moves[0].reason], [-2, 1, 'sale']);
    });

    test('an untracked product sells without limit and writes no stock record', async () => {
        const free = await makeItem(store._id, { name: 'Loose Sugar', price: 50 });
        for (let i = 0; i < 3; i += 1) assert.equal((await buy(free._id, 5)).status, 201);
        assert.equal((await shelf(free._id)).stockQty, null);
        assert.equal(await QCStockMovement.countDocuments({ itemId: free._id }), 0);
    });

    test('the last units: five customers race for three, exactly three get one, two are told it sold out, the shelf ends at zero and the product hides', async () => {
        const results = await Promise.all(Array.from({ length: 5 }, () => buy(rice._id, 1)));
        const won = results.filter((r) => r.status === 201).length;
        const lost = results.filter((r) => r.status !== 201);
        assert.equal(won, 3, JSON.stringify(results.map((r) => r.status)));
        assert.equal(lost.length, 2);
        for (const r of lost) assert.ok([409, 400].includes(r.status), `a clear refusal, got ${r.status}`);
        const after = await shelf();
        assert.equal(after.stockQty, 0, 'never negative');
        assert.equal(after.isAvailable, false, 'sold out is hidden from customers');
        assert.equal(await QCOrder.countDocuments({}), 3, 'a refused order leaves nothing behind');
    });

    test('asking for more than is left is refused with how many are left, and nothing is taken', async () => {
        const r = await buy(rice._id, 4);
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.equal(r.body.code ?? r.body.error?.code ?? r.body.details?.code ?? 'STOCK_SHORT', 'STOCK_SHORT');
        assert.match(String(r.body.message || r.body.error), /Only 3 left/);
        assert.equal((await shelf()).stockQty, 3);
        assert.equal(await QCStockMovement.countDocuments({}), 0);
    });

    test('a refused second line puts the first line back (the shelf is exactly as it was)', async () => {
        const other = await makeItem(store._id, { name: 'Tea', price: 60, stockQty: 1 });
        const r = await call('POST', '/orders', { body: lines([{ itemId: String(rice._id), quantity: 2 }, { itemId: String(other._id), quantity: 5 }]) });
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.equal((await shelf()).stockQty, 3, 'rice was taken, then given back');
        assert.equal((await shelf(other._id)).stockQty, 1);
        assert.equal(await QCOrder.countDocuments({}), 0);
    });

    test('sizes run out separately: the 500 g pack sells while the 1 kg pack is gone', async () => {
        const dal = await makeItem(store._id, { name: 'Toor Dal', price: 90, variantsEnabled: true, variants: [{ name: '500 g', price: 90, stockQty: 4 }, { name: '1 kg', price: 170, stockQty: 0 }] });
        const [half, kilo] = dal.variants;
        const sold = await buy(dal._id, 2, { variantId: String(half._id) });
        assert.equal(sold.status, 201, JSON.stringify(sold.body));
        const gone = await buy(dal._id, 1, { variantId: String(kilo._id) });
        assert.equal(gone.status, 409, JSON.stringify(gone.body));
        const after = await shelf(dal._id);
        assert.equal(after.variants.find((v) => v.name === '500 g').stockQty, 2);
        assert.equal(after.variants.find((v) => v.name === '1 kg').stockQty, 0);
    });

    test('the customer cancelling gives the units back, ONCE, and brings back a product that sold out', async () => {
        const r = await buy(rice._id, 3);
        assert.equal(r.status, 201);
        assert.equal((await shelf()).isAvailable, false);
        const id = r.body.data.order._id;
        const c = await call('PATCH', `/orders/${id}/cancel`, { body: { reason: 'changed my mind' } });
        assert.equal(c.status, 200, JSON.stringify(c.body));
        let s = await shelf();
        assert.equal(s.stockQty, 3, 'all three are back');
        assert.equal(s.isAvailable, true, 'a product that went dark by running out comes back');
        // a repeat of the cancel, and a direct second restore, must not invent stock
        await call('PATCH', `/orders/${id}/cancel`, { body: { reason: 'again' } });
        await restoreOrderStock(await QCOrder.findById(id).lean());
        await restoreOrderStock(await QCOrder.findById(id).lean());
        s = await shelf();
        assert.equal(s.stockQty, 3, 'still three');
        assert.equal(await QCStockMovement.countDocuments({ reason: 'cancel', itemId: rice._id }), 1);
    });

    test('simultaneous restores of one order put the units back exactly once', async () => {
        const r = await buy(rice._id, 2);
        const order = await QCOrder.findById(r.body.data.order._id).lean();
        await Promise.all(Array.from({ length: 6 }, () => restoreOrderStock(order)));
        assert.equal((await shelf()).stockQty, 3, 'not 3 + 5 x 2');
    });

    test('the store rejecting the order gives the units back', async () => {
        const r = await buy(rice._id, 2);
        const id = r.body.data.order._id;
        const rej = await call('PATCH', `/restaurant/orders/${id}/status`, { auth: rToken, body: { orderStatus: 'cancelled_by_restaurant', note: 'out of stock in the back' } });
        assert.equal(rej.status, 200, JSON.stringify(rej.body));
        assert.equal((await shelf()).stockQty, 3);
    });

    test('a product the store switched off by hand stays off after a restock (the store decides, not the shelf)', async () => {
        await QCItem.updateOne({ _id: rice._id }, { $set: { isAvailable: false, stockOffMode: true } });
        const r = await reserveStockForItems([{ itemId: String(rice._id), quantity: 3 }], {});
        assert.equal(r.length, 1);
        const order = await QCOrder.create({
            userId: uid, restaurantId: store._id, zoneId: zone._id, customerName: 'A', customerPhone: '9400000001', items: [{ itemId: String(rice._id), name: 'Rice', price: 1, quantity: 3 }],
            deliveryAddress: { street: 's', city: 'c', state: 'st' }, pricing: { subtotal: 1, total: 1 }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: 'cancelled_by_user', stockReservedAt: new Date(),
        });
        await restoreOrderStock(order.toObject());
        const s = await shelf();
        assert.equal(s.stockQty, 3);
        assert.equal(s.isAvailable, false, 'still off: a restock never overrides a manual switch-off');
    });

    test('running low sends the store one alert, running out another, not one per sale', async () => {
        const { Notification } = await import('../src/core/notifications/inbox.js');
        assert.equal((await buy(rice._id, 1)).status, 201); // 3 -> 2
        assert.equal((await buy(rice._id, 1)).status, 201); // 2 -> 1: crosses the warn level (1)
        assert.equal((await buy(rice._id, 1)).status, 201); // 1 -> 0: out
        await new Promise((r) => setTimeout(r, 400));
        const rows = await Notification.find({ recipientId: store._id, category: 'inventory' }).lean();
        assert.deepEqual(rows.map((x) => x.title).sort(), ['Out of stock', 'Running low on stock']);
    });

    test('the answer to a count change says whether the product is sold now: zero hides it, a restock brings it back', async () => {
        const set = (value) => adjustStock({ itemId: rice._id, mode: 'set', value, restaurantId: store._id, actor: { role: 'store', id: String(store._id), name: 'Store' } });
        const out = await set(0);
        assert.equal(out.isAvailable, false);
        assert.equal(out.manuallyOff, false);
        assert.equal((await set(5)).isAvailable, true);
    });
});
