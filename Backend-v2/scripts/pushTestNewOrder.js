import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { createPushService } from '../src/core/notifications/push.js';

/**
 * Dev-only: sends a real "new order" push to a restaurant's phone, shaped exactly like the one the order flow sends
 * (core/notifications/pushRules.js: data-only, so the app rings and opens full screen even when it is closed).
 *   node scripts/pushTestNewOrder.js                 to the restaurant that signs in with 9000000011 (Spice Route Kitchen)
 *   node scripts/pushTestNewOrder.js 9876500011      to another owner phone
 * No order is created: the alert shows a test order number. Close the app completely (swipe it away) first to test that case.
 */
const PHONE = process.argv[2] || '9000000011';

const run = async () => {
    if (config.nodeEnv === 'production') throw new Error('pushTestNewOrder is for development only and refuses to run in production');
    await connectMongo();
    const r = await FoodRestaurant.findOne({ ownerPhoneLast10: PHONE, deletedAt: null }).select('_id restaurantName').lean();
    if (!r) throw new Error(`No restaurant has the owner phone ${PHONE}.`);
    const push = createPushService();
    const id = `TEST-${Date.now().toString().slice(-6)}`;
    await push.deliver({ type: 'RESTAURANT', id: r._id }, {
        title: 'New order received', message: `Order #${id} - 2 items - Rs 396`, link: '/restaurant/orders/test', category: 'order',
        dedupeKey: `push-test:${id}`, dataOnly: true,
        data: { type: 'new_order', orderId: id, orderMongoId: `test-${id}`, itemCount: 2, total: 396, customerName: 'Test customer', restaurantName: r.restaurantName },
        ttlSeconds: 120,
    });
    // deliver sends in the background: give it a moment before the process ends
    await new Promise((res) => setTimeout(res, 4000));
    console.log(`Sent a test new-order push (${id}) to ${r.restaurantName}.`);
    await disconnectMongo();
};

run().catch((err) => { console.error(err.message); process.exit(1); });
