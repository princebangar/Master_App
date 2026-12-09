import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { credit } from '../customerWallet.js';
import { createWalletTopup } from '../walletTopup.js';
import { FoodOrder } from '../../../engines/commerce/orders/order.model.js';
import { QCOrder } from '../../../verticals/quickCommerce/domains/orders/order.model.js';

let db;
const id = () => new mongoose.Types.ObjectId();

before(async () => { db = await startTestDb(); });
after(() => db.stop());
beforeEach(() => db.clear());

describe('wallet transactions', () => {
    test('a row about an order carries the order number the customer knows', async () => {
        const user = id(); const food = id(); const grocery = id(); const gone = id();
        await FoodOrder.collection.insertOne({ _id: food, order_id: 'FOD-10000001' });
        await QCOrder.collection.insertOne({ _id: grocery, order_id: 'QCO-10000002' });
        const rows = [['food', food], ['grocery', grocery], ['gone', gone], ['other', 'not-an-id']];
        for (const [key, orderId] of rows) await credit(user, 10, { referenceKey: key, type: 'refund', description: key, metadata: { orderId: String(orderId) } });
        await credit(user, 10, { referenceKey: 'plain', description: 'plain' });

        const { transactions } = await createWalletTopup().transactions(user);
        const by = Object.fromEntries(transactions.map((t) => [t.description, t]));
        assert.equal(by.food.orderNumber, 'FOD-10000001');
        assert.equal(by.grocery.orderNumber, 'QCO-10000002');
        assert.equal(by.food.metadata.orderId, String(food), 'the id stays: the app opens the order with it');
        for (const k of ['gone', 'other', 'plain']) assert.equal(by[k].orderNumber, undefined);
    });
});
