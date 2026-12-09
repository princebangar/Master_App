import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { makeRestaurant } from './helpers/qcFactories.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { QCDeliveryPartner } from '../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';
import { QCOrder } from '../src/verticals/quickCommerce/domains/orders/order.model.js';

const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('admin assigning a rider by hand to a bulk order that needs a bigger vehicle (real app, real replica set)', () => {
    let app; let sa; let customer; let store; let bike; let auto; let n = 0;
    before(async () => { app = await startAdminApp(); await Promise.all([QCOrder.init(), QCDeliveryPartner.init(), Customer.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        customer = await Customer.create({ phone: '9400000001', name: 'Neha' });
        store = await makeRestaurant({ restaurantName: 'Ramesh Kirana' });
        bike = await QCDeliveryPartner.create({ phone: '9500000001', name: 'Bike Ramu', status: 'approved', isOnline: true, vehicleType: 'bike', location: point(75.86, 22.72) });
        auto = await QCDeliveryPartner.create({ phone: '9500000002', name: 'Auto Shyam', status: 'approved', isOnline: true, vehicleType: 'auto', location: point(75.86, 22.72) });
    });
    const admin = (method, path, body) => app.call(method, `/qc/admin${path}`, { token: sa.token, body });
    const makeOrder = (over = {}) => {
        n += 1;
        return QCOrder.create({
            order_id: `QCO-9900${n}`, orderId: `QCO-9900${n}`, userId: customer._id, restaurantId: store._id,
            items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Atta', quantity: 14, price: 230 }],
            deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: point(75.9, 22.7) },
            pricing: { subtotal: 3220, total: 3240 }, payment: { method: 'cash', status: 'cod_pending' },
            orderStatus: 'confirmed', ...over,
        });
    };
    const bulkNeedingAuto = () => makeOrder({ orderType: 'bulk', bulk: { approvalRequired: true, approvalStatus: 'accepted', allowedVehicleTypes: ['auto', 'cab'] } });
    const assign = (order, rider, extra = {}) => admin('PATCH', `/orders/${order._id}/assign-rider`, { deliveryPartnerId: String(rider._id), ...extra });
    const holder = async (order) => String((await QCOrder.findById(order._id).lean()).dispatch.deliveryPartnerId || '');

    test('a bike rider on a bulk order that needs an auto is refused, and nothing is assigned', async () => {
        const order = await bulkNeedingAuto();
        const r = await assign(order, bike);
        assert.equal(r.status, 409, r.text);
        assert.match(r.body.message, /needs one of: auto, cab\. That rider is on a bike/);
        assert.equal(await holder(order), '');
    });

    test('forced on purpose, the bike rider is assigned', async () => {
        const order = await bulkNeedingAuto();
        const r = await assign(order, bike, { force: true });
        assert.equal(r.status, 200, r.text);
        assert.equal(await holder(order), String(bike._id));
    });

    test('the auto rider is assigned with no force', async () => {
        const order = await bulkNeedingAuto();
        const r = await assign(order, auto);
        assert.equal(r.status, 200, r.text);
        assert.equal(await holder(order), String(auto._id));
    });

    test('a bulk order with no vehicle limit, and an ordinary order, take any rider', async () => {
        const unlimited = await makeOrder({ orderType: 'bulk', bulk: { approvalRequired: true, approvalStatus: 'accepted', allowedVehicleTypes: [] } });
        assert.equal((await assign(unlimited, bike)).status, 200);
        const normal = await makeOrder(); // a different rider: one rider holds one delivery at a time
        assert.equal((await assign(normal, auto)).status, 200);
    });
});
