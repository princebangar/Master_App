import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createCustomerOrders } from '../customerOrders.service.js';
import { createOrderRoute } from '../orderRoute.js';

const uid = new mongoose.Types.ObjectId();
const oid = new mongoose.Types.ObjectId();
const rid = new mongoose.Types.ObjectId();

const order = (over = {}) => ({
    _id: oid,
    orderStatus: 'confirmed',
    deliveryAddress: { location: { coordinates: [75.9, 22.7] } },
    restaurantId: { restaurantName: 'R', location: { coordinates: [75.8, 22.72] } },
    dispatch: {},
    ...over,
});

const build = (o, calls) => {
    const Order = { findOne: () => ({ select: () => ({ populate: () => ({ lean: async () => o }) }) }) };
    const Partner = { findById: () => ({ select: () => ({ lean: async () => null }) }) };
    const fetchImpl = async (url) => {
        calls.push(url);
        return { json: async () => ({ status: 'OK', routes: [{ overview_polyline: { points: 'abc' }, legs: [{ duration: { value: 600 }, distance: { value: 2500 } }] }] }) };
    };
    const routes = createOrderRoute({ fetchImpl, mapSettings: { getDistanceMatrixApiKey: async () => 'k' } });
    return createCustomerOrders({ Order, Partner, routes });
};

describe('customer order route', () => {
    test('no rider yet: the planned road from the restaurant to the customer, as a preview with no rider position or arrival time', async () => {
        const calls = [];
        const r = await build(order(), calls).route(uid, oid, {});
        assert.equal(r.preview, true);
        assert.equal(r.origin, null);
        assert.equal(r.durationMins, null);
        assert.equal(r.polyline, 'abc');
        assert.equal(r.distanceKm, 2.5);
        assert.match(calls[0], /origin=22\.72,75\.8&destination=22\.7,75\.9/);
    });

    test('a rider has accepted: the rider position and arrival time, not a preview', async () => {
        const o = order({ dispatch: { status: 'accepted', deliveryPartnerId: rid }, lastRiderLocation: { coordinates: [75.85, 22.71] } });
        const r = await build(o, []).route(uid, oid, {});
        assert.equal(r.preview, undefined);
        assert.deepEqual(r.origin, { lat: 22.71, lng: 75.85 });
        assert.equal(r.durationMins, 10);
    });

    test('a finished order has no route preview', async () => {
        const r = await build(order({ orderStatus: 'delivered' }), []).route(uid, oid, {});
        assert.equal(r.preview, undefined);
        assert.equal(r.polyline, '');
    });
});
