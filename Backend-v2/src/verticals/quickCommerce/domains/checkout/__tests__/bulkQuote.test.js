import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, makeItem, oid } from '../../../../../../tests/helpers/qcFactories.js';
import { createQuoteService } from '../quote.service.js';
import { createResolver } from '../../../../../core/settings/resolver.js';
import { PlatformSetting } from '../../../../../core/settings/setting.model.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { QCOrder } from '../../orders/order.model.js';
import { QCItem } from '../../menu/food.model.js';
import { QCFeeSettings } from '../../admin/feeSettings.model.js';
import { QCZone, QCDeliveryCommissionRule } from '../../admin/pricingConfig.models.js';
import { QCOffer } from '../../offers/offers.models.js';
import { billAddsUp } from '../../../../../core/pricing/bill.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const box = (minLat, maxLat, minLng, maxLng) => [
    { latitude: minLat, longitude: minLng }, { latitude: minLat, longitude: maxLng },
    { latitude: maxLat, longitude: maxLng }, { latitude: maxLat, longitude: minLng },
];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const addr = () => ({ street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75) });

describe('bulk orders in the quote: slab prices and the bulk flag (real MongoDB)', () => {
    let db; let svc; let settings; let zone; let store; let atta;
    const user = oid();

    before(async () => { db = await startTestDb(); await Promise.all([PlatformSetting.init(), QCOffer.init(), QCOrder.init(), Customer.init()]); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        settings = createResolver({ log: quiet });
        svc = createQuoteService({
            settings,
            distance: { resolveDeliveryDistanceKm: async () => ({ km: 2.5, source: 'road' }) },
            now: () => new Date('2026-10-28T12:00:00Z'),
        });
        zone = await QCZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        store = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id, restaurantName: 'Ramesh Kirana' });
        // Atta 5 kg: 250 normal, 240 from 6 packs, 230 from 12 packs. Sold by size.
        atta = await makeItem(store._id, {
            name: 'Atta', price: 250, variantsEnabled: true,
            variants: [{ name: '5 kg', price: 250, bulkSlabs: [{ minQty: 6, unitPrice: 240 }, { minQty: 12, unitPrice: 230 }] }],
        });
        await QCFeeSettings.create({ platformFee: 0, gstRate: 0, deliveryFeeComputationMode: 'distance_order_value' });
        await QCDeliveryCommissionRule.create([{ name: 'Near', minDistance: 0, maxDistance: 10, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 }]);
    });

    const variantId = () => String(atta.variants[0]._id);
    const turnOn = (value = { enabled: true, minAmount: 3000, minQuantity: 20 }) => settings.set('orders.bulk', { level: 'vertical', scopeId: 'quickCommerce', value });
    const quote = (qty, over = {}) => svc.calculateOrderPricing(user, {
        restaurantId: String(store._id),
        items: [{ itemId: String(atta._id), variantId: variantId(), quantity: qty }],
        address: addr(),
        ...over,
    });

    describe('bulk switched off (the default)', () => {
        test('slabs are ignored: 12 packs cost the normal price, and the order is normal', async () => {
            const { items, pricing: p } = await quote(12);
            assert.equal(items[0].price, 250);
            assert.equal(p.subtotal, 3000);
            assert.deepEqual([p.bulk.enabled, p.bulk.orderType, p.bulk.savings], [false, 'normal', 0]);
        });
    });

    describe('bulk switched on', () => {
        beforeEach(async () => { await turnOn(); });

        test('below the first slab: normal price, no saving, normal order', async () => {
            const { items, pricing: p } = await quote(5);
            assert.equal(items[0].price, 250);
            assert.equal(items[0].bulkSlab, null);
            assert.equal(p.subtotal, 1250);
            assert.deepEqual([p.bulk.enabled, p.bulk.orderType, p.bulk.savings], [true, 'normal', 0]);
        });

        test('the slab boundary: 6 packs is the first slab, 11 still is, 12 is the second', async () => {
            assert.equal((await quote(6)).items[0].price, 240);
            assert.equal((await quote(11)).items[0].price, 240);
            const { items, pricing: p } = await quote(12);
            assert.equal(items[0].price, 230);
            assert.equal(items[0].normalPrice, 250);
            assert.equal(items[0].bulkSlab, 12);
            assert.equal(p.subtotal, 2760);
            assert.equal(p.bulk.savings, 240);
        });

        test('the bill still adds up with a slab price in it', async () => {
            const { pricing: p } = await quote(12);
            assert.ok(billAddsUp(p.bill));
            assert.equal(p.total, 2780, '2760 of food + 20 delivery');
        });

        test('the order becomes bulk once the subtotal reaches the amount line (after the slab), and needs approval', async () => {
            const justUnder = await quote(13); // 13 x 230 = 2990
            assert.equal(justUnder.pricing.subtotal, 2990);
            assert.equal(justUnder.pricing.bulk.orderType, 'normal');
            const atLine = await quote(14); // 14 x 230 = 3220
            assert.equal(atLine.pricing.subtotal, 3220);
            assert.deepEqual([atLine.pricing.bulk.orderType, atLine.pricing.bulk.reason, atLine.pricing.bulk.requiresApproval], ['bulk', 'amount', true]);
        });

        test('one item at the quantity line makes it bulk even when the amount is small', async () => {
            const cheap = await makeItem(store._id, { name: 'Matchbox', price: 2 });
            const r = await svc.calculateOrderPricing(user, { restaurantId: String(store._id), items: [{ itemId: String(cheap._id), quantity: 20 }], address: addr() });
            assert.equal(r.pricing.subtotal, 40);
            assert.deepEqual([r.pricing.bulk.orderType, r.pricing.bulk.reason], ['bulk', 'quantity']);
        });

        test('twenty different items of one each is NOT bulk', async () => {
            const many = await Promise.all(Array.from({ length: 20 }, (_, i) => makeItem(store._id, { name: `Item ${i}`, price: 10 })));
            const r = await svc.calculateOrderPricing(user, { restaurantId: String(store._id), items: many.map((m) => ({ itemId: String(m._id), quantity: 1 })), address: addr() });
            assert.equal(r.pricing.bulk.orderType, 'normal');
        });

        test('approval can be switched off: a bulk order then needs none', async () => {
            await turnOn({ enabled: true, minAmount: 3000, requiresApproval: false });
            const { pricing: p } = await quote(14);
            assert.deepEqual([p.bulk.orderType, p.bulk.requiresApproval], ['bulk', false]);
        });

        test('a coupon works on a normal order but is refused on a bulk one, with a reason', async () => {
            await QCOffer.create({ couponCode: 'SAVE50', discountType: 'flat-price', discountValue: 50 });
            const normal = await quote(2, { couponCode: 'SAVE50' });
            assert.equal(normal.pricing.bulk.orderType, 'normal');
            assert.equal(normal.pricing.discount, 50, 'a normal order still gets its coupon');
            const bulk = await quote(14, { couponCode: 'SAVE50' });
            assert.equal(bulk.pricing.bulk.orderType, 'bulk');
            assert.equal(bulk.pricing.discount, 0);
            assert.equal(bulk.pricing.appliedCoupon, null);
            assert.equal(bulk.pricing.couponRejectedReason, 'Coupons cannot be used on bulk orders');
            assert.ok(billAddsUp(bulk.pricing.bill));
        });

        test('a client cannot name its own price, slab or order type', async () => {
            const r = await quote(2, { orderType: 'bulk' });
            const { items } = await svc.calculateOrderPricing(user, {
                restaurantId: String(store._id),
                items: [{ itemId: String(atta._id), variantId: variantId(), quantity: 2, price: 1, normalPrice: 1, bulkSlab: 99, unitPrice: 1 }],
                address: addr(),
            });
            assert.equal(items[0].price, 250);
            assert.equal(items[0].bulkSlab, null);
            assert.equal(r.pricing.bulk.orderType, 'normal');
        });

        test('a store override can switch bulk off for one store, and a zone override for a whole zone', async () => {
            await settings.set('orders.bulk', { level: 'partner', scopeId: String(store._id), value: { enabled: false } });
            assert.equal((await quote(12)).items[0].price, 250, 'store off');
            await settings.set('orders.bulk', { level: 'partner', scopeId: String(store._id), value: null });
            await settings.set('orders.bulk', { level: 'zone', scopeId: String(zone._id), value: { enabled: false } });
            assert.equal((await quote(12)).items[0].price, 250, 'zone off');
        });
    });

    test('a broken stored setting can never block a normal order', async () => {
        await PlatformSetting.collection.insertOne({ key: 'orders.bulk', level: 'vertical', scopeId: 'quickCommerce', value: 'garbage', version: 1 });
        const { pricing: p } = await quote(2);
        assert.equal(p.subtotal, 500);
        assert.equal(p.bulk.enabled, false);
    });

    test('an item with no variants is unaffected by slabs and by the bulk setting', async () => {
        await turnOn();
        const plain = await makeItem(store._id, { name: 'Salt', price: 20 });
        const r = await svc.calculateOrderPricing(user, { restaurantId: String(store._id), items: [{ itemId: String(plain._id), quantity: 3 }], address: addr() });
        assert.equal(r.items[0].price, 20);
        assert.equal(r.pricing.bulk.savings, 0);
    });

    test('a product sold without sizes uses the slabs on the product itself', async () => {
        await turnOn();
        const salt = await makeItem(store._id, { name: 'Salt', price: 20, bulkSlabs: [{ minQty: 12, unitPrice: 18 }] });
        const q = (qty) => svc.calculateOrderPricing(user, { restaurantId: String(store._id), items: [{ itemId: String(salt._id), quantity: qty }], address: addr() });
        assert.equal((await q(11)).items[0].price, 20);
        const r = await q(12);
        assert.deepEqual([r.items[0].price, r.items[0].normalPrice, r.items[0].bulkSlab, r.pricing.subtotal, r.pricing.bulk.savings], [18, 20, 12, 216, 24]);
    });

    test('with bulk switched off those product slabs are ignored too', async () => {
        const salt = await makeItem(store._id, { name: 'Salt', price: 20, bulkSlabs: [{ minQty: 12, unitPrice: 18 }] });
        const r = await svc.calculateOrderPricing(user, { restaurantId: String(store._id), items: [{ itemId: String(salt._id), quantity: 12 }], address: addr() });
        assert.equal(r.items[0].price, 20);
    });

    test('the stored slabs are what the model keeps', async () => {
        const row = await QCItem.findById(atta._id).lean();
        assert.deepEqual(row.variants[0].bulkSlabs.map((s) => [s.minQty, s.unitPrice]), [[6, 240], [12, 230]]);
    });
});
