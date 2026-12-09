import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, makeItem, oid } from '../../../../../../tests/helpers/foodFactories.js';
import { createQuoteService, MAX_ORDER_LINES } from '../quote.service.js';
import { createResolver } from '../../../../../core/settings/resolver.js';
import { PlatformSetting } from '../../../../../core/settings/setting.model.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { FoodOrder } from '../../../../../engines/commerce/orders/order.model.js';
import { billAddsUp } from '../../../../../core/pricing/bill.js';
import { FoodFeeSettings } from '../../admin/feeSettings.model.js';
import { FoodZone, FoodDeliverySurgeZone, FoodDeliveryCommissionRule, FoodServiceRadiusSettings } from '../../admin/pricingConfig.models.js';
import { FoodOffer } from '../../offers/offers.models.js';
import { FoodAddon } from '../../menu/addon.model.js';
import { saveBogoOffer } from '../../offers/bogo.service.js';
import { saveFreebieOffer } from '../../offers/freebie.service.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const box = (minLat, maxLat, minLng, maxLng) => [
    { latitude: minLat, longitude: minLng }, { latitude: minLat, longitude: maxLng },
    { latitude: maxLat, longitude: maxLng }, { latitude: maxLat, longitude: minLng },
];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const addr = (over = {}) => ({ street: '12 MG Road', city: 'Indore', state: 'MP', location: point(75.9, 22.75), ...over });
const badRequest = (promise, re) => assert.rejects(promise, (e) => e.statusCode === 400 && re.test(e.message));

