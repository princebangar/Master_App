import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodChatMessage, FoodChatConversation } from '../src/verticals/food/domains/chat/chat.models.js';
import { createEventBus, EVENTS } from '../src/core/realtime/events.js';
import { createSocketDispatcher } from '../src/core/realtime/dispatcher.js';
import { startPushRules } from '../src/core/notifications/pushRules.js';

describe('food chat over HTTP: order chat and support chat (real app, real replica set)', () => {
    let app; let customer; let other; let restaurant; let otherRestaurant; let rider; let otherRider;
    let ut; let ot; let rt; let ort; let dt; let odt; let n = 0;

    before(async () => {
        app = await startAdminApp();
        await Promise.all([FoodChatMessage.init(), FoodChatConversation.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        customer = await Customer.create({ phone: '9300000001', name: 'Asha' });
        other = await Customer.create({ phone: '9300000002', name: 'Bala' });
        restaurant = await makeRestaurant();
        otherRestaurant = await makeRestaurant();
        rider = await FoodDeliveryPartner.create({ phone: '9877100001', name: 'Imran', status: 'approved' });
        otherRider = await FoodDeliveryPartner.create({ phone: '9877100002', name: 'Other', status: 'approved' });
        const t = (id, role) => signAccessToken({ userId: String(id), role });
        ut = t(customer._id, 'USER'); ot = t(other._id, 'USER');
        rt = t(restaurant._id, 'RESTAURANT'); ort = t(otherRestaurant._id, 'RESTAURANT');
        dt = t(rider._id, 'DELIVERY_PARTNER'); odt = t(otherRider._id, 'DELIVERY_PARTNER');
    });

    const C = (token) => (method, path, body) => app.call(method, `/food/chat${path}`, { token, body });
    const makeOrder = (over = {}) => {
        n += 1;
        return FoodOrder.create({
            order_id: `FOD-8800${n}`, orderId: `FOD-8800${n}`, userId: customer._id, restaurantId: restaurant._id,
            items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: 100 }],
            deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } },
            pricing: { subtotal: 100, total: 120 }, payment: { method: 'cash', status: 'cod_pending' },
            orderStatus: 'picked_up', dispatch: { deliveryPartnerId: rider._id, status: 'accepted' }, ...over,
        });
    };

    test('no token is 401; a customer and a rider of the same order chat; the thread is keyed on the order id; reading marks read', async () => {
        assert.equal((await C(null)('GET', '/conversations')).status, 401);
        const o = await makeOrder();
        const sent = await C(ut)('POST', '/messages', { orderId: String(o._id), text: '  Gate 2 please  ' });
        assert.equal(sent.status, 201, JSON.stringify(sent.body));
        const m = sent.body.data.message;
        assert.equal(m.conversationId, String(o._id));
        assert.equal(m.recipientRole, 'DELIVERY_PARTNER');
        assert.equal(m.recipientId, String(rider._id));
        assert.equal(m.text, 'Gate 2 please');

        const reply = await C(dt)('POST', '/messages', { orderId: String(o._id), text: 'On my way' });
        assert.equal(reply.status, 201);
        assert.equal(reply.body.data.message.recipientId, String(customer._id));

        const list = (await C(dt)('GET', '/conversations')).body.data.conversations;
        assert.equal(list.length, 1);
        assert.equal(list[0].unread, 1);
        assert.equal(list[0].lastMessage, 'On my way');
        assert.equal(list[0].peerToken, `USER:${customer._id}`);

        const h = (await C(dt)('GET', `/messages?conversationId=${o._id}`)).body.data;
        assert.deepEqual(h.messages.map((x) => x.text), ['Gate 2 please', 'On my way']);
        assert.equal((await C(dt)('GET', '/conversations')).body.data.conversations[0].unread, 0);
        assert.equal((await C(ut)('GET', `/conversations?orderId=${o._id}`)).body.data.conversations[0].unread, 1);
        assert.equal((await C(ut)('PATCH', `/conversations/${o._id}/read`)).body.data.updated, 1);
    });

    test('one tap is one message: the same clientId sent again, or twice at once, is stored once and returned as the same message', async () => {
        const o = await makeOrder();
        const body = { orderId: String(o._id), text: 'At the gate', clientId: 'tap-1' };
        const first = await C(ut)('POST', '/messages', body);
        assert.equal(first.status, 201, JSON.stringify(first.body));
        assert.equal(first.body.data.message.clientId, 'tap-1');
        const retry = await C(ut)('POST', '/messages', body);
        assert.equal(retry.body.data.message.id, first.body.data.message.id);
        const both = await Promise.all([C(ut)('POST', '/messages', { ...body, clientId: 'tap-2' }), C(ut)('POST', '/messages', { ...body, clientId: 'tap-2' })]);
        assert.equal(both[0].body.data.message.id, both[1].body.data.message.id);
        // the same clientId from the OTHER side is that person's own message
        const rider = await C(dt)('POST', '/messages', { ...body, text: 'Coming', clientId: 'tap-1' });
        assert.notEqual(rider.body.data.message.id, first.body.data.message.id);
        const h = (await C(dt)('GET', `/messages?conversationId=${o._id}`)).body.data;
        assert.deepEqual(h.messages.map((x) => x.text), ['At the gate', 'At the gate', 'Coming']);
        assert.equal((await C(ut)('POST', '/messages', { ...body, clientId: 'x'.repeat(65) })).status, 400);
    });

    test('outsiders: another customer, rider or restaurant cannot write on the order nor read the thread (404); bad input is 400', async () => {
        const o = await makeOrder();
        await C(ut)('POST', '/messages', { orderId: String(o._id), text: 'hi' });
        assert.equal((await C(ot)('POST', '/messages', { orderId: String(o._id), text: 'hi' })).status, 404);
        assert.equal((await C(odt)('POST', '/messages', { orderId: String(o._id), text: 'hi' })).status, 404);
        assert.equal((await C(ort)('POST', '/messages', { orderId: String(o._id), peerRole: 'USER', text: 'hi' })).status, 404);
        assert.equal((await C(ot)('GET', `/messages?conversationId=${o._id}`)).status, 404);
        assert.equal((await C(ot)('PATCH', `/conversations/${o._id}/read`)).status, 404);
        assert.equal((await C(ot)('GET', '/conversations')).body.data.conversations.length, 0);

        assert.equal((await C(ut)('POST', '/messages', { orderId: String(o._id), text: '   ' })).status, 400);
        assert.equal((await C(ut)('POST', '/messages', { orderId: String(o._id), text: 'x'.repeat(2001) })).status, 400);
        assert.equal((await C(ut)('POST', '/messages', { text: 'no order' })).status, 400);
        assert.equal((await C(ut)('POST', '/messages', { orderId: 'nope', text: 'x' })).status, 400);
        assert.equal((await C(ut)('POST', '/messages', { orderId: String(new mongoose.Types.ObjectId()), text: 'x' })).status, 404);
        assert.equal((await C(ut)('POST', '/messages', { orderId: String(o._id), peerRole: 'USER', text: 'me' })).status, 400);
        assert.equal((await C(ut)('POST', '/messages', { orderId: String(o._id), peerRole: 'KING', text: 'x' })).status, 400);
        assert.equal((await C(ut)('GET', '/messages')).status, 400);
        assert.equal((await FoodChatMessage.countDocuments()), 1);
    });

    test('a restaurant must name its side; no rider yet is a clear 400; peerId from the client is ignored for order chat', async () => {
        const o = await makeOrder({ orderStatus: 'preparing', dispatch: { deliveryPartnerId: null, status: 'unassigned' } });
        assert.equal((await C(rt)('POST', '/messages', { orderId: String(o._id), text: 'x' })).status, 400);
        assert.match((await C(ut)('POST', '/messages', { orderId: String(o._id), text: 'x' })).body.message, /No delivery partner/);
        const r = await C(rt)('POST', '/messages', { orderId: String(o._id), peerRole: 'USER', peerId: String(other._id), text: 'Your food is being prepared' });
        assert.equal(r.status, 201);
        assert.equal(r.body.data.message.recipientId, String(customer._id)); // not the "other" the client named
        assert.equal((await C(ut)('GET', '/conversations')).body.data.conversations[0].unread, 1);
    });

    test('an order chat closes two hours after the order ends; a live or just-delivered order still chats', async () => {
        const fresh = await makeOrder({ orderStatus: 'delivered', deliveryState: { deliveredAt: new Date(Date.now() - 30 * 60_000) } });
        assert.equal((await C(ut)('POST', '/messages', { orderId: String(fresh._id), text: 'thanks' })).status, 201);
        const old = await makeOrder({ orderStatus: 'delivered', deliveryState: { deliveredAt: new Date(Date.now() - 3 * 3600_000) } });
        const r = await C(ut)('POST', '/messages', { orderId: String(old._id), text: 'hello?' });
        assert.equal(r.status, 409);
        assert.match(r.body.message, /support/);
        const cancelled = await makeOrder({ orderStatus: 'cancelled_by_user', cancelledAt: new Date(Date.now() - 5 * 3600_000) });
        assert.equal((await C(dt)('POST', '/messages', { orderId: String(cancelled._id), text: 'x' })).status, 409);
    });

    test('support chat: a customer opens a thread (same thread on a double tap), support replies, closes it, the customer cannot write into a closed thread', async () => {
        const o = await makeOrder();
        const open1 = await C(ut)('POST', '/conversations', { title: 'I want to cancel my order', orderId: String(o._id) });
        const open2 = await C(ut)('POST', '/conversations', { title: 'again', orderId: String(o._id) });
        assert.equal(open1.status, 201);
        assert.equal(open1.body.data.conversation.conversationId, open2.body.data.conversation.conversationId);
        assert.equal(open2.body.data.conversation.title, 'I want to cancel my order');
        const cid = open1.body.data.conversation.conversationId;

        const ask = await C(ut)('POST', '/messages', { peerRole: 'ADMIN', orderId: String(o._id), text: 'Please cancel' });
        assert.equal(ask.status, 201);
        assert.equal(ask.body.data.message.conversationId, cid);
        // another customer cannot open a support thread about my order
        assert.equal((await C(ot)('POST', '/conversations', { orderId: String(o._id) })).status, 404);

        const reader = await app.makeAdmin({ permissions: ['support.read'] });
        const writer = await app.makeAdmin({ permissions: ['support.write'] });
        const nobody = await app.makeAdmin({ permissions: ['orders.read'] });
        const A = (a) => C(a.token);
        assert.equal((await A(nobody)('GET', '/conversations')).status, 403);
        const inbox = (await A(reader)('GET', '/conversations')).body.data.conversations;
        assert.equal(inbox.length, 1);
        assert.equal(inbox[0].title, 'I want to cancel my order');
        assert.equal(inbox[0].unread, 1);
        assert.equal((await A(reader)('POST', '/messages', { peerRole: 'USER', peerId: String(customer._id), orderId: String(o._id), text: 'x' })).status, 403);

        const reply = await A(writer)('POST', '/messages', { peerRole: 'USER', peerId: String(customer._id), orderId: String(o._id), text: 'Done, cancelled' });
        assert.equal(reply.status, 201);
        assert.equal(reply.body.data.message.conversationId, cid);
        assert.equal(reply.body.data.message.senderId, String(writer.admin._id));
        assert.equal((await A(writer)('POST', '/messages', { peerRole: 'USER', peerId: String(new mongoose.Types.ObjectId()), text: 'x' })).status, 400);
        assert.equal((await A(writer)('POST', '/messages', { text: 'to whom?' })).status, 400);

        assert.equal((await C(ut)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'in_progress' })).status, 403);
        assert.equal((await A(writer)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'in_progress' })).body.data.conversation.status, 'in_progress');
        const closed = await A(writer)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'closed' });
        assert.equal(closed.body.data.conversation.status, 'closed');
        assert.ok(closed.body.data.conversation.closedAt);
        assert.equal((await A(writer)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'weird' })).status, 400);
        assert.equal((await C(ot)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'open' })).status, 404);

        const refused = await C(ut)('POST', '/messages', { peerRole: 'ADMIN', orderId: String(o._id), text: 'one more thing' });
        assert.equal(refused.status, 409);
        // reopening lets the customer write again
        assert.equal((await C(ut)('PATCH', `/conversations/${encodeURIComponent(cid)}/status`, { status: 'open' })).body.data.conversation.closedAt, null);
        assert.equal((await C(ut)('POST', '/messages', { peerRole: 'ADMIN', orderId: String(o._id), text: 'one more thing' })).status, 201);
        const h = (await C(ut)('GET', `/messages?conversationId=${encodeURIComponent(cid)}`)).body.data.messages.map((x) => x.text);
        assert.deepEqual(h, ['Please cancel', 'Done, cancelled', 'one more thing']);
    });

    test('a non-admin thread through POST /conversations needs a shared order with both sides on it', async () => {
        const o = await makeOrder();
        assert.equal((await C(ut)('POST', '/conversations', { peerToken: `DELIVERY_PARTNER:${rider._id}` })).status, 400);
        assert.equal((await C(ut)('POST', '/conversations', { peerToken: `DELIVERY_PARTNER:${otherRider._id}`, orderId: String(o._id) })).status, 404);
        assert.equal((await C(ut)('POST', '/conversations', { peerToken: `USER:${customer._id}` })).status, 400);
        assert.equal((await C(ut)('POST', '/conversations', { peerToken: 'BOSS:1' })).status, 400);
        assert.equal((await C(ut)('POST', '/conversations', { peerToken: `RESTAURANT:${restaurant._id}`, orderId: String(o._id) })).status, 201);
    });

    test('socket and push: both sides of the thread get chat:message (support in admin:support); the recipient gets a push without an inbox row', async () => {
        const bus = createEventBus();
        const emitted = [];
        createSocketDispatcher({ bus, emit: (rooms, event, payload) => emitted.push({ rooms, event, payload }) });
        const pushes = [];
        const push = { deliver: async () => assert.fail('chat must not write an inbox row'), deliverMany: async (to, spec, o) => { pushes.push({ to, spec, o }); return { jobs: 1 }; } };
        startPushRules({ bus, push, log: { error: () => {} } });

        const message = { id: 'm1', conversationId: 'c1', orderId: 'o1', text: 'hello', senderRole: 'USER' };
        bus.publish(EVENTS.CHAT_MESSAGE, { vertical: 'food', message, audience: [{ role: 'USER', id: 'u1' }, { role: 'DELIVERY_PARTNER', id: 'd1' }], recipient: { role: 'DELIVERY_PARTNER', id: 'd1' }, senderRole: 'USER' });
        bus.publish(EVENTS.CHAT_MESSAGE, { message: { ...message, id: 'm2' }, audience: [{ role: 'USER', id: 'u1' }, { role: 'ADMIN', id: null }], recipient: { role: 'ADMIN', id: null }, senderRole: 'USER' });
        bus.publish(EVENTS.CHAT_CONVERSATION_UPDATED, { conversation: { conversationId: 'c1', status: 'closed' }, audience: [{ role: 'ADMIN', id: null }, { role: 'USER', id: 'u1' }] });
        await bus.idle();

        assert.deepEqual(emitted[0].rooms, ['user:u1', 'rider:d1']);
        assert.equal(emitted[0].event, 'chat:message');
        assert.deepEqual(emitted[1].rooms, ['user:u1', 'admin:support']);
        assert.equal(emitted[2].event, 'chat:conversation_update');
        assert.equal(pushes.length, 1); // no push to the shared admin inbox
        assert.deepEqual(pushes[0].to, [{ type: 'DELIVERY_PARTNER', id: 'd1' }]);
        assert.equal(pushes[0].spec.title, 'New message from customer');
        assert.equal(pushes[0].spec.data.conversationId, 'c1');
        // the app opens the chat of this order in the right business when the push is tapped
        assert.deepEqual([pushes[0].spec.data.type, pushes[0].spec.data.orderId, pushes[0].spec.data.vertical], ['chat_message', 'o1', 'food']);
        assert.equal(pushes[0].o.dedupeKey, 'chat:m1');
    });
});
