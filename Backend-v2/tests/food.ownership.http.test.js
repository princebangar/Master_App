import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeItem } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { notify } from '../src/core/notifications/inbox.js';
import { FoodCategory } from '../src/verticals/food/domains/menu/category.model.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { FoodZone, FoodDeliveryCommissionRule } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';

/**
 * One sweep over every Food endpoint that takes an id: customer A, restaurant A and rider A own the data; customer B,
 * restaurant B and rider B (real, signed-in accounts) call each endpoint with A's ids. Every call must be refused and
 * nothing of A's may change. The owners' own reads come first, so a mistyped path cannot pass as a refusal.
 */
const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });

describe('food: one account cannot read or change another account\'s data (real app, real replica set)', () => {
    let db; let server; let base;
    const A = {}; const B = {};
    const ids = {};

    const call = async (method, path, auth, body) => {
        const headers = { 'content-type': 'application/json' };
        if (auth) headers.authorization = `Bearer ${auth}`;
        const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const made = async (method, path, auth, body) => {
        const r = await call(method, path, auth, body);
        assert.ok(r.status === 200 || r.status === 201, `setup ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
        return r.body.data;
    };
    const idOf = (o) => String(o?._id || o?.id);

    before(async () => {
        db = await startTestDb();
        server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/food`;
        await Promise.all(Object.values(mongoose.models).map((m) => m.init().catch(() => {})));

        const zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18 });
        await FoodDeliveryCommissionRule.create({ name: 'All', minDistance: 0, maxDistance: null, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 });
        let n = 0;
        for (const [who, phone] of [[A, '1'], [B, '2']]) {
            n += 1;
            who.customer = await Customer.create({ phone: `940000000${phone}`, name: `Customer ${n}` });
            who.restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id });
            who.item = await makeItem(who.restaurant._id, { name: `Biryani ${n}`, price: 280 });
            who.item2 = await makeItem(who.restaurant._id, { name: `Naan ${n}`, price: 60 });
            who.rider = await FoodDeliveryPartner.create({ phone: `950000000${phone}`, name: `Rider ${n}`, status: 'approved', isOnline: true, location: point(75.861, 22.72) });
            who.c = signAccessToken({ userId: idOf(who.customer), role: 'USER' });
            who.r = signAccessToken({ userId: idOf(who.restaurant), role: 'RESTAURANT' });
            who.d = signAccessToken({ userId: idOf(who.rider), role: 'DELIVERY_PARTNER' });
        }

        // everything below belongs to A
        const order = await made('POST', '/orders', A.c, {
            restaurantId: idOf(A.restaurant), items: [{ itemId: idOf(A.item), quantity: 1 }], paymentMethod: 'cash',
            address: { street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) },
        });
        ids.order = idOf(order.order);
        await made('PATCH', `/restaurant/orders/${ids.order}/status`, A.r, { orderStatus: 'confirmed' });
        await made('PATCH', `/delivery/orders/${ids.order}/accept`, A.d, {});
        const addresses = await made('POST', '/user/addresses', A.c, { label: 'Home', street: '12 MG Road', city: 'Indore', state: 'MP', zipCode: '452010', latitude: 22.75, longitude: 75.9 });
        ids.address = idOf(addresses.address || addresses.addresses?.[0] || addresses);
        ids.noteC = String((await notify('USER', idOf(A.customer), { title: 'A only' })).id);
        ids.noteR = String((await notify('RESTAURANT', idOf(A.restaurant), { title: 'A only' })).id);
        ids.noteD = String((await notify('DELIVERY_PARTNER', idOf(A.rider), { title: 'A only' })).id);
        ids.category = idOf(await FoodCategory.create({ name: 'A private', restaurantId: A.restaurant._id, createdByRestaurantId: A.restaurant._id }));
        const combo = await made('POST', '/restaurant/combos', A.r, { name: 'A combo', comboPrice: 250, components: [{ itemId: idOf(A.item), quantity: 1 }, { itemId: idOf(A.item2), quantity: 1 }] });
        ids.combo = idOf(combo.combo);
        ids.zone = idOf((await made('POST', '/restaurant/zones', A.r, { name: 'A zone', latitude: 22.75, longitude: 75.89, radiusKm: 5 })).zone);
        ids.ticketR = idOf((await made('POST', '/restaurant/support/tickets', A.r, { subject: 'Payout missing', description: 'My payout has not arrived yet.' })).ticket);
        ids.ticketD = idOf((await made('POST', '/delivery/support-tickets', A.d, { subject: 'Payout missing', description: 'My payout has not arrived yet.' })).ticket);
        ids.emergency = idOf((await made('POST', '/delivery/order-emergency-requests', A.d, { orderId: ids.order, reason: 'My bike broke down on the way' })).request);
        ids.conversation = (await made('POST', '/chat/messages', A.c, { orderId: ids.order, text: 'private words of customer A' })).message.conversationId;
        await made('POST', '/chat/conversations', A.c, { orderId: ids.order }); // A's own thread with support
        ids.support = (await mongoose.connection.db.collection('food_chat_conversations').findOne({})).conversationId;
        assert.ok(ids.conversation && ids.support);
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });

    /** Everything A owns, as stored: it must be byte for byte the same after the attacks. */
    const snapshot = async () => {
        const c = mongoose.connection.db;
        const out = {};
        for (const name of ['food_orders', 'food_items', 'food_categories', 'food_zones', 'food_restaurants', 'food_delivery_partners', 'notifications', 'food_chat_conversations', 'food_chat_messages', 'food_delivery_order_emergency_requests', 'users', 'support_tickets']) {
            out[name] = await c.collection(name).find({}, { projection: { updatedAt: 0, lastSeenAt: 0 } }).sort({ _id: 1 }).toArray();
        }
        for (const name of ['food_orders', 'food_chat_messages', 'users', 'support_tickets']) assert.ok(out[name].length, `snapshot reads nothing from ${name}`);
        return JSON.stringify(out);
    };

    test('the owners can read their own data on these paths (so a refusal below is a real refusal)', async () => {
        const own = [
            [A.c, `/orders/${ids.order}`], [A.c, `/orders/${ids.order}/payments`], [A.c, `/orders/${ids.order}/cancel-quote`],
            [A.r, `/restaurant/orders/${ids.order}`], [A.r, `/restaurant/outlets/${idOf(A.restaurant)}/details`], [A.r, `/restaurant/support/tickets/${ids.ticketR}`],
            [A.d, `/delivery/orders/${ids.order}`], [A.d, `/delivery/orders/${ids.order}/payment-status`], [A.d, `/delivery/support-tickets/${ids.ticketD}`], [A.d, `/delivery/order-emergency-requests/${ids.emergency}`],
            [A.c, `/chat/messages?conversationId=${ids.conversation}`],
        ];
        for (const [auth, path] of own) assert.equal((await call('GET', path, auth)).status, 200, path);
    });

    const attacks = () => {
        const o = ids.order; const rid = idOf(A.restaurant);
        const customer = [
            ['GET', `/orders/${o}`], ['GET', `/orders/${o}/route`], ['GET', `/orders/${o}/payments`], ['GET', `/orders/${o}/cancel-quote`],
            ['PATCH', `/orders/${o}/cancel`, { reason: 'not mine' }], ['PATCH', `/orders/${o}/instructions`, { instructions: 'leave it with me' }], ['PATCH', `/orders/${o}/ratings`, { restaurantRating: 1 }],
            ['PATCH', `/user/addresses/${ids.address}`, { street: 'moved' }], ['DELETE', `/user/addresses/${ids.address}`], ['PATCH', `/user/addresses/${ids.address}/default`, {}],
            ['PATCH', `/notifications/${ids.noteC}/read`, {}], ['DELETE', `/notifications/${ids.noteC}`],
            ['GET', `/chat/messages?conversationId=${ids.conversation}`], ['PATCH', `/chat/conversations/${ids.conversation}/read`, {}], ['PATCH', `/chat/conversations/${ids.conversation}/status`, { status: 'closed' }],
            ['GET', `/chat/messages?conversationId=${ids.support}`], ['PATCH', `/chat/conversations/${ids.support}/status`, { status: 'closed' }],
            ['POST', '/chat/conversations', { orderId: o }], ['POST', '/chat/messages', { orderId: o, text: 'intruder' }],
        ];
        const restaurant = [
            ['GET', `/restaurant/orders/${o}`], ['PATCH', `/restaurant/orders/${o}/status`, { orderStatus: 'cancelled_by_restaurant', note: 'not mine' }],
            ['GET', `/restaurant/orders/${o}/pickup-code`], ['POST', `/restaurant/orders/${o}/resend-notification`, {}],
            ['GET', `/restaurant/outlets/${rid}/details`], ['PUT', `/restaurant/outlets/${rid}/details`, { restaurantName: 'taken over' }], ['PATCH', `/restaurant/outlets/${rid}/accepting`, { isAcceptingOrders: false }],
            ['DELETE', `/restaurant/outlets/${rid}`], ['POST', '/restaurant/outlets/switch', { restaurantId: rid }],
            ['PATCH', `/restaurant/zones/${ids.zone}`, { radiusKm: 20 }], ['DELETE', `/restaurant/zones/${ids.zone}`],
            ['PATCH', `/restaurant/categories/${ids.category}`, { name: 'renamed' }], ['DELETE', `/restaurant/categories/${ids.category}`],
            ['PATCH', `/restaurant/foods/${idOf(A.item)}`, { price: 1 }], ['DELETE', `/restaurant/foods/${idOf(A.item)}`],
            ['PATCH', `/restaurant/combos/${ids.combo}/status`, { isActive: false }], ['PUT', `/restaurant/combos/${ids.combo}`, { name: 'x', comboPrice: 1, components: [{ itemId: idOf(B.item), quantity: 1 }, { itemId: idOf(B.item2), quantity: 1 }] }],
            ['DELETE', `/restaurant/combos/${ids.combo}`], ['POST', `/restaurant/reviews/${o}/reply`, { reply: 'not my customer' }],
            ['GET', `/restaurant/support/tickets/${ids.ticketR}`],
            ['PATCH', `/notifications/${ids.noteR}/read`, {}], ['DELETE', `/notifications/${ids.noteR}`],
            ['GET', `/chat/messages?conversationId=${ids.conversation}`],
        ];
        const rider = [
            ['GET', `/delivery/orders/${o}`], ['GET', `/delivery/orders/${o}/route`], ['PATCH', `/delivery/orders/${o}/accept`, {}], ['PATCH', `/delivery/orders/${o}/reject`, { reason: 'not mine' }],
            ['PATCH', `/delivery/orders/${o}/reached-pickup`, {}], ['PATCH', `/delivery/orders/${o}/confirm-pickup`, {}], ['PATCH', `/delivery/orders/${o}/reached-drop`, {}], ['PATCH', `/delivery/orders/${o}/complete`, { otp: '0000' }],
            ['PATCH', `/delivery/orders/${o}/status`, { status: 'picked_up' }], ['POST', `/delivery/orders/${o}/verify-drop-otp`, { otp: '0000' }], ['POST', `/delivery/orders/${o}/bill-photo`, {}],
            ['PATCH', `/delivery/orders/${o}/rate-customer`, { rating: 1 }], ['POST', `/delivery/orders/${o}/collect/cash`, {}], ['POST', `/delivery/orders/${o}/collect/qr`, {}], ['GET', `/delivery/orders/${o}/payment-status`],
            ['GET', `/delivery/support-tickets/${ids.ticketD}`], ['GET', `/delivery/order-emergency-requests/${ids.emergency}`], ['POST', '/delivery/order-emergency-requests', { orderId: o, reason: 'not my order at all' }],
            ['PATCH', `/notifications/${ids.noteD}/read`, {}], ['DELETE', `/notifications/${ids.noteD}`],
            ['GET', `/chat/messages?conversationId=${ids.conversation}`],
        ];
        return { customer, restaurant, rider };
    };

    const sweep = async (tokenOf, list, allowed) => {
        const leaks = [];
        for (const [method, path, body] of list) {
            const r = await call(method, path, tokenOf, body);
            const text = JSON.stringify(r.body || {});
            // the address book answers 400 "Address not found" for an id that is not yours: a refusal too
            const refusedAddress = r.status === 400 && r.body?.message === 'Address not found';
            const secret = /private words of customer A|12 MG Road|9400000001/.test(text);
            if ((!allowed.includes(r.status) && !refusedAddress) || secret || r.body?.message === 'Route not found') leaks.push(`${method} ${path} -> ${r.status} ${text.slice(0, 160)}`);
        }
        return leaks;
    };

    for (const [name, key] of [['customer', 'c'], ['restaurant', 'r'], ['rider', 'd']]) {
        test(`another ${name} is refused on every one of them and nothing changes`, async () => {
            const before = await snapshot();
            // 409 only where "someone else already has it" is the honest answer
            const leaks = await sweep(B[key], attacks()[name], [403, 404, 409]);
            assert.deepEqual(leaks, []);
            assert.equal(await snapshot(), before, 'A\'s stored data changed');
        });
    }

    test('a token of the wrong role cannot use the other apps\' endpoints, and no token gets nothing', async () => {
        const before = await snapshot();
        const { customer, restaurant, rider } = attacks();
        const orderOnly = (list, prefix) => list.filter(([, p]) => p.startsWith(prefix));
        const leaks = [
            ...await sweep(A.c, [...orderOnly(restaurant, '/restaurant/'), ...orderOnly(rider, '/delivery/')], [401, 403, 404]),
            ...await sweep(A.r, [...orderOnly(customer, '/orders/'), ...orderOnly(customer, '/user/'), ...orderOnly(rider, '/delivery/')], [401, 403]),
            ...await sweep(A.d, [...orderOnly(customer, '/orders/'), ...orderOnly(customer, '/user/'), ...orderOnly(restaurant, '/restaurant/')], [401, 403, 404]),
            ...await sweep(null, [...customer, ...restaurant, ...rider], [401]),
        ];
        assert.deepEqual(leaks, []);
        assert.equal(await snapshot(), before, 'A\'s stored data changed');
    });

    // last: it moves A's order to the other rider
    test('after the order moves to another rider, each rider reads only what was said to or by them', async () => {
        await mongoose.connection.db.collection('food_orders').updateOne({ _id: new mongoose.Types.ObjectId(ids.order) }, { $set: { 'dispatch.deliveryPartnerId': B.rider._id } });
        const said = await call('POST', '/chat/messages', A.c, { orderId: ids.order, text: 'gate code for the new rider 4411' });
        assert.equal(said.status, 201, JSON.stringify(said.body));
        const read = async (auth) => {
            const r = await call('GET', `/chat/messages?conversationId=${ids.conversation}`, auth);
            return { status: r.status, texts: (r.body?.data?.messages || []).map((m) => m.text) };
        };
        assert.deepEqual(await read(A.d), { status: 200, texts: ['private words of customer A'] }, 'the first rider must not read what came after them');
        assert.deepEqual(await read(B.d), { status: 200, texts: ['gate code for the new rider 4411'] }, 'the new rider reads their own, not what the first rider was told');
        assert.deepEqual(await read(A.c), { status: 200, texts: ['private words of customer A', 'gate code for the new rider 4411'] }, 'the customer keeps the whole thread');
        assert.equal((await read(B.c)).status, 404);
    });
});