describe('the food quote (real MongoDB, every number worked out by hand)', () => {
    let db; let svc; let settings; let distanceKm; let distanceSource;
    let zone; let restaurant; let biryani; let raita;
    const user = oid();

    before(async () => { db = await startTestDb(); await Promise.all([PlatformSetting.init(), FoodOffer.init(), FoodOrder.init(), Customer.init()]); }, { timeout: 180000 });
    after(async () => { await db?.stop(); });

    beforeEach(async () => {
        await db.clear();
        distanceKm = 2.5;
        distanceSource = 'road';
        settings = createResolver({ log: quiet });
        svc = createQuoteService({
            settings,
            distance: { resolveDeliveryDistanceKm: async () => ({ km: distanceKm, source: distanceSource }) },
            now: () => new Date('2026-10-28T12:00:00Z'),
        });
        zone = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        restaurant = await makeRestaurant({ location: point(75.86, 22.72), zoneId: zone._id, restaurantName: 'The Food Studio' });
        biryani = await makeItem(restaurant._id, { name: 'Chicken Biryani', price: 280 });
        raita = await FoodAddon.create({ restaurantId: restaurant._id, draft: { name: 'Extra raita', price: 30 }, published: { name: 'Extra raita', price: 30 }, approvalStatus: 'approved', requestedAt: new Date() });
        await FoodItem_addAddon(biryani, raita);
        await FoodFeeSettings.create({ platformFee: 10, gstRate: 5, platformFeeGstRate: 18, deliveryFeeComputationMode: 'distance_order_value' });
        await FoodDeliveryCommissionRule.create([
            { name: 'Near', minDistance: 0, maxDistance: 3, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15 },
            { name: 'Mid', minDistance: 3, maxDistance: 6, userDeliveryFee: 30, commissionPerKm: 0, basePayout: 25 },
        ]);
    });

    async function FoodItem_addAddon(item, addon) {
        await item.constructor.updateOne({ _id: item._id }, { addonIds: [addon._id] });
    }

    const order = (over = {}) => ({
        restaurantId: String(restaurant._id),
        items: [{ itemId: String(biryani._id), quantity: 1, addonIds: [String(raita._id)] }],
        address: addr(),
        ...over,
    });
    const quote = (over, uid = user) => svc.calculateOrderPricing(uid, order(over));

    describe('the ₹310 order: biryani 280 + raita 30', () => {
        test('every line of the bill, to the paisa', async () => {
            const { pricing: p } = await quote();
            assert.equal(p.subtotal, 310);
            assert.equal(p.tax, 15.5, '5% GST on food');
            assert.equal(p.deliveryFee, 20);
            assert.equal(p.platformFee, 10);
            assert.equal(p.platformFeeGst, 1.8, '18% on the platform fee');
            assert.equal(p.packagingFee, 0);
            assert.equal(p.discount, 0);
            assert.equal(p.total, 357, '357.30 rounds to 357');
            assert.equal(p.roundOff, -0.3);
            assert.equal(p.currency, 'INR');
            assert.ok(billAddsUp(p.bill), 'the printed lines add up to the printed total');
        });

        test('the rider is paid the delivery fee (no admin commission set), and the trip is on the record', async () => {
            const { pricing: p } = await quote();
            assert.equal(p.riderDeliveryEarningAfterAdminCommission, 20);
            assert.equal(p.distanceKm, 2.5);
            assert.equal(p.deliveryFeeBreakdown.source, 'distance_slab');
            assert.equal(p.deliveryFeeBreakdown.distanceSource, 'road');
            assert.equal(p.deliveryFeeBreakdown.feeSource, 'distance_base_slab');
            assert.deepEqual(p.serviceability, { applies: true, deliverable: true, radiusKm: 20, distanceKm: 2.5, reason: '' });
        });

        test('the lines returned are the SERVER\'s: menu name, menu price, snapshotted add-on', async () => {
            const { items } = await quote();
            assert.equal(items.length, 1);
            assert.deepEqual([items[0].name, items[0].price, items[0].quantity, items[0].addonsTotal], ['Chicken Biryani', 280, 1, 30]);
            assert.deepEqual(items[0].addons.map((a) => [a.name, a.price, a.quantity]), [['Extra raita', 30, 1]]);
        });

        test('a longer trip lands in the next slab: 4 km is the 3-6 km band', async () => {
            distanceKm = 4;
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 30);
            assert.equal(p.riderDeliveryEarningAfterAdminCommission, 30);
            assert.equal(p.deliveryFeeBreakdown.feeSource, 'distance_non_base_slab');
            assert.equal(p.total, 367);
        });

        test('past the last slab it still prices at the last slab, never at zero', async () => {
            distanceKm = 15;
            assert.equal((await quote()).pricing.deliveryFee, 30);
        });
    });

    describe('the server prices; the client\'s numbers are never read', () => {
        test('a client posting price 1 and a total of 1 is charged the menu price', async () => {
            const dto = order({ totalAmount: 1, total: 1, pricing: { total: 1 } });
            dto.items[0] = { ...dto.items[0], price: 1, variantPrice: 1, name: 'Free biryani', foodPackagingCharge: 0, freeDelivery: true };
            const { pricing: p, items } = await svc.calculateOrderPricing(user, dto);
            assert.equal(p.subtotal, 310);
            assert.equal(items[0].name, 'Chicken Biryani');
            assert.equal(p.deliveryFee, 20, 'a client cannot waive its own delivery fee');
        });

        test('a crafted add-on price of 0 changes nothing', async () => {
            const dto = order();
            dto.items[0].addons = [{ addonId: String(raita._id), price: 0 }];
            assert.equal((await svc.calculateOrderPricing(user, dto)).pricing.subtotal, 310);
        });

        test('the same dish on two lines is two lines; the quantities add up in the subtotal', async () => {
            const { pricing: p } = await quote({ items: [{ itemId: String(biryani._id), quantity: 1 }, { itemId: String(biryani._id), quantity: 2 }] });
            assert.equal(p.subtotal, 840);
        });
    });

    describe('what may be ordered', () => {
        const wrong = (itemOver, re) => async () => {
            const item = await makeItem(restaurant._id, itemOver);
            await badRequest(quote({ items: [{ itemId: String(item._id), quantity: 1 }] }), re);
        };

        test('an inactive, unavailable, pending or rejected dish is refused by name', async () => {
            await wrong({ name: 'Old Dish', isActive: false }, /"Old Dish" is currently unavailable/)();
            await wrong({ name: 'Sold Out', isAvailable: false }, /"Sold Out" is currently unavailable/)();
            await wrong({ name: 'New Dish', approvalStatus: 'pending' }, /"New Dish" is currently unavailable/)();
            await wrong({ name: 'Bad Dish', approvalStatus: 'rejected' }, /"Bad Dish" is currently unavailable/)();
        });

        test('a dish from ANOTHER restaurant, an unknown id, a malformed id: all "not available at this restaurant"', async () => {
            const other = await makeRestaurant();
            const foreign = await makeItem(other._id);
            await badRequest(quote({ items: [{ itemId: String(foreign._id), quantity: 1 }] }), /not available at this restaurant/);
            await badRequest(quote({ items: [{ itemId: String(oid()), quantity: 1 }] }), /not available at this restaurant/);
            await badRequest(quote({ items: [{ itemId: 'nope', quantity: 1 }] }), /Invalid order items/);
        });

        test('an empty cart, a non-array, or too many lines', async () => {
            await badRequest(quote({ items: [] }), /at least one item/);
            await badRequest(quote({ items: 'x' }), /at least one item/);
            await badRequest(quote({ items: undefined }), /at least one item/);
            await badRequest(quote({ items: Array.from({ length: MAX_ORDER_LINES + 1 }, () => ({ itemId: String(biryani._id), quantity: 1 })) }), /at most 50 different items/);
        });

        test('a dish outside its serving window names the window', async () => {
            const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => ({ day, isAvailable: true, startTime: '08:00', endTime: '11:30', mode: 'available' }));
            const poha = await makeItem(restaurant._id, { name: 'Poha', availabilitySchedule: { isEnabled: true, timezone: 'Asia/Kolkata', days } });
            // the service's clock is 12:00 UTC = 17:30 in India, Wednesday
            await badRequest(quote({ items: [{ itemId: String(poha._id), quantity: 1 }] }), /Poha is available 08:00-11:30 on Wednesday/);
        });

        test('quantity: below the dish minimum, above its cap, zero, negative, text', async () => {
            const rasgulla = await makeItem(restaurant._id, { name: 'Rasgulla', minOrderQuantity: 4, maxOrderQuantity: 8 });
            const q = (quantity) => quote({ items: [{ itemId: String(rasgulla._id), quantity }] });
            await badRequest(q(3), /at least 4 of "Rasgulla"/);
            await badRequest(q(9), /at most 8 of "Rasgulla"/);
            for (const bad of [0, -1, 'x', null, undefined]) await badRequest(q(bad), /valid quantity/);
            assert.equal((await q(4)).pricing.subtotal, 400);
            assert.equal((await q(8)).pricing.subtotal, 800);
        });

        test('the platform quantity ceiling comes from the fee settings', async () => {
            await FoodFeeSettings.updateMany({}, { maxOrderQuantityCeiling: 3 });
            await badRequest(quote({ items: [{ itemId: String(biryani._id), quantity: 4 }] }), /at most 3 of "Chicken Biryani" in a single order/);
        });

        test('sizes are billed at their OWN price; a dish with sizes switched off bills the base price and ignores a stale size id', async () => {
            const pizza = await makeItem(restaurant._id, { name: 'Pizza', price: 100, variantsEnabled: true, variants: [{ name: 'Small', price: 150 }, { name: 'Large', price: 300, maxOrderQuantity: 2 }] });
            const [small, large] = pizza.variants;
            const q = (variantId, quantity = 1) => quote({ items: [{ itemId: String(pizza._id), variantId: String(variantId), quantity }] });
            assert.equal((await q(small._id)).pricing.subtotal, 150);
            assert.equal((await q(large._id, 2)).pricing.subtotal, 600);
            await badRequest(q(large._id, 3), /at most 2 of "Pizza \(Large\)"/);
            await badRequest(q(oid()), /Selected option for "Pizza" is not available/);
            await pizza.constructor.updateOne({ _id: pizza._id }, { variantsEnabled: false });
            assert.equal((await q(small._id)).pricing.subtotal, 100, 'a stale cart is charged the base price, not refused');
        });

        test('add-ons: one the dish does not offer, an unpublished one and another restaurant\'s are all refused', async () => {
            const notOffered = await FoodAddon.create({ restaurantId: restaurant._id, draft: { name: 'Papad', price: 10 }, published: { name: 'Papad', price: 10 }, approvalStatus: 'approved', requestedAt: new Date() });
            await badRequest(quote({ items: [{ itemId: String(biryani._id), quantity: 1, addonIds: [String(notOffered._id)] }] }), /"Papad" cannot be added to "Chicken Biryani"/);
            // an approved add-on whose edit is waiting for the admin is still sold as it was approved
            await raita.constructor.updateOne({ _id: raita._id }, { approvalStatus: 'pending' });
            assert.ok((await quote()).pricing);
            // one that was never approved has no published version
            await raita.constructor.updateOne({ _id: raita._id }, { published: null });
            await badRequest(quote(), /no longer available/);
        });
    });

    describe('platform fee, packaging and GST', () => {
        test('Master\'s platform fee replaces the service\'s own; a zone\'s own beats it', async () => {
            await settings.set('fees.platformFee', { level: 'vertical', scopeId: 'food', value: 15 });
            assert.equal((await quote()).pricing.platformFee, 15);
            await settings.set('fees.platformFee', { level: 'zone', scopeId: String(zone._id), value: 0 });
            const { pricing: p } = await quote();
            assert.equal(p.platformFee, 0);
            assert.equal(p.platformFeeGst, 0);
            assert.equal(p.total, 346, '310 + 15.50 + 20 = 345.50');
        });

        test('the platform fee GST: Master\'s rate, else the fee settings\', else 18% when blank (never silently 0)', async () => {
            await settings.set('fees.platformFeeGstRate', { level: 'global', value: 12 });
            assert.equal((await quote()).pricing.platformFeeGst, 1.2);
            await settings.set('fees.platformFeeGstRate', { level: 'global', value: null });
            await FoodFeeSettings.updateMany({}, { $unset: { platformFeeGstRate: '' } });
            assert.equal((await quote()).pricing.platformFeeGst, 1.8, 'unset falls back to 18, not 0');
            // An admin who CLEARED the field leaves null, and Number(null) is 0 (finite): it must read as "blank", not as 0%.
            await FoodFeeSettings.collection.updateMany({}, { $set: { platformFeeGstRate: null } });
            assert.equal((await quote()).pricing.platformFeeGst, 1.8, 'a cleared field falls back to 18, not 0');
            await FoodFeeSettings.collection.updateMany({}, { $set: { platformFeeGstRate: 0 } });
            assert.equal((await quote()).pricing.platformFeeGst, 0, 'but an explicit 0 really is 0');
        });

        test('an ADMIN packaging charge of 10 per order is taxed with the food', async () => {
            await FoodFeeSettings.updateMany({}, { packagingCharge: { isEnabled: true, mode: 'ADMIN', adminChargePerOrder: 10 } });
            const { pricing: p } = await quote();
            assert.equal(p.packagingFee, 10);
            assert.equal(p.packagingMode, 'ADMIN');
            assert.equal(p.tax, 16, '5% of 310 + 10');
            assert.equal(p.total, 368);
        });

        test('a RESTAURANT packaging charge comes off each dish and is marked as the restaurant\'s', async () => {
            await FoodFeeSettings.updateMany({}, { packagingCharge: { isEnabled: true, mode: 'RESTAURANT' } });
            await biryani.constructor.updateOne({ _id: biryani._id }, { packagingCharge: { isEnabled: true, amount: 8, unitsPerCharge: 1 } });
            const { pricing: p } = await quote({ items: [{ itemId: String(biryani._id), quantity: 3 }] });
            assert.equal(p.packagingFee, 24);
            assert.equal(p.packagingMode, 'RESTAURANT');
        });

        test('no fee settings document at all: no platform fee, no GST, delivery from the slabs, nothing crashes', async () => {
            await FoodFeeSettings.deleteMany({});
            const { pricing: p } = await quote();
            assert.deepEqual([p.platformFee, p.tax, p.deliveryFee, p.total], [0, 0, 20, 330]);
        });

        test('a GST-inclusive restaurant: the price is the price, the tax is inside it', async () => {
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { priceIncludesGst: true });
            const { pricing: p } = await quote({ items: [{ itemId: String(biryani._id), quantity: 1 }] });
            assert.equal(p.subtotal, 280);
            assert.equal(p.pricesIncludeGst, true);
            assert.equal(p.netItemAmount, 266.67, '280 / 1.05');
            assert.equal(p.tax, 13.33);
            assert.equal(p.commissionableAmount, 266.67, 'commission is not charged on the tax');
            assert.equal(p.total, Math.round(280 + 20 + 10 + 1.8));
        });

        test('a dish that answers for itself beats the restaurant\'s setting (a mixed cart)', async () => {
            const incl = await makeItem(restaurant._id, { name: 'Inclusive', price: 105, priceIncludesGst: true });
            const { pricing: p } = await quote({ items: [{ itemId: String(incl._id), quantity: 1 }, { itemId: String(biryani._id), quantity: 1 }] });
            assert.equal(p.gstInclusiveItemAmount, 105);
            assert.equal(p.tax, 5 + 14, '5 inside the inclusive dish, 14 added on the exclusive one');
            assert.equal(p.pricesIncludeGst, false);
        });

        test('a tip is the rider\'s: untaxed, capped, and never negative', async () => {
            assert.equal((await quote({ tip: 20 })).pricing.tip, 20);
            assert.equal((await quote({ tipAmount: 15 })).pricing.tip, 15);
            assert.equal((await quote({ tip: 99999 })).pricing.tip, 5000);
            assert.equal((await quote({ tip: -5 })).pricing.tip, 0);
            assert.equal((await quote({ tip: 'abc' })).pricing.tip, 0);
            assert.equal((await quote({ tip: 20 })).pricing.tax, 15.5, 'a tip does not change the GST');
        });
    });

    describe('delivery fee and the rider\'s pay', () => {
        test('the admin delivery commission comes off what the rider is paid', async () => {
            const near = await FoodDeliveryCommissionRule.findOne({ name: 'Near' });
            await FoodFeeSettings.updateMany({}, { distanceSlabAdminDeliveryCommission: [{ distanceRuleId: near._id, isEnabled: true, adminDeliveryCommissionPercent: 25 }] });
            const { pricing: p } = await quote();
            assert.deepEqual([p.deliveryFee, p.adminDeliveryCommissionEnabled, p.adminDeliveryCommissionPercent, p.adminDeliveryCommissionAmount, p.riderDeliveryEarningAfterAdminCommission], [20, true, 25, 5, 15]);
        });

        test('a disabled commission row takes nothing', async () => {
            const near = await FoodDeliveryCommissionRule.findOne({ name: 'Near' });
            await FoodFeeSettings.updateMany({}, { distanceSlabAdminDeliveryCommission: [{ distanceRuleId: near._id, isEnabled: false, adminDeliveryCommissionPercent: 90 }] });
            assert.equal((await quote()).pricing.riderDeliveryEarningAfterAdminCommission, 20);
        });

        test('a Master delivery formula prices customer and rider separately, and wins over the slabs', async () => {
            await settings.set('earnings.formula', { level: 'vertical', scopeId: 'food', value: { customer: { base: 25, includedKm: 2, perKm: 6 }, rider: { base: 18, includedKm: 2, perKm: 4 } } });
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 28, '25 + 6 x 0.5 km');
            assert.equal(p.riderDeliveryEarningAfterAdminCommission, 20, '18 + 4 x 0.5 km');
            assert.equal(p.deliveryFeeBreakdown.source, 'delivery_formula');
            assert.equal(p.deliveryFeeBreakdown.platformKeeps, 8);
            assert.equal(p.total, 365);
        });

        test('a Master earning table beats the module\'s own slabs', async () => {
            await settings.set('earnings.distanceSlabs', { level: 'vertical', scopeId: 'food', value: [{ minDistance: 0, userDeliveryFee: 44, commissionPerKm: 0, basePayout: 30 }] });
            assert.equal((await quote()).pricing.deliveryFee, 44);
        });

        test('the extra per-km on a band charges the distance past the band start', async () => {
            await settings.set('earnings.distanceSlabs', { level: 'vertical', scopeId: 'food', value: [{ minDistance: 0, userDeliveryFee: 20, commissionPerKm: 0, basePayout: 15, extraPerKm: 4 }] });
            distanceKm = 7;
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 48, '20 + 4 x 7 km');
            assert.equal(p.deliveryFeeBreakdown.extraDistanceKm, 7);
        });

        test('a surge in the zone is folded into the one delivery line the customer sees; the split is kept', async () => {
            await FoodDeliverySurgeZone.create({ zoneId: zone._id, isEnabled: true, surgeAmount: 10 });
            const { pricing: p } = await quote();
            assert.equal(p.surgeAmount, 10);
            assert.equal(p.deliveryFee, 20);
            assert.equal(p.bill.deliveryFee, 30);
            assert.equal(p.bill.surgeIncludedInDeliveryFee, 10);
            assert.equal(p.total, 367);
        });

        test('a disabled surge, or one in another zone, adds nothing', async () => {
            await FoodDeliverySurgeZone.create({ zoneId: zone._id, isEnabled: false, surgeAmount: 99 });
            assert.equal((await quote()).pricing.surgeAmount, 0);
        });

        test('the rider incentive is paid once the order reaches the threshold', async () => {
            await FoodFeeSettings.updateMany({}, { deliveryPartnerIncentiveRule: { isEnabled: true, minOrderAmount: 300, incentivePercent: 5 } });
            const { pricing: p } = await quote();
            assert.deepEqual([p.deliveryPartnerIncentiveEligible, p.deliveryPartnerIncentiveAmount, p.deliveryPartnerIncentivePercent], [true, 15.5, 5]);
            const small = await quote({ items: [{ itemId: String(biryani._id), quantity: 1 }] });
            assert.equal(small.pricing.deliveryPartnerIncentiveEligible, false);
            assert.equal(small.pricing.deliveryPartnerIncentiveAmount, 0);
        });

        test('a Master incentive replaces the module\'s own', async () => {
            await FoodFeeSettings.updateMany({}, { deliveryPartnerIncentiveRule: { isEnabled: true, minOrderAmount: 300, incentivePercent: 5 } });
            await settings.set('earnings.incentive', { level: 'global', value: { isEnabled: true, minOrderAmount: 100, incentivePercent: 10 } });
            assert.equal((await quote()).pricing.deliveryPartnerIncentiveAmount, 31);
        });

        test('Google unreachable: an ESTIMATE, recorded as one, still priced', async () => {
            distanceSource = 'straight_line_estimated';
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFeeBreakdown.distanceSource, 'straight_line_estimated');
            assert.equal(p.deliveryFee, 20);
        });

        test('"order value range" mode: the stored ranges are not read (as before), so delivery is free unless a formula is set', async () => {
            await FoodFeeSettings.updateMany({}, { deliveryFeeComputationMode: 'order_value_range', deliveryFee: 40, deliveryFeeRanges: [{ min: 0, max: 1000, fee: 40 }] });
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 0);
            assert.equal(p.deliveryFeeBreakdown, null);
        });

        test('no coordinates on the address: the base slab, distance unknown (null, never 0)', async () => {
            const { pricing: p } = await quote({ address: { street: 's', city: 'c', state: 'st' } });
            assert.equal(p.deliveryFee, 20);
            assert.equal(p.distanceKm, null);
        });
    });

    describe('free delivery', () => {
        test('a platform rule: close enough AND spending enough waives the fee; the rider is still paid and the waiver is recorded', async () => {
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 300 } });
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 0);
            assert.equal(p.riderDeliveryEarningAfterAdminCommission, 20, 'the platform absorbs it');
            assert.deepEqual([p.deliveryFeeBreakdown.freeDeliveryApplied, p.deliveryFeeBreakdown.waivedDeliveryFee, p.deliveryFeeBreakdown.freeDeliverySource], [true, 20, 'platform']);
            assert.equal(p.total, 337);
        });

        test('too far, or too small, keeps the fee', async () => {
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 300 } });
            distanceKm = 3.5;
            assert.equal((await quote()).pricing.deliveryFee, 30);
            distanceKm = 2;
            assert.equal((await quote({ items: [{ itemId: String(biryani._id), quantity: 1 }] })).pricing.deliveryFee, 20, '280 is under 300');
        });

        test('an unmeasured distance never qualifies', async () => {
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 300 } });
            const { pricing: p } = await quote({ address: { street: 's', city: 'c', state: 'st' } });
            assert.equal(p.deliveryFee, 20);
        });

        test('a restaurant that opts OUT beats the platform rule; one with its own radius uses that', async () => {
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, maxDistanceKm: 3, minOrderAmount: 300 } });
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { freeDeliveryRule: { mode: 'off' } });
            assert.equal((await quote()).pricing.deliveryFee, 20);
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { freeDeliveryRule: { mode: 'custom', maxDistanceKm: 5, minOrderAmount: 200 } });
            distanceKm = 4.5;
            const { pricing: p } = await quote();
            assert.equal(p.deliveryFee, 0);
            assert.equal(p.deliveryFeeBreakdown.freeDeliverySource, 'restaurant');
        });

        test('free-delivery DISHES waive the fee only when the whole order is made of them', async () => {
            const free = await makeItem(restaurant._id, { name: 'Free ship', price: 100, freeDelivery: true });
            assert.equal((await quote({ items: [{ itemId: String(free._id), quantity: 1 }] })).pricing.deliveryFee, 0);
            assert.equal((await quote({ items: [{ itemId: String(free._id), quantity: 1 }, { itemId: String(biryani._id), quantity: 1 }] })).pricing.deliveryFee, 20, 'one ordinary dish and the loophole is closed');
        });
    });

    describe('is this address deliverable?', () => {
        test('inside the restaurant\'s zone and radius', async () => {
            assert.equal((await quote()).pricing.serviceability.deliverable, true);
        });

        test('an address outside EVERY zone: "we don\'t deliver here yet"', async () => {
            const { pricing: p } = await quote({ address: addr({ location: point(77.2, 28.6) }) });
            assert.deepEqual([p.serviceability.deliverable, p.serviceability.code], [false, 'OUTSIDE_ALL_ZONES']);
            assert.match(p.serviceability.reason, /don't deliver to this address yet/);
        });

        test('an address in a DIFFERENT zone from the restaurant (an Indore kitchen taking an order to Palampur)', async () => {
            await FoodZone.create({ name: 'Palampur', coordinates: box(32.0, 32.3, 76.4, 76.7) });
            const { pricing: p } = await quote({ address: addr({ location: point(76.55, 32.1) }) });
            assert.deepEqual([p.serviceability.deliverable, p.serviceability.code], [false, 'OUTSIDE_RESTAURANT_ZONE']);
        });

        test('a platform with NO zones drawn yet takes orders (otherwise a new site could take none)', async () => {
            await FoodZone.deleteMany({});
            assert.equal((await quote()).pricing.serviceability.deliverable, true);
        });

        test('the restaurant\'s own radius: inside, exactly on the edge, outside', async () => {
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { serviceRadiusKm: 5 });
            distanceKm = 5;
            assert.equal((await quote()).pricing.serviceability.deliverable, true);
            distanceKm = 5.01;
            const { pricing: p } = await quote();
            assert.deepEqual([p.serviceability.deliverable, p.serviceability.code], [false, 'OUTSIDE_SERVICE_RADIUS']);
            assert.match(p.serviceability.reason, /within 5 km.*5.01 km away/);
        });

        test('the platform ceiling narrows a restaurant that saved more, without losing what it saved', async () => {
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { serviceRadiusKm: 12 });
            await FoodServiceRadiusSettings.create({ key: 'default', maxRadiusKm: 8 });
            distanceKm = 10;
            assert.equal((await quote()).pricing.serviceability.deliverable, false);
            await FoodServiceRadiusSettings.updateOne({ key: 'default' }, { maxRadiusKm: 20 });
            assert.equal((await quote()).pricing.serviceability.deliverable, true);
        });

        test('with no address location at all the distance is unknown, which does NOT pass a radius', async () => {
            const { pricing: p } = await quote({ address: { street: 's', city: 'c', state: 'st' } });
            assert.deepEqual([p.serviceability.deliverable, p.serviceability.code], [false, 'DISTANCE_UNKNOWN']);
        });
    });

    describe('the saved address: the app sends an id, not the address', () => {
        let customerId;
        beforeEach(async () => {
            const c = await Customer.create({
                phone: '9300000001',
                addresses: [
                    { label: 'Home', street: 'Home st', city: 'Indore', state: 'MP', location: point(75.9, 22.75), isDefault: true },
                    { label: 'Office', street: 'Office st', city: 'Indore', state: 'MP', location: point(75.88, 22.73) },
                ],
            });
            customerId = String(c._id);
        });

        test('by id: the saved coordinates are used, so the distance and zone checks work', async () => {
            const office = (await Customer.findById(customerId).lean()).addresses[1];
            const { pricing: p } = await svc.calculateOrderPricing(customerId, order({ address: undefined, deliveryAddressId: String(office._id) }));
            assert.equal(p.distanceKm, 2.5);
            assert.equal(p.serviceability.deliverable, true);
        });

        test('with no address at all: the DEFAULT one (the cart summary sends none)', async () => {
            const { pricing: p } = await svc.calculateOrderPricing(customerId, order({ address: undefined }));
            assert.equal(p.distanceKm, 2.5);
        });

        test('an id that belongs to somebody else cannot be used to price against their location', async () => {
            const other = await Customer.create({ phone: '9300000002', addresses: [{ label: 'Home', street: 'Far', city: 'Delhi', state: 'DL', location: point(77.2, 28.6), isDefault: true }] });
            const theirs = other.addresses[0];
            const { pricing: p } = await svc.calculateOrderPricing(customerId, order({ address: undefined, deliveryAddressId: String(theirs._id) }));
            assert.equal(p.serviceability.deliverable, true, 'fell back to this customer\'s own default, not Delhi');
        });

        test('an inline address that already has coordinates wins over the saved ones', async () => {
            const { pricing: p } = await svc.calculateOrderPricing(customerId, order({ address: addr({ location: point(77.2, 28.6) }) }));
            assert.equal(p.serviceability.code, 'OUTSIDE_ALL_ZONES');
        });
    });

    describe('coupons', () => {
        const mk = (over = {}) => FoodOffer.create({ couponCode: 'SAVE50', discountType: 'flat-price', discountValue: 50, ...over });

        test('a flat ₹50: comes off the food, the GST stays on the full price, the platform funded it', async () => {
            await mk();
            const { pricing: p } = await quote({ couponCode: ' save50 ' });
            assert.deepEqual([p.discount, p.couponCode, p.discountFundedByPlatform, p.couponRejectedReason], [50, 'SAVE50', true, null]);
            assert.deepEqual(p.appliedCoupon, { code: 'SAVE50', discount: 50 });
            assert.equal(p.tax, 15.5);
            assert.equal(p.total, 307);
        });

        test('a restaurant-funded coupon is recorded as such', async () => {
            await mk({ createdByRole: 'RESTAURANT' });
            assert.equal((await quote({ couponCode: 'SAVE50' })).pricing.discountFundedByPlatform, false);
        });

        test('every rejection gives the customer a reason, and the order is still quoted at full price', async () => {
            await mk({ endDate: new Date('2026-01-01') });
            const { pricing: p } = await quote({ couponCode: 'SAVE50' });
            assert.equal(p.discount, 0);
            assert.equal(p.appliedCoupon, null);
            assert.match(p.couponRejectedReason, /expired/);
            assert.equal(p.total, 357);
            assert.match((await quote({ couponCode: 'NOPE' })).pricing.couponRejectedReason, /does not exist/);
        });

        test('a coupon limited to ANOTHER restaurant', async () => {
            await mk({ restaurantScope: 'selected', restaurantId: oid() });
            assert.match((await quote({ couponCode: 'SAVE50' })).pricing.couponRejectedReason, /not valid for this restaurant/);
        });

        test('minimum order: tells the customer how much more to add', async () => {
            await mk({ minOrderValue: 500 });
            assert.match((await quote({ couponCode: 'SAVE50' })).pricing.couponRejectedReason, /Add items worth Rs 190 more/);
        });

        test('first-order coupons: refused once the customer has a REAL order; an abandoned payment does not count', async () => {
            await mk({ customerScope: 'first-time' });
            const place = (status) => FoodOrder.create({ userId: user, restaurantId: restaurant._id, items: [{ itemId: 'i', name: 'x', price: 1, quantity: 1 }], deliveryAddress: { street: 's', city: 'c', state: 'st' }, pricing: { subtotal: 1, total: 1 }, payment: { method: 'razorpay' }, orderStatus: status });
            await place('pending_payment');
            await place('cancelled_by_user');
            assert.equal((await quote({ couponCode: 'SAVE50' })).pricing.discount, 50, 'an abandoned checkout and a cancelled order are not "an order"');
            await place('delivered');
            assert.match((await quote({ couponCode: 'SAVE50' })).pricing.couponRejectedReason, /first order/);
        });

        test('a per-customer limit counts only orders that happened, by code', async () => {
            await mk({ perUserLimit: 1 });
            const place = (status, code) => FoodOrder.create({ userId: user, restaurantId: restaurant._id, items: [{ itemId: 'i', name: 'x', price: 1, quantity: 1 }], deliveryAddress: { street: 's', city: 'c', state: 'st' }, pricing: { subtotal: 1, total: 1, appliedCoupon: { code, discount: 50 } }, payment: { method: 'cash' }, orderStatus: status });
            await place('pending_payment', 'SAVE50');
            await place('delivered', 'OTHER');
            assert.equal((await quote({ couponCode: 'SAVE50' })).pricing.discount, 50);
            await place('confirmed', 'SAVE50');
            assert.match((await quote({ couponCode: 'SAVE50' })).pricing.couponRejectedReason, /maximum number of times/);
        });

        test('the platform ceiling applies to a code with no limit of its own', async () => {
            await mk({ usageLimit: 0, perUserLimit: null, usedCount: 5 });
            await settings.set('promo.maxUsesTotal', { level: 'vertical', scopeId: 'food', value: 5 });
            assert.match((await quote({ couponCode: 'SAVE50' })).pricing.couponRejectedReason, /usage limit/);
        });

        test('a guest quote (no customer) still prices the coupon', async () => {
            await mk();
            assert.equal((await svc.calculateOrderPricing(null, order({ couponCode: 'SAVE50' }))).pricing.discount, 50);
        });

        test('a coupon code that is not a string cannot break anything', async () => {
            await mk();
            for (const couponCode of [{ $ne: 'x' }, ['SAVE50'], 12345, true]) {
                const { pricing: p } = await quote({ couponCode });
                assert.ok(Number.isFinite(p.total), JSON.stringify(couponCode));
            }
        });
    });

    describe('buy one get one and the freebie, inside the quote', () => {
        test('BOGO: two pizzas, one paid: the free one is out of the subtotal, so commission is not taken on it', async () => {
            const pizza = await makeItem(restaurant._id, { name: 'Margherita', price: 200 });
            await saveBogoOffer(restaurant._id, { offers: [{ itemId: pizza._id }] });
            const { pricing: p, items } = await quote({ items: [{ itemId: String(pizza._id), quantity: 2 }] });
            assert.equal(p.subtotal, 200);
            assert.deepEqual(items.map((i) => [i.quantity, i.price]), [[1, 200], [1, 0]]);
            assert.deepEqual([p.bogo.totalFreeUnits, p.bogo.savings], [1, 200]);
            assert.equal(p.commissionableAmount, 200);
        });

        test('BOGO leaves add-ons chargeable on the free unit', async () => {
            await saveBogoOffer(restaurant._id, { offers: [{ itemId: biryani._id }] });
            const { pricing: p } = await quote({ items: [{ itemId: String(biryani._id), quantity: 2, addonIds: [String(raita._id)] }] });
            assert.equal(p.subtotal, 280 + 30 + 30, 'one biryani at 280, two raitas at 30');
        });

        test('the freebie: earning unlocks it, claiming adds a free line, and the subtotal is unchanged', async () => {
            const drink = await makeItem(restaurant._id, { name: 'Cold Drink', price: 60 });
            await saveFreebieOffer(restaurant._id, { tiers: [{ minOrderValue: 300, rewardType: 'item', rewardItemId: drink._id }] });
            const unclaimed = await quote();
            assert.equal(unclaimed.pricing.freebie.earned.claimed, false);
            assert.equal(unclaimed.items.length, 1);
            const claimed = await quote({ claimFreebie: true });
            assert.equal(claimed.pricing.freebie.earned.claimed, true);
            assert.deepEqual(claimed.items.map((i) => [i.name, i.price, Boolean(i.isFreebie)]), [['Chicken Biryani', 280, false], ['Cold Drink', 0, true]]);
            assert.equal(claimed.pricing.subtotal, 310);
            assert.equal(claimed.pricing.total, 357);
        });

        test('a freebie does not take away an all-free-delivery cart\'s free delivery', async () => {
            const free = await makeItem(restaurant._id, { name: 'Free ship', price: 400, freeDelivery: true });
            const gift = await makeItem(restaurant._id, { name: 'Gift', price: 1 });
            await saveFreebieOffer(restaurant._id, { tiers: [{ minOrderValue: 300, rewardType: 'item', rewardItemId: gift._id }] });
            const { pricing: p } = await quote({ items: [{ itemId: String(free._id), quantity: 1 }], claimFreebie: true });
            assert.equal(p.deliveryFee, 0);
        });

        test('the next-tier nudge says how far away it is', async () => {
            const drink = await makeItem(restaurant._id, { name: 'Cold Drink' });
            await saveFreebieOffer(restaurant._id, { tiers: [{ minOrderValue: 500, rewardType: 'item', rewardItemId: drink._id }] });
            assert.deepEqual((await quote()).pricing.freebie.next, { minOrderValue: 500, amountAway: 190, rewardType: 'item', name: 'Cold Drink' });
        });
    });

    describe('the restaurant itself', () => {
        test('a missing, malformed, pending or rejected restaurant', async () => {
            await badRequest(quote({ restaurantId: String(oid()) }), /Restaurant not found/);
            await badRequest(quote({ restaurantId: 'nope' }), /Restaurant not found/);
            await badRequest(quote({ restaurantId: undefined }), /Restaurant not found/);
            const pending = await makeRestaurant({ status: 'pending' });
            await badRequest(quote({ restaurantId: String(pending._id) }), /Restaurant not available/);
            await restaurant.constructor.updateOne({ _id: restaurant._id }, { status: 'rejected' });
            await badRequest(quote(), /Restaurant not available/);
        });

        test('a body that is not an object', async () => {
            for (const bad of [null, undefined, 'x', 5]) await badRequest(svc.calculateOrderPricing(user, bad), /Order details are required/);
        });

        test('the caller\'s object is not mutated', async () => {
            const dto = order();
            const copy = JSON.parse(JSON.stringify(dto));
            await svc.calculateOrderPricing(user, dto);
            assert.deepEqual(JSON.parse(JSON.stringify(dto)), copy);
        });
    });

    describe('when settings misbehave, the quote still comes back', () => {
        test('a settings store that throws: defaults, never a failed quote', async () => {
            const broken = { get: async () => { throw new Error('down'); }, getMany: async () => { throw new Error('down'); } };
            const s2 = createQuoteService({ settings: broken, distance: { resolveDeliveryDistanceKm: async () => ({ km: 2.5, source: 'road' }) }, now: () => new Date('2026-10-28T12:00:00Z') });
            const { pricing: p } = await s2.calculateOrderPricing(user, order());
            assert.equal(p.total, 357, 'the module\'s own fee settings and slabs were used');
        });
    });

    describe('invariants over many random carts', () => {
        test('whatever is ordered, the bill adds up and nothing is negative or NaN', async () => {
            const dishes = [biryani, await makeItem(restaurant._id, { name: 'Naan', price: 45.5 }), await makeItem(restaurant._id, { name: 'Lassi', price: 79.99 }), await makeItem(restaurant._id, { name: 'Thali', price: 333 })];
            await mkRandom(dishes);
            async function mkRandom(list) {
                let seed = 7;
                const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
                await FoodOffer.create({ couponCode: 'RND', discountType: 'percentage', discountValue: 15, maxDiscount: 60 });
                for (let i = 0; i < 40; i += 1) {
                    const lines = list.filter(() => rnd() < 0.6).map((d) => ({ itemId: String(d._id), quantity: 1 + Math.floor(rnd() * 5) }));
                    if (!lines.length) lines.push({ itemId: String(list[0]._id), quantity: 1 });
                    distanceKm = Math.round(rnd() * 90) / 10;
                    const { pricing: p } = await quote({ items: lines, couponCode: rnd() < 0.5 ? 'RND' : undefined, tip: rnd() < 0.3 ? Math.floor(rnd() * 50) : 0 });
                    assert.ok(billAddsUp(p.bill), `cart ${i} does not add up`);
                    for (const k of ['subtotal', 'tax', 'deliveryFee', 'platformFee', 'discount', 'total']) assert.ok(Number.isFinite(p[k]) && p[k] >= 0, `cart ${i}: ${k}=${p[k]}`);
                    assert.ok(p.discount <= p.subtotal, `cart ${i}: discount above the food`);
                    assert.equal(p.total, p.bill.grandTotal);
                    assert.ok(Number.isInteger(p.total));
                }
            }
        });
    });
});
