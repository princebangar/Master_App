import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../../../../../../tests/helpers/testDb.js';
import { makeRestaurant, makeItem, oid } from '../../../../../../tests/helpers/foodFactories.js';
import { FoodOffer, FoodOfferUsage, FoodBogoOffer, FoodFreebieOffer } from '../offers.models.js';
import { FoodAddon } from '../../menu/addon.model.js';
import { FoodOrder } from '../../../../../engines/commerce/orders/order.model.js';
import { createResolver } from '../../../../../core/settings/resolver.js';
import { PlatformSetting } from '../../../../../core/settings/setting.model.js';
import { applyBogoToItems, getLiveBogoOffersByItem, describeBogoBadge, saveBogoOffer } from '../bogo.service.js';
import { resolveFreebieForOrder, saveFreebieOffer } from '../freebie.service.js';
import { takeCouponUse, giveBackCouponUse, countCouponUseOnPayment, releaseCouponUse, COUPON_USAGE } from '../couponUsage.service.js';
import { loadSellableAddons } from '../../menu/addons.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

describe('offers against a real MongoDB', () => {
    let db;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodOffer.init(), FoodOfferUsage.init(), FoodBogoOffer.init(), FoodFreebieOffer.init(), PlatformSetting.init(), FoodOrder.init()]);
    }, { timeout: 180000 });
    after(async () => { await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    describe('buy one get one', () => {
        const line = (itemId, over = {}) => ({ itemId, name: 'Pizza', price: 200, quantity: 2, addonsTotal: 0, ...over });

        test('a qualifying line is split into paid and free; the saving is reported', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id, buyQty: 1, getQty: 1 }] });
            const out = await applyBogoToItems(r._id, [line(String(pizza._id))]);
            assert.deepEqual(out.items.map((i) => [i.quantity, i.price, Boolean(i.isBogoFree)]), [[1, 200, false], [1, 0, true]]);
            assert.deepEqual([out.bogo.totalFreeUnits, out.bogo.savings], [1, 200]);
            assert.equal(out.bogo.lines[0].name, 'Pizza');
        });

        test('no document, an inactive one, or another restaurant\'s offer changes nothing (same array back)', async () => {
            const r = await makeRestaurant();
            const other = await makeRestaurant();
            const pizza = await makeItem(r._id);
            const items = [line(String(pizza._id))];
            assert.equal((await applyBogoToItems(r._id, items)).items, items);
            await saveBogoOffer(other._id, { offers: [{ itemId: pizza._id }] });
            assert.equal((await applyBogoToItems(r._id, items)).items, items);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id }], isActive: false });
            assert.equal((await applyBogoToItems(r._id, items)).items, items);
            assert.deepEqual((await applyBogoToItems(null, items)).bogo.lines, []);
            assert.deepEqual((await applyBogoToItems(r._id, [])).items, []);
        });

        test('only inside its run window; the end is exclusive', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            const now = new Date('2026-10-28T12:00:00Z');
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id, startDate: new Date('2026-10-28T12:00:00Z'), endDate: new Date('2026-10-29T00:00:00Z') }] });
            assert.equal((await applyBogoToItems(r._id, [line(String(pizza._id))], now)).bogo.totalFreeUnits, 1);
            assert.equal((await applyBogoToItems(r._id, [line(String(pizza._id))], new Date('2026-10-28T11:59:59Z'))).bogo.totalFreeUnits, 0);
            assert.equal((await applyBogoToItems(r._id, [line(String(pizza._id))], new Date('2026-10-29T00:00:00Z'))).bogo.totalFreeUnits, 0);
        });

        test('a per-order cap is SHARED across a dish\'s sizes: two lines must not each get the full allowance', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id, maxFreeUnitsPerOrder: 1 }] });
            const out = await applyBogoToItems(r._id, [line(String(pizza._id), { variantId: 'small', quantity: 2 }), line(String(pizza._id), { variantId: 'large', quantity: 2 })]);
            assert.equal(out.bogo.totalFreeUnits, 1, 'one free unit in total, not one per size');
            assert.equal(out.items.filter((i) => i.isBogoFree).length, 1);
        });

        test('a cart with one small and one large earns nothing (matching is per size)', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id }] });
            const out = await applyBogoToItems(r._id, [line(String(pizza._id), { variantId: 'small', quantity: 1 }), line(String(pizza._id), { variantId: 'large', quantity: 1 })]);
            assert.equal(out.bogo.totalFreeUnits, 0);
            assert.equal(out.items.length, 2);
        });

        test('the "add 1 more" nudge is worked out AFTER every line took its share of the cap', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id, maxFreeUnitsPerOrder: 1 }] });
            // first line takes the whole allowance; the second (qty 1) must NOT advertise a free unit that no longer exists
            const out = await applyBogoToItems(r._id, [line(String(pizza._id), { variantId: 'a', quantity: 2 }), line(String(pizza._id), { variantId: 'b', quantity: 1 })]);
            assert.deepEqual(out.bogo.next, []);
            const none = await applyBogoToItems(r._id, [line(String(pizza._id), { quantity: 1 })]);
            assert.deepEqual(none.bogo.next.map((n) => [n.unitsAway, n.freeQuantity]), [[1, 1]]);
        });

        test('a line already free (a freebie, or a split half) is never split again', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id }] });
            const items = [line(String(pizza._id), { price: 0, quantity: 2, isFreebie: true }), line(String(pizza._id), { price: 0, quantity: 4, isBogoFree: true })];
            const out = await applyBogoToItems(r._id, items);
            assert.equal(out.items.length, 2);
            assert.equal(out.bogo.totalFreeUnits, 0);
        });

        test('a dish that is not on offer is untouched alongside one that is', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            const pasta = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id }] });
            const out = await applyBogoToItems(r._id, [line(String(pasta._id), { name: 'Pasta', quantity: 4 }), line(String(pizza._id))]);
            assert.equal(out.items.find((i) => i.name === 'Pasta').quantity, 4);
            assert.equal(out.bogo.totalFreeUnits, 1);
        });

        test('saving twice updates ONE document per restaurant; a partial save leaves the rows alone', async () => {
            const r = await makeRestaurant();
            const pizza = await makeItem(r._id);
            await saveBogoOffer(r._id, { offers: [{ itemId: pizza._id }], updatedByRole: 'ADMIN' });
            await Promise.all([saveBogoOffer(r._id, { isActive: false }), saveBogoOffer(r._id, { isActive: false })]);
            assert.equal(await FoodBogoOffer.countDocuments({ restaurantId: r._id }), 1);
            const doc = await FoodBogoOffer.findOne({ restaurantId: r._id }).lean();
            assert.equal(doc.offers.length, 1, 'flipping isActive kept the configured rows');
            assert.equal(doc.isActive, false);
            assert.equal(doc.updatedByRole, 'RESTAURANT');
        });

        test('the live offers for many restaurants come from ONE query, only live rows of active documents', async () => {
            const [r1, r2, r3] = [await makeRestaurant(), await makeRestaurant(), await makeRestaurant()];
            const [i1, i2, i3] = [await makeItem(r1._id), await makeItem(r2._id), await makeItem(r3._id)];
            await saveBogoOffer(r1._id, { offers: [{ itemId: i1._id }] });
            await saveBogoOffer(r2._id, { offers: [{ itemId: i2._id, endDate: new Date('2020-01-01') }] });
            await saveBogoOffer(r3._id, { offers: [{ itemId: i3._id }], isActive: false });
            const map = await getLiveBogoOffersByItem([r1._id, r2._id, r3._id, r1._id, '', null]);
            assert.deepEqual([...map.keys()], [String(i1._id)]);
            assert.equal(describeBogoBadge(map, i1._id).label, 'Buy 1 Get 1 Free');
            assert.equal(describeBogoBadge(map, i2._id), null);
            assert.equal(describeBogoBadge(null, i1._id), null);
            assert.equal((await getLiveBogoOffersByItem([])).size, 0);
        });
    });

    describe('spend-threshold freebie', () => {
        const seedAddon = async (restaurantId, over = {}) => FoodAddon.create({ restaurantId, draft: { name: 'Draft name', price: 10 }, published: { name: 'Free raita', price: 30 }, approvalStatus: 'approved', requestedAt: new Date(), ...over });

        test('nothing configured, or switched off, earns nothing', async () => {
            const r = await makeRestaurant();
            assert.deepEqual(await resolveFreebieForOrder(r._id, 999), { line: null, tier: null, nextTier: null });
            const drink = await makeItem(r._id, { name: 'Cold Drink' });
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 200, rewardType: 'item', rewardItemId: drink._id }], isActive: false });
            assert.equal((await resolveFreebieForOrder(r._id, 999)).tier, null);
            assert.deepEqual(await resolveFreebieForOrder(null, 999), { line: null, tier: null, nextTier: null });
        });

        test('earning only UNLOCKS it: no line is added until the customer claims it', async () => {
            const r = await makeRestaurant();
            const drink = await makeItem(r._id, { name: 'Cold Drink' });
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 200, rewardType: 'item', rewardItemId: drink._id }] });
            const unclaimed = await resolveFreebieForOrder(r._id, 250, false);
            assert.equal(unclaimed.line, null);
            assert.equal(unclaimed.tier.rewardName, 'Cold Drink', 'the app can show "Cold Drink unlocked!"');
            const claimed = await resolveFreebieForOrder(r._id, 250, true);
            assert.deepEqual([claimed.line.name, claimed.line.price, claimed.line.isFreebie, String(claimed.line.itemId)], ['Cold Drink', 0, true, String(drink._id)]);
        });

        test('a customer cannot claim a tier they have not reached', async () => {
            const r = await makeRestaurant();
            const drink = await makeItem(r._id, { name: 'Cold Drink' });
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 200, rewardType: 'item', rewardItemId: drink._id }] });
            const r2 = await resolveFreebieForOrder(r._id, 199, true);
            assert.deepEqual([r2.line, r2.tier], [null, null]);
            assert.equal(r2.nextTier.amountAway, 1);
            assert.equal(r2.nextTier.rewardName, 'Cold Drink', 'the nudge names what is coming');
        });

        test('the highest tier wins, and the next is named', async () => {
            const r = await makeRestaurant();
            const [a, b] = [await makeItem(r._id, { name: 'Gulab Jamun' }), await makeItem(r._id, { name: 'Brownie' })];
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 200, rewardItemId: a._id }, { minOrderValue: 500, rewardItemId: b._id }] });
            const mid = await resolveFreebieForOrder(r._id, 300, true);
            assert.equal(mid.line.name, 'Gulab Jamun');
            assert.deepEqual([mid.nextTier.rewardName, mid.nextTier.amountAway], ['Brownie', 200]);
            assert.equal((await resolveFreebieForOrder(r._id, 800, true)).line.name, 'Brownie');
            assert.equal((await resolveFreebieForOrder(r._id, 800, true)).nextTier, null);
        });

        test('an add-on reward reads the PUBLISHED name, never the draft', async () => {
            const r = await makeRestaurant();
            const addon = await seedAddon(r._id);
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 100, rewardType: 'addon', rewardAddonId: addon._id }] });
            assert.equal((await resolveFreebieForOrder(r._id, 150, true)).line.name, 'Free raita');
        });

        test('a manual reward is whatever was typed', async () => {
            const r = await makeRestaurant();
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 100, rewardType: 'manual', rewardName: 'Free sticker' }] });
            const out = await resolveFreebieForOrder(r._id, 150, true);
            assert.equal(out.line.name, 'Free sticker');
            assert.equal(out.line.itemId, null);
        });

        test('a withdrawn reward quietly stops being offered; it never fails the order', async () => {
            const r = await makeRestaurant();
            const other = await makeRestaurant();
            const [off, foreign, deletedAddon] = [await makeItem(r._id, { isAvailable: false }), await makeItem(other._id), await seedAddon(r._id, { isDeleted: true })];
            for (const tier of [
                { minOrderValue: 100, rewardType: 'item', rewardItemId: off._id },
                { minOrderValue: 100, rewardType: 'item', rewardItemId: foreign._id },
                { minOrderValue: 100, rewardType: 'item', rewardItemId: oid() },
                { minOrderValue: 100, rewardType: 'addon', rewardAddonId: deletedAddon._id },
                { minOrderValue: 100, rewardType: 'addon', rewardAddonId: null },
            ]) {
                await saveFreebieOffer(r._id, { tiers: [tier] });
                const out = await resolveFreebieForOrder(r._id, 150, true);
                assert.equal(out.line, null, JSON.stringify(tier).slice(0, 80));
            }
        });

        test('saving twice leaves ONE document; a partial save keeps the ladder', async () => {
            const r = await makeRestaurant();
            const drink = await makeItem(r._id);
            await saveFreebieOffer(r._id, { tiers: [{ minOrderValue: 200, rewardItemId: drink._id }] });
            await Promise.all([saveFreebieOffer(r._id, { isActive: false }), saveFreebieOffer(r._id, { isActive: false })]);
            assert.equal(await FoodFreebieOffer.countDocuments({ restaurantId: r._id }), 1);
            assert.equal((await FoodFreebieOffer.findOne({ restaurantId: r._id }).lean()).tiers.length, 1);
        });
    });

    describe('sellable add-ons', () => {
        test('available, undeleted, published add-ons of THIS restaurant (an edit waiting for approval does not stop the approved one)', async () => {
            const r = await makeRestaurant();
            const other = await makeRestaurant();
            const mk = (over) => FoodAddon.create({ restaurantId: r._id, draft: { name: 'd', price: 1 }, published: { name: 'ok', price: 10 }, approvalStatus: 'approved', requestedAt: new Date(), ...over });
            const good = await mk({});
            const waiting = await mk({ approvalStatus: 'pending' }); // an approved add-on whose edit waits: still sold as approved
            const bads = [await mk({ isAvailable: false }), await mk({ isDeleted: true }), await mk({ published: null }), await mk({ restaurantId: other._id })];
            const map = await loadSellableAddons(FoodAddon, r._id, [good._id, waiting._id, ...bads.map((b) => b._id)]);
            assert.deepEqual([...map.keys()].sort(), [String(good._id), String(waiting._id)].sort());
            assert.deepEqual(map.get(String(good._id)), { _id: good._id, name: 'ok', price: 10 });
            assert.equal((await loadSellableAddons(FoodAddon, r._id, [])).size, 0);
        });
    });

    describe('coupon usage (the cap is enforced atomically)', () => {
        const mkOffer = (over = {}) => FoodOffer.create({ couponCode: `C${Math.random().toString(36).slice(2, 8)}`, discountValue: 50, ...over });
        const mkOrder = async (userId, code, couponUsage) => FoodOrder.create({
            userId, restaurantId: oid(), items: [{ itemId: 'i', name: 'x', price: 100, quantity: 1 }],
            deliveryAddress: { street: 's', city: 'c', state: 'st' }, pricing: { subtotal: 100, total: 100, appliedCoupon: { code, discount: 50 } },
            payment: { method: 'razorpay', status: 'created' }, orderStatus: 'pending_payment', couponUsage,
        });

        test('a total cap of 3 and 12 customers at once: exactly 3 get it', async () => {
            const offer = await mkOffer({ usageLimit: 3 });
            const results = await Promise.all(Array.from({ length: 12 }, () => takeCouponUse(offer.couponCode, oid())));
            assert.equal(results.filter((r) => r.taken).length, 3);
            assert.equal(results.filter((r) => r.exhausted).length, 9);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 3);
        });

        test('one use per customer and the same customer placing 8 orders at once: exactly 1 succeeds', async () => {
            const offer = await mkOffer({ perUserLimit: 1 });
            const user = oid();
            const results = await Promise.all(Array.from({ length: 8 }, () => takeCouponUse(offer.couponCode, user)));
            assert.equal(results.filter((r) => r.taken).length, 1);
            assert.ok(results.filter((r) => !r.taken).every((r) => r.exhausted && r.perUser));
            assert.equal((await FoodOfferUsage.findOne({ offerId: offer._id, userId: user }).lean()).count, 1);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 1, 'the refused attempts left no global count behind');
        });

        test('a customer refused on the TOTAL cap is not charged a personal use either', async () => {
            const offer = await mkOffer({ usageLimit: 1, perUserLimit: 2 });
            await takeCouponUse(offer.couponCode, oid());
            const user = oid();
            const refused = await takeCouponUse(offer.couponCode, user);
            assert.equal(refused.taken, false);
            assert.equal((await FoodOfferUsage.findOne({ offerId: offer._id, userId: user }).lean())?.count ?? 0, 0);
        });

        test('unlimited (0 or null) really is unlimited', async () => {
            const offer = await mkOffer({ usageLimit: 0, perUserLimit: null });
            const user = oid();
            const rs = await Promise.all(Array.from({ length: 20 }, () => takeCouponUse(offer.couponCode, user)));
            assert.ok(rs.every((r) => r.taken));
        });

        test('a code in any case, an unknown code, and a missing user', async () => {
            const offer = await mkOffer({ couponCode: 'SAVE20' });
            assert.equal((await takeCouponUse('  save20 ', oid())).taken, true);
            assert.deepEqual(await takeCouponUse('NOPE', oid()), { taken: false, exhausted: false, overLimit: false });
            assert.equal((await takeCouponUse('SAVE20', null)).taken, true);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 2);
        });

        test('the platform ceiling tightens a code that allows more, and never loosens one that allows less', async () => {
            const s = createResolver({ log: quiet });
            await s.set('promo.maxUsesPerUser', { level: 'vertical', scopeId: 'food', value: 2 });
            const loose = await mkOffer({ perUserLimit: 10 });
            const strict = await mkOffer({ perUserLimit: 1 });
            const unlimited = await mkOffer({ perUserLimit: null });
            const user = oid();
            const count = async (offer) => (await Promise.all(Array.from({ length: 6 }, () => takeCouponUse(offer.couponCode, user, { settings: s })))).filter((r) => r.taken).length;
            assert.equal(await count(loose), 2);
            assert.equal(await count(strict), 1);
            assert.equal(await count(unlimited), 2, 'an unlimited code is given the ceiling');
        });

        test('giving back a use never takes a counter below zero', async () => {
            const offer = await mkOffer();
            const user = oid();
            await takeCouponUse(offer.couponCode, user);
            await giveBackCouponUse(offer.couponCode, user);
            await giveBackCouponUse(offer.couponCode, user);
            await giveBackCouponUse('NOPE', user);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 0);
            assert.equal((await FoodOfferUsage.findOne({ offerId: offer._id, userId: user }).lean()).count, 0);
        });

        test('an online order counts its coupon when PAID, once, even if /verify and the webhook race', async () => {
            const offer = await mkOffer({ perUserLimit: 1 });
            const user = oid();
            const order = await mkOrder(user, offer.couponCode, COUPON_USAGE.PENDING);
            await Promise.all([countCouponUseOnPayment(FoodOrder, order), countCouponUseOnPayment(FoodOrder, order), countCouponUseOnPayment(FoodOrder, order)]);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 1);
            assert.equal((await FoodOrder.findById(order._id).lean()).couponUsage, 'counted');
        });

        test('a paid order is NOT refused when the cap was used up in the meantime: it is counted and the overrun logged', async () => {
            const offer = await mkOffer({ usageLimit: 1 });
            await takeCouponUse(offer.couponCode, oid());
            const order = await mkOrder(oid(), offer.couponCode, COUPON_USAGE.PENDING);
            await countCouponUseOnPayment(FoodOrder, order);
            assert.equal((await FoodOrder.findById(order._id).lean()).couponUsage, 'counted');
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 2);
        });

        test('cancelling gives the use back once, however many times it is called', async () => {
            const offer = await mkOffer();
            const user = oid();
            const order = await mkOrder(user, offer.couponCode, COUPON_USAGE.PENDING);
            await countCouponUseOnPayment(FoodOrder, order);
            await Promise.all([releaseCouponUse(FoodOrder, order), releaseCouponUse(FoodOrder, order), releaseCouponUse(FoodOrder, order)]);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 0);
            assert.equal((await FoodOrder.findById(order._id).lean()).couponUsage, 'released');
        });

        test('an online order cancelled BEFORE it was paid gives nothing back, and a late payment cannot count it', async () => {
            const offer = await mkOffer();
            const order = await mkOrder(oid(), offer.couponCode, COUPON_USAGE.PENDING);
            await releaseCouponUse(FoodOrder, order);
            assert.equal((await FoodOrder.findById(order._id).lean()).couponUsage, 'released');
            await countCouponUseOnPayment(FoodOrder, order);
            assert.equal((await FoodOffer.findById(offer._id).lean()).usedCount, 0);
        });

        test('an order with no coupon, or no id, is a harmless no-op', async () => {
            await assert.doesNotReject(countCouponUseOnPayment(FoodOrder, { _id: oid(), pricing: {} }));
            await assert.doesNotReject(releaseCouponUse(FoodOrder, { pricing: { appliedCoupon: { code: 'X' } } }));
            await assert.doesNotReject(releaseCouponUse(FoodOrder, null));
        });
    });
});
