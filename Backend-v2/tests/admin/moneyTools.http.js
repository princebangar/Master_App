import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeRestaurant, makeCategory, makeItem } from '../helpers/foodFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { LedgerEntry } from '../../src/core/ledger/ledger.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';
import { FoodItem } from '../../src/verticals/food/domains/menu/food.model.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodCommissionSchedule } from '../../src/verticals/food/domains/admin/commissionSchedule.model.js';
import { FoodPriceAdjustment, FoodPriceAdjustmentSnapshot } from '../../src/verticals/food/domains/admin/priceAdjustment.models.js';
import { FoodOffer } from '../../src/verticals/food/domains/offers/offers.models.js';
import { createSettlementService } from '../../src/verticals/food/domains/orders/settlement.service.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const DAY = 86_400_000;
const days = (n) => new Date(Date.now() + n * DAY);
const iso = (n) => days(n).toISOString();
let keyN = 0;
const key = () => `test-key-${Date.now()}-${(keyN += 1)}`;

describe('admin money tools: commission schedules, global price adjustment, coupon alias (real app, real replica set)', () => {
    let app; let sa; let zoneA; let zoneB; let seq = 0;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([FoodOrder.init(), LedgerEntry.init(), FoodCommissionSchedule.init(), FoodPriceAdjustment.init(), FoodPriceAdjustmentSnapshot.init(), FoodOffer.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
    });
    const as = (a) => (method, path, body, headers) => app.call(method, `/food/admin${path}`, { token: a.token, body, headers });
    const S = (method, path, body, headers) => as(sa)(method, path, body, headers);
    const audits = (action) => AuditLog.countDocuments({ action });

    // ==================================================================================================== commission schedules
    describe('commission schedules', () => {
        const body = (over = {}) => ({ label: 'Diwali', commission: { type: 'percentage', value: 20 }, startsAt: iso(-1), endsAt: iso(5), status: true, ...over });

        test('who may call: no token 401; no permission 403; read-only may list but not change', async () => {
            assert.equal((await app.call('GET', '/food/admin/commission-schedules')).status, 401);
            const none = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await as(none)('GET', '/commission-schedules')).status, 403);
            const ro = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await as(ro)('GET', '/commission-schedules')).status, 200);
            assert.equal((await as(ro)('POST', '/commission-schedules', body())).status, 403);
            const rest = await makeRestaurant();
            const s = await FoodCommissionSchedule.create({ ...body(), startsAt: days(-1), endsAt: days(5), restaurantId: rest._id });
            assert.equal((await as(ro)('PATCH', `/commission-schedules/${s._id}`, { label: 'x' })).status, 403);
            assert.equal((await as(ro)('DELETE', `/commission-schedules/${s._id}`)).status, 403);
        });

        test('validation: percentage over 100, negative, end before start, bad dates, unknown restaurant, junk ids', async () => {
            assert.equal((await S('POST', '/commission-schedules', body({ commission: { type: 'percentage', value: 101 } }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ commission: { type: 'percentage', value: -1 } }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ commission: { type: 'weird', value: 5 } }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ startsAt: iso(5), endsAt: iso(1) }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ startsAt: iso(2), endsAt: iso(2) }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ startsAt: 'not a date' }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ restaurantId: 'nope' }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', body({ restaurantId: String(new mongoose.Types.ObjectId()) }))).status, 400);
            assert.equal((await S('POST', '/commission-schedules', { label: 'no commission' })).status, 400);
            assert.equal((await S('PATCH', '/commission-schedules/nope', { label: 'x' })).status, 400);
            assert.equal((await S('PATCH', `/commission-schedules/${new mongoose.Types.ObjectId()}`, { label: 'x' })).status, 404);
            assert.equal((await S('DELETE', `/commission-schedules/${new mongoose.Types.ObjectId()}`)).status, 404);
            // a flat amount may exceed 100; a percentage may not
            assert.equal((await S('POST', '/commission-schedules', body({ commission: { type: 'amount', value: 150 } }))).status, 201);
            assert.equal(await FoodCommissionSchedule.countDocuments(), 1);
        });

        test('create, list with state and filters, partial edit validated against the stored dates, delete, all audited', async () => {
            const rest = await makeRestaurant();
            const other = await makeRestaurant();
            const platform = await S('POST', '/commission-schedules', body({ label: 'Platform festive' }));
            assert.equal(platform.status, 201);
            assert.equal(platform.body.data.schedule.restaurantName, 'All restaurants');
            assert.equal(platform.body.data.schedule.state, 'active');
            const mine = await S('POST', '/commission-schedules', body({ label: 'Mine', restaurantId: String(rest._id), commission: { type: 'percentage', value: 5 } }));
            assert.equal(mine.body.data.schedule.restaurantName, rest.restaurantName);
            await FoodCommissionSchedule.create({ ...body({ label: 'Upcoming' }), startsAt: days(3), endsAt: days(9), restaurantId: other._id });
            await FoodCommissionSchedule.create({ ...body({ label: 'Old' }), startsAt: days(-9), endsAt: days(-3), restaurantId: other._id });
            await FoodCommissionSchedule.create({ ...body({ label: 'Paused' }), status: false, restaurantId: other._id });

            const all = (await S('GET', '/commission-schedules')).body.data.schedules;
            assert.equal(all.length, 5);
            const state = (label) => all.find((x) => x.label === label).state;
            assert.deepEqual(['Platform festive', 'Upcoming', 'Old', 'Paused'].map(state), ['active', 'upcoming', 'expired', 'paused']);
            assert.deepEqual((await S('GET', '/commission-schedules?activeOnly=true')).body.data.schedules.map((x) => x.label).sort(), ['Mine', 'Platform festive']);
            assert.deepEqual((await S('GET', '/commission-schedules?state=upcoming')).body.data.schedules.map((x) => x.label), ['Upcoming']);
            assert.deepEqual((await S('GET', `/commission-schedules?restaurantId=${other._id}`)).body.data.schedules.length, 3);

            const id = mine.body.data.schedule.id;
            // moving only the end date is checked against the stored start
            assert.equal((await S('PATCH', `/commission-schedules/${id}`, { endsAt: iso(-3) })).status, 400);
            const edit = await S('PATCH', `/commission-schedules/${id}`, { endsAt: iso(30), commission: { type: 'percentage', value: 7 } });
            assert.equal(edit.status, 200);
            assert.equal(edit.body.data.schedule.commission.value, 7);
            assert.equal(edit.body.data.schedule.label, 'Mine');
            assert.equal((await S('PATCH', `/commission-schedules/${id}`, { status: false })).body.data.schedule.state, 'paused');
            assert.equal((await S('DELETE', `/commission-schedules/${id}`)).status, 200);
            assert.equal(await FoodCommissionSchedule.countDocuments({ _id: id }), 0);
            assert.deepEqual([await audits('commission_schedule.create'), await audits('commission_schedule.update'), await audits('commission_schedule.delete')], [2, 2, 1]);
        });

        test('a zone-limited sub-admin sees their zone and platform-wide rows, changes only their own restaurants', async () => {
            const inA = await makeRestaurant({ zoneId: zoneA._id });
            const inB = await makeRestaurant({ zoneId: zoneB._id });
            const sub = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneA._id] });
            await FoodCommissionSchedule.create({ ...body({ label: 'plat' }), startsAt: days(-1), endsAt: days(5) });
            const a = await FoodCommissionSchedule.create({ ...body({ label: 'A' }), startsAt: days(-1), endsAt: days(5), restaurantId: inA._id });
            const b = await FoodCommissionSchedule.create({ ...body({ label: 'B' }), startsAt: days(-1), endsAt: days(5), restaurantId: inB._id });
            assert.deepEqual((await as(sub)('GET', '/commission-schedules')).body.data.schedules.map((x) => x.label).sort(), ['A', 'plat']);
            assert.equal((await as(sub)('GET', `/commission-schedules?restaurantId=${inB._id}`)).body.data.schedules.length, 0);
            assert.equal((await as(sub)('POST', '/commission-schedules', body())).status, 403); // platform-wide
            assert.equal((await as(sub)('POST', '/commission-schedules', body({ restaurantId: String(inB._id) }))).status, 404);
            assert.equal((await as(sub)('POST', '/commission-schedules', body({ restaurantId: String(inA._id), label: 'ok' }))).status, 201);
            assert.equal((await as(sub)('PATCH', `/commission-schedules/${b._id}`, { label: 'x' })).status, 404);
            assert.equal((await as(sub)('DELETE', `/commission-schedules/${b._id}`)).status, 404);
            assert.equal((await as(sub)('PATCH', `/commission-schedules/${a._id}`, { restaurantId: String(inB._id) })).status, 404); // cannot move it out of the zone
            assert.equal((await as(sub)('PATCH', `/commission-schedules/${a._id}`, { restaurantId: null })).status, 403); // nor make it platform-wide
            assert.equal((await as(sub)('DELETE', `/commission-schedules/${a._id}`)).status, 200);
        });

        test('resolve explains the rate: restaurant schedule over platform schedule over the standing rate; paused is ignored', async () => {
            const rest = await makeRestaurant({ commissionPercent: 10 });
            const q = (at) => S('GET', `/commission-schedules/resolve?restaurantId=${rest._id}${at ? `&at=${encodeURIComponent(at)}` : ''}`);
            assert.equal((await q()).body.data.rate.source, 'restaurant_default');
            await FoodCommissionSchedule.create({ ...body(), startsAt: days(-1), endsAt: days(5), restaurantId: null, label: 'plat' });
            let r = (await q()).body.data.rate;
            assert.deepEqual([r.source, r.value, r.label], ['schedule_platform', 20, 'plat']);
            const mine = await FoodCommissionSchedule.create({ ...body(), startsAt: days(-1), endsAt: days(5), restaurantId: rest._id, commission: { type: 'percentage', value: 4 }, label: 'mine' });
            r = (await q()).body.data.rate;
            assert.deepEqual([r.source, r.value, r.scheduleId], ['schedule_restaurant', 4, String(mine._id)]);
            await FoodCommissionSchedule.updateOne({ _id: mine._id }, { $set: { status: false } });
            assert.equal((await q()).body.data.rate.source, 'schedule_platform');
            assert.equal((await q(iso(30))).body.data.rate.source, 'restaurant_default'); // after both windows
            assert.equal((await S('GET', '/commission-schedules/resolve')).status, 400);
            assert.equal((await S('GET', `/commission-schedules/resolve?restaurantId=${rest._id}&at=garbage`)).status, 400);
            assert.equal((await S('GET', `/commission-schedules/resolve?restaurantId=${new mongoose.Types.ObjectId()}`)).status, 404);
        });

        describe('settlement honours the schedule in force when the order was PLACED', () => {
            const settle = createSettlementService();
            const delivered = async (rest, { placedAt = new Date(), subtotal = 400, total = 450 } = {}) => {
                seq += 1;
                const o = await FoodOrder.create({
                    order_id: `FOD-9100${seq}`, orderId: `FOD-9100${seq}`, userId: new mongoose.Types.ObjectId(), restaurantId: rest._id,
                    items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: subtotal }],
                    deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } },
                    pricing: { subtotal, total, commissionableAmount: subtotal }, payment: { method: 'razorpay', status: 'paid' },
                    orderStatus: 'delivered', deliveryState: { deliveredAt: new Date() }, createdAt: placedAt,
                });
                const r = await settle.settleOrder(o._id);
                assert.equal(r.settled, true, JSON.stringify(r));
                return FoodOrder.findById(o._id).lean();
            };
            const sched = (over) => FoodCommissionSchedule.create({ label: 'S', commission: { type: 'percentage', value: 20 }, startsAt: days(-2), endsAt: days(2), status: true, restaurantId: null, ...over });

            test('standing rate with no schedule; platform schedule; restaurant schedule wins; each stamped on the order', async () => {
                const rest = await makeRestaurant({ commissionPercent: 10 });
                let o = await delivered(rest);
                assert.deepEqual([o.pricing.restaurantCommission, o.pricing.commissionSource, o.pricing.commissionScheduleId], [40, 'restaurant_default', null]);
                const plat = await sched({ label: 'Festive' });
                o = await delivered(rest);
                assert.deepEqual([o.pricing.restaurantCommission, o.pricing.commissionSource, o.pricing.commissionLabel, String(o.pricing.commissionScheduleId)], [80, 'schedule_platform', 'Festive', String(plat._id)]);
                const mine = await sched({ label: 'Mine', restaurantId: rest._id, commission: { type: 'percentage', value: 5 } });
                o = await delivered(rest);
                assert.deepEqual([o.pricing.restaurantCommission, o.pricing.commissionSource, String(o.pricing.commissionScheduleId)], [20, 'schedule_restaurant', String(mine._id)]);
                // the restaurant's credit is the food minus exactly that commission, and the ledger still balances
                const rows = await LedgerEntry.find({ postingKey: `settle:${o._id}` }).lean();
                const sum = (d) => rows.filter((x) => x.direction === d).reduce((a, x) => a + x.amountPaise, 0);
                assert.equal(sum('debit'), sum('credit'));
                assert.equal(rows.find((x) => x.account === 'restaurant').amountPaise, (400 - 20) * 100);
                // another restaurant is not touched by a restaurant-specific schedule
                const other = await makeRestaurant({ commissionPercent: 10 });
                assert.equal((await delivered(other)).pricing.restaurantCommission, 80); // platform schedule only
            });

            test('placement time decides: a schedule that ended before delivery still applies; one that started after placing does not; the end is exclusive', async () => {
                const rest = await makeRestaurant({ commissionPercent: 10 });
                await sched({ startsAt: days(-10), endsAt: days(-5), commission: { type: 'percentage', value: 30 } });
                assert.equal((await delivered(rest, { placedAt: days(-7) })).pricing.restaurantCommission, 120); // placed inside, delivered long after it ended
                assert.equal((await delivered(rest, { placedAt: days(-12) })).pricing.restaurantCommission, 40); // placed before it started
                assert.equal((await delivered(rest, { placedAt: days(-5) })).pricing.restaurantCommission, 40); // placed exactly when it ended: not covered
                await sched({ startsAt: days(-5), endsAt: days(-1), commission: { type: 'percentage', value: 15 } });
                assert.equal((await delivered(rest, { placedAt: days(-5) })).pricing.restaurantCommission, 60); // the next schedule starts exactly there
            });

            test('a flat amount is charged as is but never above the food bill; a paused schedule and 0% are honoured; settled orders never change', async () => {
                const rest = await makeRestaurant({ commissionPercent: 10 });
                const flat = await sched({ commission: { type: 'amount', value: 55 } });
                const o1 = await delivered(rest);
                assert.deepEqual([o1.pricing.restaurantCommission, o1.pricing.commissionSource], [55, 'schedule_platform']);
                assert.equal((await delivered(rest, { subtotal: 30, total: 35 })).pricing.restaurantCommission, 30); // clamped to the bill
                await FoodCommissionSchedule.updateOne({ _id: flat._id }, { $set: { status: false } });
                assert.equal((await delivered(rest)).pricing.restaurantCommission, 40);
                await FoodCommissionSchedule.updateOne({ _id: flat._id }, { $set: { status: true, commission: { type: 'percentage', value: 0 } } });
                assert.equal((await delivered(rest)).pricing.restaurantCommission, 0); // a free-of-commission week
                await FoodCommissionSchedule.deleteMany({});
                assert.equal((await FoodOrder.findById(o1._id).lean()).pricing.restaurantCommission, 55); // deleting the schedule does not rewrite history
                assert.equal((await settle.settleOrder(o1._id)).settled, false); // already settled
            });
        });
    });

    // ==================================================================================================== global price adjustment
    describe('global price adjustment', () => {
        const apply = (percent, over = {}, headers) => S('POST', '/price-adjustments', { percent, idempotencyKey: key(), ...over }, headers);
        const dish = (rest, over = {}) => makeItem(rest._id, { price: 100, basePrice: 100, ...over });
        const price = async (d) => (await FoodItem.findById(d._id).lean());

        test('who may call: no token 401; foods.read may preview and read the history but not apply or revert', async () => {
            assert.equal((await app.call('POST', '/food/admin/price-adjustments', { body: { percent: 5, idempotencyKey: key() } })).status, 401);
            const ro = await app.makeAdmin({ permissions: ['foods.read'] });
            assert.equal((await as(ro)('GET', '/price-adjustments/preview?percent=5')).status, 200);
            assert.equal((await as(ro)('GET', '/price-adjustments')).status, 200);
            assert.equal((await as(ro)('GET', '/price-adjustments/standing')).status, 200);
            assert.equal((await as(ro)('POST', '/price-adjustments', { percent: 5, idempotencyKey: key() })).status, 403);
            assert.equal((await as(ro)('POST', `/price-adjustments/${new mongoose.Types.ObjectId()}/revert`)).status, 403);
            const none = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await as(none)('GET', '/price-adjustments')).status, 403);
        });

        test('validation: percent 0, past the limits, not a number, no or short key, unknown or junk scope', async () => {
            const rest = await makeRestaurant(); await dish(rest);
            for (const p of [0, -50.01, 100.01, 1000, -90, 'abc', null, undefined]) assert.equal((await apply(p)).status, 400, `percent ${p}`);
            assert.equal((await S('POST', '/price-adjustments', { percent: 5 })).status, 400); // no key
            assert.equal((await S('POST', '/price-adjustments', { percent: 5, idempotencyKey: 'short' })).status, 400);
            assert.equal((await apply(5, { restaurantId: 'nope' })).status, 400);
            assert.equal((await apply(5, { restaurantId: String(new mongoose.Types.ObjectId()) })).status, 404);
            assert.equal((await apply(5, { zoneId: String(new mongoose.Types.ObjectId()) })).status, 404);
            assert.equal((await apply(5, { categoryId: String(new mongoose.Types.ObjectId()) })).status, 404);
            assert.equal((await S('GET', '/price-adjustments/preview')).status, 400);
            assert.equal((await S('GET', '/price-adjustments/preview?percent=0')).status, 400);
            assert.equal(await FoodPriceAdjustment.countDocuments(), 0);
            // the boundaries themselves are allowed
            assert.equal((await apply(-50)).status, 201);
            assert.equal((await apply(100)).status, 201);
        });

        test('preview shows real dishes before and after, counts what would be skipped, and writes nothing', async () => {
            const rest = await makeRestaurant();
            const cheap = await dish(rest, { name: 'A cheap one', price: 80, basePrice: 100, discountPercent: 20 });
            await dish(rest, { name: 'Pending', approvalStatus: 'pending' });
            await dish(rest, { name: 'Zero', price: 0, basePrice: null });
            await dish(rest, { name: 'Combo', isCombo: true });
            await dish(rest, { name: 'Shelf', price: 95, basePrice: 95, showIn99Store: true });
            const gone = await makeRestaurant({ deletedAt: new Date() }); await dish(gone);
            const p = (await S('GET', '/price-adjustments/preview?percent=10')).body.data;
            assert.equal(p.itemCount, 2);
            assert.equal(p.store99.leaving, 1); // 95 -> 104.5 passes the Rs 99 ceiling
            const s = p.samples.find((x) => x.name === 'A cheap one');
            assert.deepEqual([s.current, s.next, s.currentBase, s.nextBase], [80, 88, 100, 110]);
            assert.equal((await price(cheap)).price, 80);
            assert.equal(await FoodPriceAdjustment.countDocuments(), 0);
            assert.equal(await FoodPriceAdjustmentSnapshot.countDocuments(), 0);
        });

        test('apply scales charged price, base and every size together, keeps the discount relationship, skips combos, pending, zero-priced and deleted restaurants', async () => {
            const rest = await makeRestaurant();
            const other = await makeRestaurant();
            const gone = await makeRestaurant({ deletedAt: new Date() });
            const plain = await dish(rest, { price: 100, basePrice: 100 });
            const off = await dish(rest, { price: 160, basePrice: 200, discountPercent: 20 });
            const legacy = await dish(rest, { price: 99.99, basePrice: null });
            const sized = await dish(rest, { price: 50, basePrice: 50, variantsEnabled: true, variants: [{ name: 'S', price: 50, basePrice: 50 }, { name: 'L', price: 119.99, basePrice: 149.99 }] });
            const combo = await dish(rest, { isCombo: true, price: 300 });
            const pending = await dish(rest, { approvalStatus: 'pending' });
            const zero = await dish(rest, { price: 0, basePrice: null });
            const inOther = await dish(other); const inGone = await dish(gone);

            const res = await apply(10, { restaurantId: String(rest._id) });
            assert.equal(res.status, 201, JSON.stringify(res.body));
            assert.equal(res.body.data.itemsUpdated, 4);
            assert.equal(res.body.data.adjustment.status, 'applied');
            assert.equal(res.body.data.adjustment.restaurantName, rest.restaurantName);

            assert.deepEqual([(await price(plain)).price, (await price(plain)).basePrice], [110, 110]);
            const o = await price(off);
            assert.deepEqual([o.price, o.basePrice, o.discountPercent], [176, 220, 20]); // still 20% off
            const l = await price(legacy);
            assert.deepEqual([l.price, l.basePrice], [109.99, null]); // a row with no base stays without one
            const z = await price(sized);
            assert.deepEqual([z.price, z.basePrice, z.variants.map((v) => v.price), z.variants.map((v) => v.basePrice)], [55, 55, [55, 131.99], [55, 164.99]]);
            assert.equal(z.variants[1].name, 'L');
            assert.deepEqual([plain.formulationMarkupPercent, (await price(plain)).formulationMarkupPercent, (await price(plain)).formulationDiscountPercent], [0, 10, 0]);
            for (const untouched of [combo, pending, zero, inOther, inGone]) assert.equal((await price(untouched)).price, untouched.price);
            assert.equal(await FoodPriceAdjustmentSnapshot.countDocuments({ adjustmentId: res.body.data.adjustment._id }), 4);
            assert.equal(await audits('food.price_adjustment.apply'), 1);
            const hist = (await S('GET', '/price-adjustments')).body.data.adjustments;
            assert.deepEqual([hist.length, hist[0].percent, hist[0].canRevert, hist[0].strategy], [1, 10, true, 'scale']);
        });

        test('a cut lowers prices, rounds to paise and never reaches zero', async () => {
            const rest = await makeRestaurant();
            const a = await dish(rest, { price: 33.33, basePrice: 33.33 });
            const tiny = await dish(rest, { price: 0.01, basePrice: 0.01 });
            const b = await dish(rest, { price: 0.02, basePrice: 0.02 });
            assert.equal((await apply(-50)).status, 201);
            assert.equal((await price(a)).price, 16.67);
            assert.equal((await price(tiny)).price, 0.01);
            assert.equal((await price(b)).price, 0.01);
            const n = await price(a);
            assert.deepEqual([n.formulationDiscountPercent, n.formulationMarkupPercent], [50, 0]);
        });

        test('the same key is one run: a double click, a retry, and three requests at once change prices once', async () => {
            const rest = await makeRestaurant(); const d = await dish(rest);
            const k = key();
            const first = await S('POST', '/price-adjustments', { percent: 10, idempotencyKey: k });
            assert.equal(first.status, 201);
            const again = await S('POST', '/price-adjustments', { percent: 10, idempotencyKey: k });
            assert.equal(again.status, 200);
            assert.equal(again.body.data.replayed, true);
            assert.equal(again.body.data.adjustment._id, first.body.data.adjustment._id);
            assert.equal((await price(d)).price, 110);
            // the key may also come as the standard header
            const hk = key();
            assert.equal((await S('POST', '/price-adjustments', { percent: 10 }, { 'idempotency-key': hk })).status, 201);
            assert.equal((await S('POST', '/price-adjustments', { percent: 10 }, { 'idempotency-key': hk })).status, 200);
            assert.equal((await price(d)).price, 121);

            // three at once with one fresh key
            const k2 = key();
            const rs = await Promise.all([1, 2, 3].map(() => S('POST', '/price-adjustments', { percent: -10, idempotencyKey: k2 })));
            assert.equal(rs.filter((r) => r.status === 201).length, 1, JSON.stringify(rs.map((r) => r.status)));
            assert.ok(rs.every((r) => [200, 201, 409].includes(r.status)));
            assert.equal((await price(d)).price, 108.9);
            assert.equal(await FoodPriceAdjustment.countDocuments({ idempotencyKey: k2 }), 1);
            assert.equal(await audits('food.price_adjustment.apply'), 3);

            // the same key for a different adjustment is a client bug, not a retry
            const clash = await S('POST', '/price-adjustments', { percent: 20, idempotencyKey: k });
            assert.equal(clash.status, 422);
            assert.equal((await price(d)).price, 108.9);
        });

        test('while another run is being applied a second is refused', async () => {
            const rest = await makeRestaurant(); const d = await dish(rest);
            await FoodPriceAdjustment.create({ percent: 5, factor: 1.05, status: 'applying', strategy: 'scale', target: 'price', idempotencyKey: key() });
            const r = await apply(10);
            assert.equal(r.status, 409);
            assert.equal((await price(d)).price, 100);
            await FoodPriceAdjustment.updateMany({}, { $set: { updatedAt: new Date(Date.now() - 3600_000) } }, { timestamps: false }); // a run that died long ago does not block forever
            assert.equal((await apply(10)).status, 201);
        });

        test('a dish\'s net adjustment is capped: a run that would push it past +300% / -90% skips that dish and says so', async () => {
            const rest = await makeRestaurant(); const d = await dish(rest); const fresh = await dish(rest);
            assert.equal((await apply(100, { restaurantId: String(rest._id) })).status, 201); // +100
            assert.equal((await apply(100, { restaurantId: String(rest._id) })).status, 201); // +300 net
            assert.equal((await price(d)).price, 400);
            await FoodItem.updateOne({ _id: fresh._id }, { $set: { price: 100, basePrice: 100, formulationMarkupPercent: 0 } });
            const third = await apply(100, { restaurantId: String(rest._id) });
            assert.equal(third.status, 201);
            assert.equal(third.body.data.itemsUpdated, 1); // only the dish that is still unadjusted
            assert.equal(third.body.data.itemsSkipped, 1);
            assert.equal((await price(d)).price, 400);
            assert.equal((await price(fresh)).price, 200);
        });

        test('revert restores exactly what was stored, including a missing base, sizes and the adjustment markers', async () => {
            const rest = await makeRestaurant();
            const a = await dish(rest, { price: 33.33, basePrice: 41.67, discountPercent: 20 });
            const legacy = await dish(rest, { price: 77.77, basePrice: null });
            const sized = await dish(rest, { price: 50, basePrice: 50, variantsEnabled: true, variants: [{ name: 'S', price: 50, basePrice: 50 }, { name: 'L', price: 71.43, basePrice: 71.43 }] });
            const before = await Promise.all([a, legacy, sized].map(price));
            const run = (await apply(37)).body.data.adjustment;
            assert.notEqual((await price(a)).price, 33.33);
            const rv = await S('POST', `/price-adjustments/${run._id}/revert`);
            assert.equal(rv.status, 200, JSON.stringify(rv.body));
            assert.deepEqual([rv.body.data.itemsRestored, rv.body.data.itemsSkipped], [3, 0]);
            const after = await Promise.all([a, legacy, sized].map(price));
            for (let i = 0; i < 3; i += 1) {
                assert.deepEqual([after[i].price, after[i].basePrice, after[i].formulationMarkupPercent, after[i].formulationDiscountPercent], [before[i].price, before[i].basePrice, 0, 0]);
            }
            assert.deepEqual(after[2].variants.map((v) => [v.price, v.basePrice]), [[50, 50], [71.43, 71.43]]);
            assert.equal(after[1].basePrice, null);
            assert.equal((await FoodPriceAdjustment.findById(run._id).lean()).isReverted, true);
            const entry = await FoodPriceAdjustment.findOne({ revertsAdjustmentId: run._id }).lean();
            assert.ok(entry);
            assert.equal(await audits('food.price_adjustment.revert'), 1);
            assert.equal((await S('POST', `/price-adjustments/${run._id}/revert`)).status, 409); // not twice
            assert.equal((await S('POST', `/price-adjustments/${entry._id}/revert`)).status, 400); // an undo cannot be undone
            assert.equal((await S('POST', '/price-adjustments/nope/revert')).status, 400);
            assert.equal((await S('POST', `/price-adjustments/${new mongoose.Types.ObjectId()}/revert`)).status, 404);
            const hist = (await S('GET', '/price-adjustments')).body.data.adjustments;
            assert.equal(hist.find((h) => h._id === String(run._id)).canRevert, false);
        });

        test('only the newest run over a menu can be reverted; runs on other restaurants do not block; a legacy run cannot be reverted here', async () => {
            const x = await makeRestaurant(); const y = await makeRestaurant();
            const dx = await dish(x); const dy = await dish(y);
            const a = (await apply(10)).body.data.adjustment; // everything
            const b = (await apply(20, { restaurantId: String(x._id) })).body.data.adjustment;
            const blocked = await S('POST', `/price-adjustments/${a._id}/revert`);
            assert.equal(blocked.status, 409);
            assert.match(blocked.body.message, /newer/i);
            assert.equal((await S('GET', '/price-adjustments')).body.data.adjustments.find((h) => h._id === String(a._id)).canRevert, false);
            assert.equal((await S('POST', `/price-adjustments/${b._id}/revert`)).status, 200);
            assert.equal((await S('POST', `/price-adjustments/${a._id}/revert`)).status, 200);
            assert.deepEqual([(await price(dx)).price, (await price(dy)).price], [100, 100]);

            // two runs on different restaurants are independent
            const c = (await apply(10, { restaurantId: String(x._id) })).body.data.adjustment;
            const d = (await apply(10, { restaurantId: String(y._id) })).body.data.adjustment;
            assert.equal((await S('POST', `/price-adjustments/${c._id}/revert`)).status, 200);
            assert.equal((await S('POST', `/price-adjustments/${d._id}/revert`)).status, 200);

            const legacyRun = await FoodPriceAdjustment.create({ percent: 10, factor: 1.1, strategy: 'formulation', target: 'formulation', restaurantName: 'All restaurants' });
            const lr = await S('POST', `/price-adjustments/${legacyRun._id}/revert`);
            assert.equal(lr.status, 409);
            assert.match(lr.body.message, /previous system/);
            assert.equal((await S('GET', '/price-adjustments')).body.data.adjustments.find((h) => h._id === String(legacyRun._id)).canRevert, false);
        });

        test('a dish edited after the run is left as the restaurant edited it when the run is reverted', async () => {
            const rest = await makeRestaurant();
            const kept = await dish(rest); const edited = await dish(rest); const deleted = await dish(rest);
            const run = (await apply(10)).body.data.adjustment;
            await FoodItem.updateOne({ _id: edited._id }, { $set: { price: 150, basePrice: 150 } }); // the restaurant re-priced it
            await FoodItem.deleteOne({ _id: deleted._id });
            const rv = await S('POST', `/price-adjustments/${run._id}/revert`);
            assert.deepEqual([rv.body.data.itemsRestored, rv.body.data.itemsSkipped], [1, 2]);
            assert.equal((await price(kept)).price, 100);
            assert.equal((await price(edited)).price, 150);
        });

        test('scope by category (with its sub-categories), by zone, and by restaurant', async () => {
            const inA = await makeRestaurant({ zoneId: zoneA._id }); const inB = await makeRestaurant({ zoneId: zoneB._id });
            const parent = await makeCategory(); const child = await makeCategory({ parentId: parent._id }); const elsewhere = await makeCategory();
            const p = await dish(inA, { categoryId: parent._id }); const c = await dish(inA, { categoryId: child._id }); const e = await dish(inA, { categoryId: elsewhere._id }); const b = await dish(inB, { categoryId: parent._id });
            const cat = await apply(10, { categoryId: String(parent._id) });
            assert.equal(cat.body.data.adjustment.categoryName, parent.name);
            assert.deepEqual([(await price(p)).price, (await price(c)).price, (await price(e)).price, (await price(b)).price], [110, 110, 100, 110]);
            const z = await apply(10, { zoneId: String(zoneB._id) });
            assert.equal(z.body.data.adjustment.zoneName, 'Zone B');
            assert.deepEqual([(await price(b)).price, (await price(e)).price], [121, 100]);
            assert.equal((await apply(10, { zoneId: String(zoneB._id), restaurantId: String(inA._id) })).status, 404); // that restaurant is not in that zone
        });

        test('a zone-limited sub-admin adjusts only their own zones, may not step outside, and reverts only their own runs', async () => {
            const inA = await makeRestaurant({ zoneId: zoneA._id }); const inB = await makeRestaurant({ zoneId: zoneB._id });
            const da = await dish(inA); const db = await dish(inB);
            const sub = await app.makeAdmin({ permissions: ['foods.write'], foodZoneIds: [zoneA._id] });
            const sub2 = await app.makeAdmin({ permissions: ['foods.write'], foodZoneIds: [zoneA._id] });
            const run = await as(sub)('POST', '/price-adjustments', { percent: 10, idempotencyKey: key() }); // "all" means all of THEIR zones
            assert.equal(run.status, 201);
            assert.equal(run.body.data.itemsUpdated, 1);
            assert.deepEqual([(await price(da)).price, (await price(db)).price], [110, 100]);
            assert.equal((await as(sub)('POST', '/price-adjustments', { percent: 10, idempotencyKey: key(), restaurantId: String(inB._id) })).status, 404);
            assert.equal((await as(sub)('POST', '/price-adjustments', { percent: 10, idempotencyKey: key(), zoneId: String(zoneB._id) })).status, 403);
            assert.equal((await as(sub)('GET', '/price-adjustments/preview?percent=10')).body.data.itemCount, 1);
            assert.equal((await as(sub2)('POST', `/price-adjustments/${run.body.data.adjustment._id}/revert`)).status, 403); // not theirs
            assert.equal((await as(sub)('POST', `/price-adjustments/${run.body.data.adjustment._id}/revert`)).status, 200);
            assert.equal((await price(da)).price, 100);
        });

        test('standing view: the net adjustment each menu carries, mixed menus flagged', async () => {
            const x = await makeRestaurant(); const y = await makeRestaurant();
            await dish(x); await dish(x); const odd = await dish(x); await dish(y);
            await apply(10, { restaurantId: String(x._id) });
            await FoodItem.updateOne({ _id: odd._id }, { $set: { formulationMarkupPercent: 0 } });
            const st = (await S('GET', '/price-adjustments/standing')).body.data.standing;
            const sx = st.find((r) => r.restaurantId === String(x._id)); const sy = st.find((r) => r.restaurantId === String(y._id));
            assert.deepEqual([sx.netPercent, sx.markupPercent, sx.isMixed, sx.totalItems, sx.onThisAdjustment], [10, 10, true, 3, 2]);
            assert.deepEqual([sy.netPercent, sy.isUntouched, sy.isMixed], [0, true, false]);
            await apply(-20, { restaurantId: String(y._id) });
            assert.equal((await S('GET', '/price-adjustments/standing')).body.data.standing.find((r) => r.restaurantId === String(y._id)).netPercent, -20);
        });

        test('approving a dish can join the adjustment standing over the menu (only when asked, only once)', async () => {
            const rest = await makeRestaurant();
            await dish(rest); await dish(rest);
            await apply(10, { restaurantId: String(rest._id) });
            const joins = await dish(rest, { approvalStatus: 'pending', price: 200, basePrice: 200 });
            const stays = await dish(rest, { approvalStatus: 'pending', price: 200, basePrice: 200 });
            const info = (await S('GET', `/foods/${joins._id}/standing-adjustment`)).body.data;
            assert.equal(info.standing.netPercent, 10);
            assert.deepEqual([info.preview.untouched.pays, info.preview.applied.pays], [200, 220]);
            assert.equal((await S('GET', `/foods/${new mongoose.Types.ObjectId()}/standing-adjustment`)).status, 404);
            assert.equal((await S('GET', '/foods/nope/standing-adjustment')).status, 400);

            const plain = await S('PATCH', `/foods/${stays._id}/approve`, {});
            assert.equal(plain.status, 200);
            assert.equal((await price(stays)).price, 200); // the default stays "leave it alone"
            const join = await S('PATCH', `/foods/${joins._id}/approve`, { applyGlobalPricing: true });
            assert.equal(join.status, 200);
            assert.equal(join.body.data.standingAdjustment.applied, true);
            assert.equal(join.body.data.food.price, 220);
            const j = await price(joins);
            assert.deepEqual([j.price, j.basePrice, j.formulationMarkupPercent], [220, 220, 10]);
            // approving again changes nothing
            const twice = await S('PATCH', `/foods/${joins._id}/approve`, { applyGlobalPricing: true });
            assert.equal(twice.body.data.changed, false);
            assert.equal((await price(joins)).price, 220);
            assert.equal(await audits('food.join_price_adjustment'), 1);
            // an already adjusted dish is never stacked
            const info2 = (await S('GET', `/foods/${joins._id}/standing-adjustment`)).body.data;
            assert.equal(info2.preview.applied.pays, 220);
        });
    });

    // ==================================================================================================== coupons under the old /offers spelling
    describe('admin coupons answer under /offers as well as /deals', () => {
        test('create, list, cart visibility, status and delete work through both spellings; permissions still apply', async () => {
            const make = { couponCode: 'SAVE10', discountType: 'percentage', discountValue: 10, startDate: iso(-1), endDate: iso(10), restaurantScope: 'all' };
            const created = await S('POST', '/offers', make);
            assert.equal(created.status, 201, JSON.stringify(created.body));
            const offerId = created.body.data.offer.offerId;
            assert.equal((await S('GET', '/offers')).body.data.offers.length, 1);
            assert.equal((await S('GET', '/deals')).body.data.offers.length, 1); // the same row through the panel's spelling
            assert.equal((await S('PATCH', `/offers/${offerId}/cart-visibility`, { itemId: 'x', showInCart: false })).body.data.offer.showInCart, false);
            assert.equal((await S('PATCH', `/offers/${offerId}/status`, { status: 'paused' })).status, 200);
            assert.equal((await S('POST', '/offers', make)).status, 409); // duplicate code
            assert.equal((await S('POST', '/offers', { ...make, couponCode: 'BAD', discountValue: 150 })).status, 400); // a percentage over 100
            const ro = await app.makeAdmin({ permissions: ['promotions.read'] });
            assert.equal((await as(ro)('GET', '/offers')).status, 200);
            assert.equal((await as(ro)('DELETE', `/offers/${offerId}`)).status, 403);
            assert.equal((await S('DELETE', `/offers/${offerId}`)).status, 200);
            assert.equal(await FoodOffer.countDocuments(), 0);
            assert.equal((await S('DELETE', `/deals/${offerId}`)).status, 404);
        });
    });
});
