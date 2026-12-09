import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeGateway, multipart, PNG } from '../helpers/partnerHarness.js';
import { makeRestaurant } from '../helpers/foodFactories.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { walletBalance, walletOf as readWallet } from '../helpers/wallet.js';
import { LedgerEntry } from '../../src/core/ledger/ledger.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';
import { events, createEventBus, EVENTS } from '../../src/core/realtime/events.js';
import { startPushRules } from '../../src/core/notifications/pushRules.js';
import { FoodDeliveryPartner } from '../../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { FoodCashbackSettings, FoodWalletBonus, FoodPageMeta } from '../../src/verticals/food/domains/admin/adminPages.models.js';
import { createCashback, computeCashbackAmount } from '../../src/verticals/food/domains/admin/cashback.js';
import { computeBonusPaise } from '../../src/verticals/food/domains/admin/walletBonus.js';

describe('admin pages that were screens only: cashback, wallet bonus, add fund, expense report, SEO, notifications, add rider (real app)', () => {
    let app; let gw; let sa; let customer; let ct; let restaurant; let n = 0;
    const quietPush = { deliver: async () => ({}), deliverMany: async () => ({}) };

    before(async () => {
        gw = makeGateway();
        app = await startAdminApp({ gateway: gw });
        await Promise.all([FoodCashbackSettings.init(), FoodWalletBonus.init(), FoodPageMeta.init(), CustomerWallet.init(), LedgerEntry.init(), FoodDeliveryPartner.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        customer = await Customer.create({ phone: '9400000001', name: 'Asha' });
        ct = signAccessToken({ userId: String(customer._id), role: 'USER' });
        restaurant = await makeRestaurant();
    });

    const A = (who) => (method, path, body) => app.call(method, `/food/admin${path}`, { token: who.token, body });
    const order = (over = {}) => {
        n += 1;
        return FoodOrder.create({
            order_id: `FOD-9900${n}`, orderId: `FOD-9900${n}`, userId: customer._id, restaurantId: restaurant._id,
            items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Dish', quantity: 1, price: 400 }],
            deliveryAddress: { street: 'x', city: 'y', state: 'MP', location: { type: 'Point', coordinates: [75.9, 22.7] } },
            pricing: { subtotal: 400, total: 440 }, payment: { method: 'cash', status: 'paid' }, orderStatus: 'delivered', ...over,
        });
    };
    const walletOf = async (id = customer._id) => readWallet(id);
    const legs = (postingKey) => LedgerEntry.find({ postingKey }).lean();

    // ================================================================================================= cashback
    describe('cashback offers', () => {
        const offer = (over = {}) => ({ title: 'Weekend 10%', cashbackType: 'percentage', cashbackValue: 10, minOrderValue: 200, maxCashback: 30, perUserLimit: 0, ...over });

        test('CRUD with validation, permissions and audit; the public settings and the customer screen show the live offer', async () => {
            const nobody = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await A(nobody)('GET', '/cashback-offers')).status, 403);
            const reader = await app.makeAdmin({ permissions: ['promotions.read'] });
            assert.equal((await A(reader)('POST', '/cashback-offers', offer())).status, 403);

            assert.equal((await A(sa)('POST', '/cashback-offers', offer({ title: '' }))).status, 400);
            assert.equal((await A(sa)('POST', '/cashback-offers', offer({ cashbackValue: 0 }))).status, 400);
            assert.equal((await A(sa)('POST', '/cashback-offers', offer({ cashbackValue: 150 }))).status, 400);
            assert.equal((await A(sa)('POST', '/cashback-offers', offer({ cashbackValue: '1e3' }))).status, 400);
            assert.equal((await A(sa)('POST', '/cashback-offers', offer({ startDate: '2026-05-10', endDate: '2026-05-01' }))).status, 400);

            const c = await A(sa)('POST', '/cashback-offers', offer({ cashbackType: 'Percentage (%)' }));
            assert.equal(c.status, 201, JSON.stringify(c.body));
            const id = c.body.data.offer.id;
            assert.equal(c.body.data.offer.cashbackType, 'percentage');
            assert.equal(await AuditLog.countDocuments({ action: 'cashback.create' }), 1);

            const pub = (await app.call('GET', '/food/admin/cashback-settings/public')).body.data.cashbackSettings;
            assert.equal(pub.isEnabled, true);
            assert.equal(pub.cashbackValue, 10);

            assert.equal((await A(sa)('PATCH', `/cashback-offers/${id}`, { cashbackType: 'flat', cashbackValue: 25 })).body.data.offer.cashbackValue, 25);
            assert.equal((await A(sa)('PATCH', `/cashback-offers/${id}/status`, { isEnabled: false })).body.data.offer.status, false);
            assert.equal((await app.call('GET', '/food/admin/cashback-settings/public')).body.data.cashbackSettings.isEnabled, false);
            assert.equal((await A(sa)('PATCH', `/cashback-offers/${new mongoose.Types.ObjectId()}`, { title: 'x y' })).status, 404);
            assert.equal((await A(sa)('PATCH', '/cashback-offers/nope', { title: 'x y' })).status, 400);

            assert.equal((await A(sa)('GET', '/cashback-offers?cashbackType=flat')).body.data.offers.length, 1);
            assert.equal((await A(sa)('DELETE', `/cashback-offers/${id}`)).status, 200);
            assert.equal((await A(sa)('GET', '/cashback-offers')).body.data.offers.length, 0);
            assert.equal((await A(sa)('DELETE', `/cashback-offers/${id}`)).status, 404);
            assert.ok(await FoodCashbackSettings.exists({ _id: id, isActive: false }), 'kept for past credits');
        });

        test('the amount rule is the old one: percent of the subtotal, capped, whole rupees rounded down; flat; minimum order', () => {
            const s = { isEnabled: true, cashbackType: 'percentage', cashbackValue: 7.5, minOrderValue: 100, maxCashback: 0 };
            assert.equal(computeCashbackAmount(s, 399), 29); // 29.925 -> 29
            assert.equal(computeCashbackAmount({ ...s, maxCashback: 20 }, 399), 20);
            assert.equal(computeCashbackAmount(s, 99), 0);
            assert.equal(computeCashbackAmount({ ...s, cashbackType: 'flat', cashbackValue: 40 }, 150), 40);
            assert.equal(computeCashbackAmount({ ...s, isEnabled: false }, 399), 0);
        });

        test('delivery pays it once (wallet row + balanced ledger), never for a cancelled order, and a replayed event pays nothing', async () => {
            await A(sa)('POST', '/cashback-offers', offer());
            const o = await order();
            events.publish(EVENTS.ORDER_STATUS_CHANGED, { orderMongoId: String(o._id), orderId: o.order_id, userId: String(customer._id), from: 'reached_drop', to: 'delivered' });
            events.publish(EVENTS.ORDER_STATUS_CHANGED, { orderMongoId: String(o._id), orderId: o.order_id, userId: String(customer._id), from: 'reached_drop', to: 'delivered' });
            await events.idle();
            const w = await walletOf();
            assert.equal(w.balance, 30); // 10% of 400 = 40, capped at 30
            assert.equal(w.transactions.filter((t) => t.metadata?.source === 'cashback').length, 1);
            const l = await legs(`cashback:${o._id}`);
            assert.deepEqual(l.map((x) => [x.account, x.direction, x.amountPaise]).sort(), [['customer', 'credit', 3000], ['platform', 'debit', 3000]]);

            const cancelled = await order({ orderStatus: 'cancelled_by_user' });
            assert.equal((await createCashback({ push: quietPush }).awardOrderCashback(cancelled._id)).reason, 'not_delivered');
            const hist = (await app.call('GET', '/food/user/cashback', { token: ct })).body.data;
            assert.equal(hist.totalEarned, 30);
            assert.equal(hist.items.length, 1);
        });

        test('per-customer limit holds when two orders are delivered at once; first-order-only; the offer must cover the time the order was placed', async () => {
            await A(sa)('POST', '/cashback-offers', offer({ perUserLimit: 1, maxCashback: 0 }));
            const cb = createCashback({ push: quietPush });
            const [a, b] = await Promise.all([order(), order()]);
            const r = await Promise.all([cb.awardOrderCashback(a._id), cb.awardOrderCashback(b._id)]);
            assert.equal(r.filter((x) => x.awarded).length, 1, JSON.stringify(r));
            assert.equal((await walletOf()).balance, 40);
            assert.equal(await LedgerEntry.countDocuments({ kind: 'customer.cashback' }), 2); // one posting, two legs

            await FoodCashbackSettings.deleteMany({});
            await A(sa)('POST', '/cashback-offers', offer({ firstOrderOnly: true }));
            const third = await order();
            assert.equal((await cb.awardOrderCashback(third._id)).reason, 'not_first_order');

            await FoodCashbackSettings.deleteMany({});
            const future = new Date(Date.now() + 86400_000).toISOString();
            await A(sa)('POST', '/cashback-offers', offer({ startDate: future }));
            const other = await Customer.create({ phone: '9400000009', name: 'New' });
            const placed = await order({ userId: other._id });
            assert.equal((await cb.awardOrderCashback(placed._id)).reason, 'disabled');
            assert.equal((await cb.awardOrderCashback('garbage')).reason, 'invalid_order');
        });
    });

    // ================================================================================================= wallet bonus
    describe('wallet top-up bonus', () => {
        test('CRUD; the best live bonus is paid once on a top-up (a replayed verify adds nothing); below the minimum or expired pays none', async () => {
            const local = app;
            {
                const admin = sa;
                const B = (m, p, b) => local.call(m, `/food/admin${p}`, { token: admin.token, body: b });
                const user = await Customer.create({ phone: '9400000020', name: 'Bonus' });
                const ut = signAccessToken({ userId: String(user._id), role: 'USER' });

                assert.equal((await B('POST', '/wallet-bonuses', { bonusTitle: '', bonusAmount: 5 })).status, 400);
                assert.equal((await B('POST', '/wallet-bonuses', { bonusTitle: 'Big', bonusType: 'percentage', bonusAmount: 101 })).status, 400);
                const ten = await B('POST', '/wallet-bonuses', { bonusTitle: 'Add 500 get 10%', bonusType: 'percentage', bonusAmount: 10, minAddMoney: 500, maxBonus: 100 });
                assert.equal(ten.status, 201, JSON.stringify(ten.body));
                await B('POST', '/wallet-bonuses', { bonusTitle: 'Flat 20', bonusType: 'flat', bonusAmount: 20, minAddMoney: 100 });
                await B('POST', '/wallet-bonuses', { bonusTitle: 'Old', bonusType: 'flat', bonusAmount: 500, expireDate: '2020-01-01' });
                assert.equal((await B('GET', '/wallet-bonuses')).body.data.bonuses.length, 3);

                const pay = async (amount, paymentId) => {
                    const o = await local.call('POST', '/food/user/wallet/topup/order', { token: ut, body: { amount } });
                    assert.equal(o.status, 200, JSON.stringify(o.body));
                    gw.capture(o.body.data.razorpay.orderId, paymentId, amount);
                    const body = { razorpayOrderId: o.body.data.razorpay.orderId, razorpayPaymentId: paymentId, razorpaySignature: `sig:${o.body.data.razorpay.orderId}:${paymentId}` };
                    return { body, res: await local.call('POST', '/food/user/wallet/topup/verify', { token: ut, body }) };
                };
                const first = await pay(600, 'pay_B1'); // 10% = 60 beats flat 20; the expired 500 is ignored
                assert.equal(first.res.status, 200, JSON.stringify(first.res.body));
                assert.equal(first.res.body.data.bonus.amount, 60);
                assert.equal(first.res.body.data.balance, 660);
                const again = await local.call('POST', '/food/user/wallet/topup/verify', { token: ut, body: first.body });
                assert.equal(again.status, 200);
                assert.equal((await walletBalance(user._id)), 660);
                assert.equal((await LedgerEntry.find({ postingKey: 'topup-bonus:pay_B1' }).lean()).length, 2);

                const small = await pay(50, 'pay_B2'); // below every minimum
                assert.equal(small.res.body.data.bonus, undefined);
                assert.equal((await walletBalance(user._id)), 710);

                await B('PATCH', `/wallet-bonuses/${ten.body.data.bonus.id}/status`, { isEnabled: false });
                const third = await pay(600, 'pay_B3');
                assert.equal(third.res.body.data.bonus.amount, 20);
                assert.equal((await B('DELETE', `/wallet-bonuses/${ten.body.data.bonus.id}`)).status, 200);
                assert.equal((await B('GET', '/wallet-bonuses')).body.data.bonuses.length, 2);
            }
        });

        test('bonus amount rule: percent capped, flat, minimum, rounded down to the paisa', () => {
            const b = { bonusType: 'percentage', bonusAmount: 3.3, minAddMoney: 100, maxBonus: 0 };
            assert.equal(computeBonusPaise(b, 33333), 1099); // 333.33 * 3.3% = 10.9998 -> Rs 10.99
            assert.equal(computeBonusPaise({ ...b, maxBonus: 5 }, 33333), 500);
            assert.equal(computeBonusPaise(b, 9999), 0);
            assert.equal(computeBonusPaise({ ...b, bonusType: 'flat', bonusAmount: 15 }, 10000), 1500);
        });
    });

    // ================================================================================================= add fund
    describe('add fund', () => {
        const fund = (over = {}) => ({ customerId: String(customer._id), amount: 250.5, reference: 'Late delivery goodwill', requestId: 'req-0000-1111', ...over });

        test('needs wallet write, a customer, a reason, a sane amount; a double submit adds once; ledgered and audited; listed', async () => {
            const reader = await app.makeAdmin({ permissions: ['wallet.read'] });
            assert.equal((await A(reader)('POST', '/wallet/add-fund', fund())).status, 403);
            assert.equal((await A(sa)('POST', '/wallet/add-fund', fund({ reference: '' }))).status, 400);
            assert.equal((await A(sa)('POST', '/wallet/add-fund', fund({ amount: 10_000.01 }))).status, 400);
            assert.equal((await A(sa)('POST', '/wallet/add-fund', fund({ amount: -5 }))).status, 400);
            assert.equal((await A(sa)('POST', '/wallet/add-fund', fund({ requestId: undefined }))).status, 400);
            assert.equal((await A(sa)('POST', '/wallet/add-fund', fund({ customerId: String(new mongoose.Types.ObjectId()) }))).status, 400);

            const [x, y] = await Promise.all([A(sa)('POST', '/wallet/add-fund', fund()), A(sa)('POST', '/wallet/add-fund', fund())]);
            assert.deepEqual([x.status, y.status].sort(), [200, 201]);
            assert.equal((await walletOf()).balance, 250.5);
            const key = `admin-fund:${customer._id}:req-0000-1111`;
            assert.deepEqual((await legs(key)).map((l) => [l.account, l.direction, l.amountPaise]).sort(), [['customer', 'credit', 25050], ['platform', 'debit', 25050]]);
            assert.equal(await AuditLog.countDocuments({ action: 'wallet.add_fund' }), 1);
            await A(sa)('POST', '/wallet/add-fund', fund({ requestId: 'req-0000-2222', amount: 10 }));
            assert.equal((await walletOf()).balance, 260.5);
            const list = (await A(sa)('GET', '/wallet/add-fund')).body.data;
            assert.equal(list.funds.length, 2);
            assert.equal(list.funds[1].customerName, 'Asha');
            assert.equal(list.funds[1].reference, 'Late delivery goodwill');
        });
    });

    // ================================================================================================= expense report
    describe('expense report', () => {
        test('lists what the platform paid for: platform coupons, free delivery, cashback and gifts; filters and totals', async () => {
            const coupon = await order({ pricing: { subtotal: 400, total: 360, discount: 40, discountFundedByPlatform: true, couponCode: 'SAVE40' } });
            await order({ pricing: { subtotal: 400, total: 360, discount: 40, discountFundedByPlatform: false } }); // restaurant paid: not ours
            await order({ orderStatus: 'cancelled_by_user', pricing: { subtotal: 400, total: 360, discount: 40, discountFundedByPlatform: true } });
            const free = await order({ pricing: { subtotal: 600, total: 600, deliveryFeeBreakdown: { freeDeliveryApplied: true, waivedDeliveryFee: 35 } } });
            await A(sa)('POST', '/cashback-offers', { title: 'Flat 15', cashbackType: 'flat', cashbackValue: 15 });
            await createCashback({ push: quietPush }).awardOrderCashback(free._id);
            await A(sa)('POST', '/wallet/add-fund', { customerId: String(customer._id), amount: 100, reference: 'Goodwill credit', requestId: 'exp-1234-5678' });

            const all = (await A(sa)('GET', '/reports/expense')).body.data;
            assert.equal(all.summary.count, 4, JSON.stringify(all.expenses));
            assert.deepEqual(all.summary.byType, { coupon_discount: 40, free_delivery: 35, cashback: 15, admin_fund: 100, wallet_bonus: 0 });
            assert.equal(all.summary.totalAmount, 190);
            const c = all.expenses.find((e) => e.type === 'coupon_discount');
            assert.equal(c.orderId, coupon.order_id);
            assert.equal(c.customerName, 'Asha');
            assert.equal(c.note, 'SAVE40');

            assert.equal((await A(sa)('GET', '/reports/expense?type=free_delivery')).body.data.summary.count, 1);
            const byRestaurant = (await A(sa)('GET', `/reports/expense?restaurantId=${restaurant._id}`)).body.data;
            assert.equal(byRestaurant.summary.count, 3); // the gift has no order, so a restaurant filter leaves it out
            assert.equal((await A(sa)('GET', `/reports/expense?search=${free.order_id}`)).body.data.summary.count, 2);
            assert.equal((await A(sa)('GET', '/reports/expense?type=bogus')).status, 400);
            assert.equal((await A(sa)('GET', '/reports/expense?zoneId=bad')).status, 400);
            assert.equal((await A(sa)('GET', '/reports/expense?startDate=2001-01-01&endDate=2001-01-02')).body.data.summary.count, 0);
            const nobody = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await A(nobody)('GET', '/reports/expense')).status, 403);
        });
    });

    // ================================================================================================= SEO
    describe('page meta (SEO)', () => {
        test('every page listed; saved per page; validated; public read', async () => {
            const list = (await A(sa)('GET', '/page-meta')).body.data.pages;
            assert.equal(list.length, 14);
            assert.equal(list.every((p) => p.saved === false), true);
            assert.equal((await A(sa)('PUT', '/page-meta/nowhere', { title: 'x' })).status, 404);
            assert.equal((await A(sa)('PUT', '/page-meta/home', { ogImage: 'javascript:alert(1)' })).status, 400);
            assert.equal((await A(sa)('PUT', '/page-meta/home', { metaTitle: 'x'.repeat(121) })).status, 400);
            const s = await A(sa)('PUT', '/page-meta/home', { metaTitle: 'Order food online', metaDescription: 'Fast delivery', ogImage: 'https://cdn.example.com/og.png' });
            assert.equal(s.status, 200, JSON.stringify(s.body));
            await A(sa)('PUT', '/page-meta/restaurant-list', { title: 'Restaurants near you' });
            const pub = (await app.call('GET', '/food/page-meta/home')).body.data.page;
            assert.equal(pub.metaTitle, 'Order food online');
            assert.equal(pub.ogImage, 'https://cdn.example.com/og.png');
            assert.equal((await app.call('GET', '/food/page-meta/restaurant_list')).body.data.page.title, 'Restaurants near you');
            assert.equal((await app.call('GET', '/food/page-meta/bad')).status, 404);
            assert.equal(await AuditLog.countDocuments({ action: 'cms.page_meta_update' }), 2);
        });
    });

    // ================================================================================================= notifications
    describe('notification channels and push words', () => {
        const harness = () => {
            const bus = createEventBus();
            const sent = [];
            startPushRules({ bus, push: { deliver: async (to, spec) => { sent.push({ to, spec }); return {}; }, deliverMany: async (to, spec) => { sent.push({ to, spec }); return {}; } }, log: { error: () => {} } });
            return { bus, sent };
        };
        const statusEvent = (to, over = {}) => ({ orderMongoId: 'o1', orderId: 'FOD-1', userId: 'u1', restaurantId: 'r1', riderId: 'd1', from: 'preparing', to, ...over });

        test('a switched-off push is not sent; the two that keep orders moving cannot be switched off; unknown keys refused', async () => {
            const view = (await A(sa)('GET', '/notification-channels')).body.data.channels;
            assert.ok(view.length >= 10);
            assert.equal(view.find((c) => c.key === 'restaurant.new_order').locked, true);
            assert.equal((await A(sa)('PUT', '/notification-channels', { channels: { 'rider.new_offer': { push: false } } })).status, 400);
            assert.equal((await A(sa)('PUT', '/notification-channels', { channels: { 'customer.nope': { push: false } } })).status, 400);
            const off = await A(sa)('PUT', '/notification-channels', { channels: { 'customer.order_status': { push: false }, 'restaurant.order_cancelled': { push: false } } });
            assert.equal(off.status, 200, JSON.stringify(off.body));
            assert.equal(off.body.data.channels.find((c) => c.key === 'customer.order_status').push, false);

            const { bus, sent } = harness();
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('confirmed'));
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('cancelled_by_user'));
            bus.publish(EVENTS.ORDER_PLACED, { orderMongoId: 'o2', orderId: 'FOD-2', restaurantId: 'r1', total: 100 });
            await bus.idle();
            assert.deepEqual(sent.map((s) => s.to.type).sort(), ['DELIVERY_PARTNER', 'RESTAURANT']); // rider cancel + new order; no customer, no restaurant-cancel
            assert.equal(sent.find((s) => s.to.type === 'RESTAURANT').spec.title, 'New order received');
            assert.equal(await AuditLog.countDocuments({ action: 'settings.notification_channels' }), 1);
        });

        test('the customer order-status words: admin text with {orderId}/{reason}, a status switched off, defaults otherwise', async () => {
            const view = (await A(sa)('GET', '/push-templates')).body.data.templates;
            assert.equal(view.find((t) => t.status === 'delivered').defaultMessage, 'Enjoy your meal!');
            assert.equal((await A(sa)('PUT', '/push-templates', { templates: { confirmed: { title: 'Hi {name}' } } })).status, 400);
            assert.equal((await A(sa)('PUT', '/push-templates', { templates: { flying: { title: 'x' } } })).status, 400);
            const s = await A(sa)('PUT', '/push-templates', { templates: {
                confirmed: { title: 'Order #{orderId} accepted', message: 'Cooking starts soon' },
                preparing: { enabled: false },
                cancelled_by_restaurant: { message: 'Sorry! {reason}' },
            } });
            assert.equal(s.status, 200, JSON.stringify(s.body));

            const { bus, sent } = harness();
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('confirmed', { from: 'created' }));
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('preparing', { from: 'confirmed' }));
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('ready_for_pickup'));
            bus.publish(EVENTS.ORDER_STATUS_CHANGED, statusEvent('cancelled_by_restaurant', { cancellationReason: 'Kitchen closed', riderId: undefined }));
            await bus.idle();
            const toUser = sent.filter((x) => x.to.type === 'USER').map((x) => x.spec);
            assert.equal(toUser.length, 3); // preparing is off
            assert.deepEqual([toUser[0].title, toUser[0].message], ['Order #FOD-1 accepted', 'Cooking starts soon']);
            assert.equal(toUser[1].title, 'Your order is ready (#FOD-1)'); // no admin words: the default
            assert.deepEqual([toUser[2].title, toUser[2].message], ['Order cancelled (#FOD-1)', 'Sorry! Kitchen closed']);
        });
    });

    // ================================================================================================= add a rider
    describe('add a rider', () => {
        const fields = (over = {}) => ({
            name: 'Ravi Kumar', phone: '9811100001', address: '12 MG Road', city: 'Indore', vehicleType: 'bike', vehicleNumber: 'MP09AB1234',
            drivingLicenseNumber: 'MP0920190001234', panNumber: 'ABCDE1234F', aadharNumber: '234567890123', ...over,
        });
        const docs = ['profilePhoto', 'aadharPhoto', 'panPhoto', 'drivingLicensePhoto'].map((name) => ({ name, buffer: PNG }));
        const post = (who, f, files = []) => {
            const mp = multipart(f, files);
            return app.call('POST', '/food/admin/delivery/partners', { token: who.token, raw: mp.body, headers: { 'content-type': mp.contentType } });
        };

        test('validated like a sign-up; approved needs the documents; pending can wait for them; phone unique; audited', async () => {
            const reader = await app.makeAdmin({ permissions: ['delivery.read'] });
            assert.equal((await post(reader, fields(), docs)).status, 403);
            assert.equal((await post(sa, fields({ vehicleNumber: '123' }), docs)).status, 400);
            assert.equal((await post(sa, fields({ aadharNumber: '12' }), docs)).status, 400);
            assert.equal((await post(sa, fields({ panNumber: 'nope' }), docs)).status, 400);
            assert.equal((await post(sa, fields(), [])).status, 400); // approved without documents

            const ok1 = await post(sa, fields(), docs);
            assert.equal(ok1.status, 201, JSON.stringify(ok1.body));
            const saved = await FoodDeliveryPartner.findById(ok1.body.data.deliveryPartner.id).lean();
            assert.equal(saved.status, 'approved');
            assert.ok(saved.approvedAt);
            assert.match(saved.aadharPhoto, /^private\//);
            assert.ok(saved.referralCode);
            assert.equal(saved.vehicleNumber, 'MP09AB1234');
            assert.equal((await post(sa, fields(), docs)).status, 409);

            const pending = await post(sa, fields({ phone: '9811100002', status: 'pending' }), []);
            assert.equal(pending.status, 201);
            assert.equal((await FoodDeliveryPartner.findById(pending.body.data.deliveryPartner.id).lean()).status, 'pending');
            assert.equal(await AuditLog.countDocuments({ action: 'delivery.create' }), 2);
            // the new rider shows on the admin list
            const list = (await A(sa)('GET', '/delivery/partners')).body.data;
            assert.ok(JSON.stringify(list).includes('Ravi Kumar'));
        });
    });
});
