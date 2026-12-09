import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant } from './helpers/qcFactories.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';
import { settings } from '../src/core/settings/resolver.js';

const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('admin: bulk order rules, the overview behind the settings page, and the bulk order lists (real app, real replica set)', () => {
    let app; let sa; let customer; let store; let n = 0;
    before(async () => { app = await startAdminApp(); await Promise.all([QCOrder.init(), Customer.init()]); }, { timeout: 180000 });
    after(async () => { await settings.set('orders.bulk', { level: 'global', value: null }).catch(() => {}); await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        customer = await Customer.create({ phone: '9400000001', name: 'Neha' });
        store = await makeRestaurant({ restaurantName: 'Ramesh Kirana' });
    });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    // The /platform area (admin accounts, master settings) is the platform's, at the root, not under /qc/admin.
    const root = (method, path, body) => app.call(method, path, { token: sa.token, body });
    const overview = async () => { const r = await root('GET', '/platform/settings/overview/bulk-orders'); assert.equal(r.status, 200, r.text); return r.body.data; };
    const put = (value, over = {}) => root('PUT', '/platform/settings/orders.bulk', { level: 'global', value, ...over });
    const makeOrder = (over = {}) => {
        n += 1;
        return QCOrder.create({
            order_id: `QCO-7700${n}`, orderId: `QCO-7700${n}`, userId: customer._id, restaurantId: store._id,
            items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Atta', quantity: 14, price: 230 }],
            deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: point(75.9, 22.7) },
            pricing: { subtotal: 3220, total: 3240 }, payment: { method: 'cash', status: 'cod_pending' }, orderStatus: 'created', ...over,
        });
    };
    const bulk = (approvalStatus, extra = {}, over = {}) => makeOrder({ orderType: 'bulk', bulk: { approvalRequired: true, approvalStatus, ...extra }, ...over });
    const listed = async (status) => {
        const r = await admin('GET', `/orders?status=${status}&limit=50`);
        assert.equal(r.status, 200, r.text);
        const d = r.body.data;
        return (d.orders || d.docs || d.data || []).map((o) => o.orderId).sort();
    };

    describe('saving the rules (the same PUT every setting uses)', () => {
        test('a good rule is saved, and the overview shows it with who saved it and when', async () => {
            const r = await put({ enabled: true, minAmount: 3000, minQuantity: 20, approvalTimeoutMin: 10, maxDiscountPercent: 15, allowedVehicleTypes: ['auto', 'cab'] });
            assert.equal(r.status, 200, r.text);
            const o = await overview();
            assert.equal(o.rows.length, 1);
            const row = o.rows[0];
            assert.equal(row.level, 'global');
            assert.deepEqual([row.value.enabled, row.value.minAmount, row.value.minQuantity, row.value.allowedVehicleTypes], [true, 3000, 20, ['auto', 'cab']]);
            assert.ok(row.updatedAt);
            assert.match(String(row.updatedBy), /^[a-f0-9]{24}$/, 'the admin who saved it is recorded');
            assert.ok(row.updatedByName, 'and shown by name');
        });

        test('a rule with no trigger, or a vehicle no rider can have, is refused with a message the admin can act on', async () => {
            const noTrigger = await put({ enabled: true });
            assert.equal(noTrigger.status, 400, noTrigger.text);
            assert.match(noTrigger.body.message, /minimum order amount or a minimum quantity/);
            const badVehicle = await put({ enabled: true, minAmount: 500, allowedVehicleTypes: ['pickup'] });
            assert.equal(badVehicle.status, 400, badVehicle.text);
            assert.match(badVehicle.body.message, /Unknown vehicle type: pickup/);
            assert.equal((await overview()).rows.length, 0, 'nothing was saved');
        });

        test('a zone and a store can have their own rules, and the overview names the store', async () => {
            await put({ enabled: true, minAmount: 3000 });
            const zoneId = String(new mongoose.Types.ObjectId());
            assert.equal((await put({ enabled: false }, { level: 'zone', scopeId: zoneId })).status, 200);
            assert.equal((await put({ enabled: true, minQuantity: 10 }, { level: 'partner', scopeId: String(store._id) })).status, 200);
            const o = await overview();
            assert.deepEqual(o.rows.map((r) => r.level).sort(), ['global', 'partner', 'zone']);
            const partner = o.rows.find((r) => r.level === 'partner');
            assert.deepEqual([partner.restaurantName, partner.module], ['Ramesh Kirana', 'quickCommerce']);
            assert.equal(o.rows.find((r) => r.level === 'zone').scopeId, zoneId);
        });

        test('clearing an override removes its row', async () => {
            await put({ enabled: true, minAmount: 3000 });
            await put(null);
            assert.equal((await overview()).rows.length, 0);
        });
    });

    test('the zone list for a module is that module\'s own: Quick Commerce zones for quickCommerce, Food zones for food', async () => {
        const { QCZone } = await import('../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js');
        const { FoodZone } = await import('../src/verticals/food/domains/admin/pricingConfig.models.js');
        const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }, { latitude: 22.85, longitude: 75.7 }];
        const qc = await QCZone.create({ name: 'QC Indore', coordinates: box });
        const food = await FoodZone.create({ name: 'Food Bhopal', coordinates: box });
        const names = async (module) => (await root('GET', `/platform/settings/zones/${module}`)).body.data.map((z) => [z.id, z.name]);
        assert.deepEqual(await names('quickCommerce'), [[String(qc._id), 'QC Indore']]);
        assert.deepEqual(await names('food'), [[String(food._id), 'Food Bhopal']]);
    });

    describe('the overview', () => {
        test('with nothing set: the real vehicle types, no rows, all zeros', async () => {
            const o = await overview();
            assert.deepEqual(o.rows, []);
            assert.deepEqual(o.vehicleTypes.map((v) => v.key), ['bike', 'bike_lite', 'scooter', 'auto', 'auto_lite', 'three_wheeler', 'cab']);
            assert.ok(o.vehicleTypes.every((v) => v.label));
            assert.deepEqual(o.activity, { total: 0, waiting: 0, accepted: 0, rejected: 0, timeout: 0, cancelled: 0, noRider: 0 });
        });

        test('activity counts bulk orders by how the store answered; ordinary orders are not counted', async () => {
            await bulk('pending');
            await bulk('accepted', {}, { orderStatus: 'preparing' });
            await bulk('accepted', {}, { orderStatus: 'delivered' });
            await bulk('rejected', {}, { orderStatus: 'cancelled_by_restaurant' });
            await bulk('timeout', {}, { orderStatus: 'cancelled_by_admin' });
            await bulk('none', { approvalRequired: false });
            await makeOrder(); // ordinary
            const { activity: a } = await overview();
            assert.equal(a.total, 6);
            assert.deepEqual([a.waiting, a.accepted, a.rejected, a.timeout, a.cancelled], [1, 2, 1, 1, 0]);
        });

        test('"waiting" and "no rider" are right now: only an unassigned, active bulk order that dispatch could not place counts', async () => {
            const since = new Date();
            await bulk('accepted', { noRiderSince: since, allowedVehicleTypes: ['auto'] }, { orderStatus: 'confirmed' }); // stuck: counts
            await bulk('accepted', { noRiderSince: since }, { orderStatus: 'confirmed', dispatch: { status: 'accepted', deliveryPartnerId: new mongoose.Types.ObjectId() } }); // got a rider: does not
            await bulk('accepted', { noRiderSince: since }, { orderStatus: 'delivered' }); // finished: does not
            await bulk('accepted', {}, { orderStatus: 'confirmed' }); // never flagged: does not
            assert.equal((await overview()).activity.noRider, 1);
        });

        test('orders older than a week drop out of the totals', async () => {
            const old = await bulk('accepted', {}, { orderStatus: 'delivered' });
            await QCOrder.collection.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 10 * 24 * 3600_000) } });
            await bulk('accepted', {}, { orderStatus: 'delivered' });
            assert.equal((await overview()).activity.total, 1);
        });
    });

    describe('the order lists', () => {
        test('"bulk" lists every bulk order and no ordinary one', async () => {
            const a = await bulk('pending'); const b = await bulk('accepted', {}, { orderStatus: 'delivered' }); const normal = await makeOrder();
            const got = await listed('bulk');
            assert.deepEqual(got, [a.orderId, b.orderId].sort());
            assert.ok(!got.includes(normal.orderId));
        });

        test('"bulk-waiting" lists only bulk orders still waiting for the store', async () => {
            const waiting = await bulk('pending');
            await bulk('accepted', {}, { orderStatus: 'preparing' });
            await bulk('timeout', {}, { orderStatus: 'cancelled_by_admin' });
            assert.deepEqual(await listed('bulk-waiting'), [waiting.orderId]);
        });

        test('"bulk-no-rider" lists the stuck ones only', async () => {
            const since = new Date();
            const stuck = await bulk('accepted', { noRiderSince: since }, { orderStatus: 'preparing' });
            await bulk('accepted', { noRiderSince: since }, { orderStatus: 'preparing', dispatch: { status: 'accepted', deliveryPartnerId: new mongoose.Types.ObjectId() } });
            await bulk('accepted', {}, { orderStatus: 'preparing' });
            assert.deepEqual(await listed('bulk-no-rider'), [stuck.orderId]);
        });

        test('each listed order carries what the badge needs: its type, approval status and the no-rider flag', async () => {
            await bulk('accepted', { noRiderSince: new Date() }, { orderStatus: 'preparing' });
            const r = await admin('GET', '/orders?status=bulk&limit=50');
            const d = r.body.data;
            const o = (d.orders || d.docs || d.data)[0];
            assert.equal(o.orderType, 'bulk');
            assert.equal(o.bulk.approvalStatus, 'accepted');
            assert.ok(o.bulk.noRiderSince);
        });
    });
});
