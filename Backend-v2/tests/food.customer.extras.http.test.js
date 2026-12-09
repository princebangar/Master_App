import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { startTestDb } from './helpers/testDb.js';
import { makeRestaurant, makeCategory, makeItem } from './helpers/foodFactories.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, seedWallet, walletOf as readWallet, fundedWallets, hasWallet } from './helpers/wallet.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodFeeSettings } from '../src/verticals/food/domains/admin/feeSettings.model.js';
import { SafetyReport, DiningCategory } from '../src/verticals/food/domains/admin/engage.models.js';
import { writeConfig } from '../src/verticals/food/domains/admin/adminConfig.model.js';
import { FoodDeliveryPartner } from '../src/verticals/food/domains/delivery/deliveryPartner.model.js';
import { SupportTicket } from '../src/core/support/tickets.js';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { settings as settingsResolver } from '../src/core/settings/resolver.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';
import { FoodReferralLog, FoodReferralSettings, rewardCustomerReferral } from '../src/verticals/food/domains/customer/referral.js';
import { createCustomerAuth } from '../src/verticals/food/domains/customer/customerAuth.service.js';
import { FoodCashbackSettings } from '../src/verticals/food/domains/admin/adminPages.models.js';
import { createOrderRoute, legOf } from '../src/verticals/food/domains/orders/orderRoute.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

describe('food customer extras over HTTP (zones, fees, referrals, safety, support, cart, route, home sections)', () => {
    let db; let server; let base;
    let uid; let token; let otherId; let otherToken; let zone;

    before(async () => {
        // No Google call from a test: no Maps key in the environment for the route lookups.
        process.env.GOOGLE_MAPS_API_KEY = ''; process.env.VITE_GOOGLE_MAPS_API_KEY = '';
        db = await startTestDb();
        await Promise.all([Customer.init(), FoodReferralLog.init(), CustomerWallet.init(), SupportTicket.init(), DiningCategory.init()]);
        const app = createApp({ modules, healthCheck: async () => ({ status: 'UP' }), rateLimit: false });
        server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });

    after(async () => {
        await new Promise((r) => server?.close(r));
        await db?.stop();
    });

    beforeEach(async () => {
        await db.clear();
        settingsResolver.invalidateCache(); mapSettings.invalidateCache();
        uid = String((await Customer.create({ phone: '9300000001', name: 'Asha', referralCode: 'ASHA1234' }))._id);
        otherId = String((await Customer.create({ phone: '9300000002', name: 'Bala' }))._id);
        token = signAccessToken({ userId: uid, role: 'USER' });
        otherToken = signAccessToken({ userId: otherId, role: 'USER' });
        zone = await FoodZone.create({ name: 'Indore', coordinates: sq(22.6, 22.8, 75.7, 75.9), isActive: true });
    });

    const call = async (method, path, { body, auth = token } = {}) => {
        const res = await fetch(base + path, {
            method,
            headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        let json = null;
        try { json = await res.json(); } catch { /* empty */ }
        return { status: res.status, body: json, headers: res.headers };
    };

    let seq = 0;
    const makeOrder = async (over = {}) => {
        seq += 1;
        const r = over.restaurantId ? null : await makeRestaurant({ zoneId: zone._id, location: { type: 'Point', coordinates: [75.80, 22.70] } });
        return FoodOrder.create({
            userId: uid, restaurantId: r?._id, zoneId: zone._id, customerName: 'Asha', customerPhone: '9300000001',
            items: [{ itemId: 'i1', name: 'Biryani', price: 300, quantity: 1 }],
            deliveryAddress: { street: '12 MG Road', city: 'Indore', state: 'MP', location: { type: 'Point', coordinates: [75.85, 22.72] } },
            pricing: { subtotal: 300, total: 300 }, payment: { method: 'razorpay', status: 'paid', razorpay: { orderId: `o${seq}`, paymentId: `pay_${seq}`, signature: 'SIG' } },
            orderStatus: 'preparing', ...over,
        });
    };

    // ---------------------------------------------------------------------------------------------------- zones
    describe('zones: detect and nearby', () => {
        test('a point inside a zone is IN_SERVICE with that zone; outside is OUT_OF_SERVICE', async () => {
            const r = await call('GET', '/food/zones/detect?lat=22.7&lng=75.8', { auth: null });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.status, 'IN_SERVICE');
            assert.equal(r.body.data.zoneId, String(zone._id));
            assert.equal(r.body.data.zone.name, 'Indore');
            const out = await call('GET', '/food/zones/detect?lat=28.6&lng=77.2', { auth: null });
            assert.deepEqual(out.body.data, { status: 'OUT_OF_SERVICE', zoneId: null, zone: null });
        });

        test('missing or invalid coordinates are 400, not a guessed zone', async () => {
            for (const q of ['', '?lat=22.7', '?lat=abc&lng=75.8', '?lat=95&lng=75.8', '?lat=22.7&lng=200']) {
                assert.equal((await call('GET', `/food/zones/detect${q}`, { auth: null })).status, 400, q);
            }
        });

        test('the most specific zone wins inside a bigger one; circle zones count; inactive zones do not', async () => {
            const city = await FoodZone.create({ name: 'Vijay Nagar', coordinates: sq(22.74, 22.76, 75.88, 75.90), isActive: true });
            assert.equal((await call('GET', '/food/zones/detect?lat=22.75&lng=75.89', { auth: null })).body.data.zoneId, String(city._id));
            const circle = await FoodZone.create({ name: 'Bhopal', boundary_mode: 'circle', circle_center: { lat: 23.25, lng: 77.41 }, circle_radius_meters: 5000, isActive: true });
            await FoodZone.create({ name: 'Off', coordinates: sq(23.2, 23.3, 77.3, 77.5), isActive: false });
            assert.equal((await call('GET', '/food/zones/detect?lat=23.26&lng=77.42', { auth: null })).body.data.zoneId, String(circle._id));
            assert.equal((await call('GET', '/food/zones/detect?lat=23.40&lng=77.41', { auth: null })).body.data.status, 'OUT_OF_SERVICE');
        });

        test('nearby lists zones nearest first, with boundaries; a radius filters; no point lists all', async () => {
            await FoodZone.create({ name: 'Delhi', coordinates: sq(28.5, 28.7, 77.1, 77.3), isActive: true });
            const all = await call('GET', '/food/zones/nearby', { auth: null });
            assert.equal(all.status, 200);
            assert.equal(all.body.data.zones.length, 2);
            assert.ok(Array.isArray(all.body.data.zones[0].coordinates));
            const near = await call('GET', '/food/zones/nearby?lat=28.6&lng=77.2', { auth: null });
            assert.deepEqual(near.body.data.zones.map((z) => z.name), ['Delhi', 'Indore']);
            assert.equal(near.body.data.zones[0].containsPoint, true);
            const within = await call('GET', '/food/zones/nearby?lat=28.6&lng=77.2&radiusKm=50', { auth: null });
            assert.deepEqual(within.body.data.zones.map((z) => z.name), ['Delhi']);
            assert.equal((await call('GET', '/food/zones/nearby?lat=abc&lng=1', { auth: null })).status, 400);
        });
    });

    // ---------------------------------------------------------------------------------------------------- fees, cashback, referral (public)
    describe('fee, cashback and referral settings', () => {
        test('with no limits configured the cart gets no ceiling keys (null would switch cash off)', async () => {
            for (const [path, auth] of [['/food/admin/fee-settings/public', null], ['/food/user/fee-settings', token]]) {
                const r = await call('GET', path, { auth });
                assert.equal(r.status, 200, path);
                assert.deepEqual(r.body.data, {}, path);
            }
        });

        test('the admin free-delivery rule is offered to the apps only while it is switched on', async () => {
            await FoodFeeSettings.create({ isActive: true, freeDeliveryRule: { isEnabled: false, minOrderAmount: 300, maxDistanceKm: 3 } });
            assert.deepEqual((await call('GET', '/food/admin/fee-settings/public', { auth: null })).body.data, {}, 'off: nothing to show');
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, minOrderAmount: 300, maxDistanceKm: 3 } });
            assert.deepEqual((await call('GET', '/food/admin/fee-settings/public', { auth: null })).body.data, { freeDelivery: { minOrderAmount: 300, maxDistanceKm: 3 } });
            await FoodFeeSettings.updateMany({}, { freeDeliveryRule: { isEnabled: true, minOrderAmount: 0, maxDistanceKm: 3 } });
            assert.deepEqual((await call('GET', '/food/admin/fee-settings/public', { auth: null })).body.data, {}, 'no minimum set: nothing to show');
        });

        test('COD ceiling and the most cash an online rider can still take', async () => {
            await FoodFeeSettings.create({ isActive: true, codOrderLimit: 1500 });
            assert.deepEqual((await call('GET', '/food/admin/fee-settings/public', { auth: null })).body.data, { codOrderLimit: 1500 });
            await settingsResolver.set('finance.cashLimit', { level: 'global', value: 2000, updatedBy: 'test', reason: 'test' });
            // Nobody online: the admin ceiling stands in.
            assert.deepEqual((await call('GET', '/food/admin/fee-settings/public', { auth: null })).body.data, { codOrderLimit: 1500, maxAvailableCashLimit: 1500 });
            await FoodDeliveryPartner.create({ phone: '9500000001', status: 'approved', isOnline: true, cashInHand: 1800 });
            await FoodDeliveryPartner.create({ phone: '9500000002', status: 'approved', isOnline: true, cashInHand: 400 });
            await FoodDeliveryPartner.create({ phone: '9500000003', status: 'approved', isOnline: false, cashInHand: 0 });
            await FoodDeliveryPartner.create({ phone: '9500000004', status: 'pending', isOnline: true, cashInHand: 0 });
            const r = await call('GET', '/food/user/fee-settings');
            assert.deepEqual(r.body.data, { codOrderLimit: 1500, maxAvailableCashLimit: 1600 }); // 2000 - the 400 held by the emptiest approved online rider
        });

        test('cashback is off until configured, and the history lists only cashback wallet rows', async () => {
            const pub = await call('GET', '/food/admin/cashback-settings/public', { auth: null });
            assert.equal(pub.status, 200);
            assert.equal(pub.body.data.cashbackSettings.isEnabled, false);
            await FoodCashbackSettings.create({ title: 'Flat 25', isEnabled: true, cashbackType: 'flat', cashbackValue: 25 }); // the admin's Cashback page
            assert.equal((await call('GET', '/food/admin/cashback-settings/public', { auth: null })).body.data.cashbackSettings.cashbackValue, 25);
            await seedWallet(uid, 75, [
                    { type: 'addition', amount: 25, description: 'Cashback on FOD-1', metadata: { source: 'cashback', orderId: 'x1' }, referenceKey: 'cb1' },
                    { type: 'addition', amount: 50, description: 'Top-up', metadata: {}, referenceKey: 't1' },
            ]);
            const r = await call('GET', '/food/user/cashback');
            assert.equal(r.status, 200);
            assert.equal(r.body.data.totalEarned, 25);
            assert.equal(r.body.data.items.length, 1);
            assert.equal((await call('GET', '/food/user/cashback', { auth: otherToken })).body.data.items.length, 0);
            assert.equal((await call('GET', '/food/user/cashback', { auth: null })).status, 401);
        });

        test('public referral settings: Food values, Master values win when set', async () => {
            await FoodReferralSettings.create({ referralRewardUser: 30, referralLimitUser: 5, referralRewardDelivery: 100, referralLimitDelivery: 2, isActive: true });
            assert.deepEqual((await call('GET', '/food/referral-settings', { auth: null })).body.data.referralSettings, { referralRewardUser: 30, referralRewardFriend: 0, referralLimitUser: 5, referralRewardDelivery: 100, referralLimitDelivery: 2, referralRewardRestaurant: 0, referralLimitRestaurant: 0 });
            await settingsResolver.set('referral.customerReward', { level: 'global', value: 45, updatedBy: 'test', reason: 'test' });
            assert.equal((await call('GET', '/food/referral-settings', { auth: null })).body.data.referralSettings.referralRewardUser, 45);
        });

        test('the old /food/public/env name serves the browser-safe keys only', async () => {
            const r = await call('GET', '/food/public/env', { auth: null });
            assert.equal(r.status, 200);
            assert.deepEqual(Object.keys(r.body.data).sort(), ['FIREBASE_CONFIG_SOURCE', 'VITE_GOOGLE_MAPS_API_KEY']);
        });

        test('the public env also serves the Firebase web config when it is set, so the push service worker can start', async () => {
            const keys = { FIREBASE_API_KEY: 'k', FIREBASE_PROJECT_ID: 'p', FIREBASE_APP_ID: '1:2:web:3', FIREBASE_MESSAGING_SENDER_ID: '2' };
            Object.assign(process.env, keys);
            try {
                for (const path of ['/food/public/env', '/env/public']) {
                    const r = await call('GET', path, { auth: null });
                    assert.equal(r.status, 200);
                    for (const [k, v] of Object.entries(keys)) assert.equal(r.body.data[k], v, `${path} ${k}`);
                    assert.ok(!('FIREBASE_AUTH_DOMAIN' in r.body.data));
                    assert.ok(!/private_key|client_email/.test(JSON.stringify(r.body.data)));
                }
            } finally {
                for (const k of Object.keys(keys)) process.env[k] = '';
            }
        });
    });

    // ---------------------------------------------------------------------------------------------------- referrals
    describe('referral reward at sign-up, stats and details', () => {
        const otp = { request: async () => ({}), verify: async (_p, phone) => ({ phone: String(phone) }) };
        const signUp = (phone, ref) => createCustomerAuth({ otp, sessions: { issue: async () => ({ accessToken: 'a', refreshToken: 'r' }) } }).verifyOtp(phone, '1234', { name: 'Friend', ref });

        test('a sign-up with a code credits the inviter once, logs it, and shows in stats and details (phone masked)', async () => {
            await FoodReferralSettings.create({ referralRewardUser: 30, referralLimitUser: 2, isActive: true });
            const r = await signUp('9311111111', 'asha1234');
            assert.equal(r.isNewUser, true);
            const w = await readWallet(uid);
            assert.equal(w.balance, 30);
            assert.equal(w.referralEarnings, 30);
            assert.equal((await Customer.findById(uid).lean()).referralCount, 1);
            const stats = await call('GET', '/food/user/referrals/stats');
            assert.equal(stats.status, 200);
            assert.deepEqual({ ...stats.body.data.stats, referralCode: undefined }, { referralCode: undefined, referralCount: 1, totalReferralEarnings: 30, rewardAmount: 30, friendRewardAmount: 0 });
            const d = await call('GET', '/food/user/referrals/details');
            assert.equal(d.body.data.stats.creditedCount, 1);
            assert.equal(d.body.data.invitedFriends[0].status, 'credited');
            assert.equal(d.body.data.invitedFriends[0].phone, '931*****11');
            assert.equal((await call('GET', '/food/user/referrals/details', { auth: otherToken })).body.data.invitedFriends.length, 0);
        });

        test('the invited friend is paid too (admin-set), once per phone ever, and the stats say what a friend gets', async () => {
            await FoodReferralSettings.create({ referralRewardUser: 30, referralRewardFriend: 20, referralLimitUser: 5, isActive: true });
            const r = await signUp('9344444444', 'ASHA1234');
            const friend = await Customer.findOne({ phone: '9344444444' }).lean();
            assert.equal((await walletBalance(friend._id)), 20, 'the new customer gets the friend reward');
            assert.equal((await walletBalance(uid)), 30, 'the inviter still gets the inviter reward');
            const log = await FoodReferralLog.findOne({ refereeId: friend._id }).lean();
            assert.equal(log.friendRewardAmount, 20);
            assert.equal((await call('GET', '/food/user/referrals/stats')).body.data.stats.friendRewardAmount, 20);
            // the same phone coming back with another code is not paid again
            const again = await rewardCustomerReferral({ referrerId: otherId, refereeId: new mongoose.Types.ObjectId(), refereePhone: '9344444444' });
            assert.equal(again.friendReward ?? 0, 0);
            // a Master value wins over the Food panel's, and 0 switches it off
            await settingsResolver.set('referral.friendReward', { level: 'global', value: 0, updatedBy: 'test', reason: 'test' });
            await signUp('9355555555', 'ASHA1234');
            const f2 = await Customer.findOne({ phone: '9355555555' }).lean();
            assert.equal(await fundedWallets([f2._id]), 0);
            assert.ok(r.isNewUser);
        });

        test('the cap is respected, a phone is rewarded once ever, and a disabled reward pays nothing', async () => {
            await FoodReferralSettings.create({ referralRewardUser: 10, referralLimitUser: 1, isActive: true });
            await signUp('9322222221', 'ASHA1234');
            await signUp('9322222222', 'ASHA1234'); // over the limit
            const logs = await FoodReferralLog.find({ referrerId: uid }).sort({ createdAt: 1 }).lean();
            assert.deepEqual(logs.map((l) => [l.status, l.reason]), [['credited', ''], ['rejected', 'limit_reached']]);
            assert.equal((await walletBalance(uid)), 10);

            // Same phone again (account deleted and re-created): not paid again, even by another inviter.
            await FoodReferralSettings.updateMany({}, { $set: { referralLimitUser: 10 } });
            const again = await rewardCustomerReferral({ referrerId: otherId, refereeId: new mongoose.Types.ObjectId(), refereePhone: '+91 93222 22221' });
            assert.equal(again.status, 'rejected');
            assert.equal(again.reason, 'phone_already_rewarded');

            await FoodReferralSettings.updateMany({}, { $set: { referralRewardUser: 0 } });
            const off = await rewardCustomerReferral({ referrerId: otherId, refereeId: new mongoose.Types.ObjectId(), refereePhone: '9333333333' });
            assert.equal(off.reason, 'reward_disabled');
            assert.equal(await hasWallet(otherId).then(Number), 0);
        });

        test('the same account decided twice pays once; an unknown code signs in normally with no reward', async () => {
            await FoodReferralSettings.create({ referralRewardUser: 20, referralLimitUser: 5, isActive: true });
            const refereeId = new mongoose.Types.ObjectId();
            const [a, b] = await Promise.all([
                rewardCustomerReferral({ referrerId: uid, refereeId, refereePhone: '9344444444' }),
                rewardCustomerReferral({ referrerId: uid, refereeId, refereePhone: '9344444444' }),
            ]);
            assert.deepEqual([a.status, b.status].sort(), ['credited', 'duplicate']);
            assert.equal((await walletBalance(uid)), 20);
            assert.equal((await Customer.findById(uid).lean()).referralCount, 1);
            const r = await signUp('9355555555', 'NOPE0000');
            assert.equal(r.isNewUser, true);
            assert.equal(await FoodReferralLog.countDocuments({ refereeId: r.user.id || r.user._id }), 0);
        });
    });

    // ---------------------------------------------------------------------------------------------------- refunds
    describe('refund history', () => {
        test('gateway refunds and wallet refunds of MY orders, with the processed total', async () => {
            const a = await makeOrder({ orderStatus: 'cancelled_by_restaurant', payment: { method: 'razorpay', status: 'refunded', refund: { status: 'processed', amount: 300, refundId: 'rfnd_1', processedAt: new Date() } } });
            const b = await makeOrder({ orderStatus: 'cancelled_by_user', payment: { method: 'wallet', status: 'paid' } });
            await seedWallet(uid, 120, [{ type: 'refund', amount: 120, description: 'Order refund', metadata: { orderId: String(b._id) }, referenceKey: `refund:${b._id}` }]);
            await makeOrder({ orderStatus: 'cancelled_by_user', userId: otherId, payment: { method: 'razorpay', status: 'refunded', refund: { status: 'processed', amount: 99 } } });
            await makeOrder({ orderStatus: 'delivered' });
            const r = await call('GET', '/food/user/refunds');
            assert.equal(r.status, 200);
            assert.equal(r.body.data.refunds.length, 2);
            const byId = Object.fromEntries(r.body.data.refunds.map((x) => [x.orderId, x]));
            assert.equal(byId[String(a._id)].amount, 300);
            assert.equal(byId[String(a._id)].refundId, 'rfnd_1');
            assert.equal(byId[String(b._id)].creditedToWallet, true);
            assert.equal(byId[String(b._id)].status, 'processed');
            assert.equal(r.body.data.totalRefunded, 420);
        });
    });

    // ---------------------------------------------------------------------------------------------------- safety reports
    describe('safety / emergency reports', () => {
        test('a report is saved for the admin queue, listed for its author only, and a double tap is one report', async () => {
            const r = await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'The rider was driving dangerously near my home' } });
            assert.equal(r.status, 201);
            assert.equal(r.body.data.report.status, 'unread');
            const again = await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'The rider was driving dangerously near my home' } });
            assert.equal(again.status, 200);
            assert.equal(again.body.data.report.id, r.body.data.report.id);
            const doc = await SafetyReport.findById(r.body.data.report.id).lean();
            assert.equal(doc.reporterType, 'USER');
            assert.equal(String(doc.reporterId), uid);
            assert.equal(doc.status, 'open'); // what the admin screen filters on
            const mine = await call('GET', '/food/user/safety-emergency-reports?page=1&limit=20');
            assert.equal(mine.body.data.safetyEmergencies.length, 1);
            assert.equal(mine.body.data.safetyEmergencies[0].message, 'The rider was driving dangerously near my home');
            assert.equal((await call('GET', '/food/user/safety-emergency-reports', { auth: otherToken })).body.data.safetyEmergencies.length, 0);
            await SafetyReport.updateOne({ _id: doc._id }, { $set: { status: 'resolved' } });
            assert.equal((await call('GET', '/food/user/safety-emergency-reports')).body.data.safetyEmergencies[0].status, 'resolved');
        });

        test('too short, too long, or no body is 400; no token is 401; too many open reports is 429', async () => {
            assert.equal((await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'help' } })).status, 400);
            assert.equal((await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'x'.repeat(2001) } })).status, 400);
            assert.equal((await call('POST', '/food/user/safety-emergency-reports', { body: {} })).status, 400);
            assert.equal((await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'something happened here' }, auth: null })).status, 401);
            for (let i = 0; i < 10; i += 1) await SafetyReport.create({ reporterType: 'USER', reporterId: uid, description: `old report ${i}` });
            assert.equal((await call('POST', '/food/user/safety-emergency-reports', { body: { message: 'one more report about safety' } })).status, 429);
        });
    });

    // ---------------------------------------------------------------------------------------------------- support tickets
    describe('support tickets', () => {
        test('an order ticket needs MY order; the admin queue gets a USER ticket with the order reference', async () => {
            const o = await makeOrder();
            const r = await call('POST', '/food/user/support/ticket', { body: { type: 'order', orderId: String(o._id), issueType: 'Late delivery' } });
            assert.equal(r.status, 201);
            assert.equal(r.body.data.ticket.type, 'order');
            assert.equal(r.body.data.ticket.issueType, 'Late delivery');
            assert.equal(r.body.data.ticket.orderRef, o.order_id || String(o._id));
            const t = await SupportTicket.findById(r.body.data.ticket._id).lean();
            assert.equal(t.ownerType, 'USER');
            assert.ok(t.description.length >= 10);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'order', orderId: String(o._id), issueType: 'Late' }, auth: otherToken })).status, 404);
        });

        test('restaurant and other tickets; bad input is 400; my-tickets lists only mine', async () => {
            const rest = await makeRestaurant();
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'restaurant', restaurantId: String(rest._id), issueType: 'Rude staff', description: 'They refused to give the bill' } })).status, 201);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'other', issueType: 'App crash', description: '' } })).status, 201);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'refund', issueType: 'x' } })).status, 400);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'order', issueType: 'x' } })).status, 400);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'restaurant', restaurantId: 'nope', issueType: 'x' } })).status, 400);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'restaurant', restaurantId: String(new mongoose.Types.ObjectId()), issueType: 'x' } })).status, 404);
            assert.equal((await call('POST', '/food/user/support/ticket', { body: { type: 'other' } })).status, 400);
            const mine = await call('GET', '/food/user/support/my-tickets');
            assert.equal(mine.status, 200);
            assert.equal(mine.body.data.tickets.length, 2);
            assert.equal(mine.body.data.total, 2);
            assert.equal((await call('GET', '/food/user/support/my-tickets', { auth: otherToken })).body.data.tickets.length, 0);
        });
    });

    // ---------------------------------------------------------------------------------------------------- cart
    describe('cart snapshot', () => {
        test('sync stores normalised lines, read returns them, an empty cart clears, junk lines are dropped', async () => {
            const r = await call('PUT', '/food/user/cart', { body: {
                restaurantId: 'r1', restaurantName: 'Spice',
                items: [{ itemId: 'a', name: 'Paneer', price: 200, quantity: 2, foodType: 'Veg' }, { itemId: 'b', name: '', price: 10, quantity: 1 }, { itemId: 'c', name: 'Zero', price: 5, quantity: 0 }, 'junk', { name: 'Bad', price: 'x', quantity: 1 }],
                pricing: { subtotal: 400, total: 430, couponCode: 'SAVE', evil: { $gt: 1 } },
            } });
            assert.equal(r.status, 200);
            assert.deepEqual(r.body.data, { synced: true, itemCount: 3 });
            const g = (await call('GET', '/food/user/cart')).body.data.cart;
            assert.equal(g.items.length, 2);
            assert.equal(g.items[0].isVeg, true);
            assert.equal(g.items[1].price, 0);
            assert.equal(g.restaurantName, 'Spice');
            assert.equal(g.pricing.couponCode, 'SAVE');
            assert.equal(g.pricing.evil, undefined);
            assert.equal((await call('GET', '/food/user/cart', { auth: otherToken })).body.data.cart.items.length, 0);
            assert.deepEqual((await call('PUT', '/food/user/cart', { body: { items: [] } })).body.data, { synced: true, itemCount: 0 });
            assert.equal((await call('GET', '/food/user/cart')).body.data.cart.items.length, 0);
            assert.equal((await call('PUT', '/food/user/cart', { body: { items: Array.from({ length: 201 }, () => ({ name: 'x', quantity: 1 })) } })).status, 400);
            assert.equal((await call('PUT', '/food/user/cart', { body: { items: 'nope' } })).status, 400);
        });
    });

    // ---------------------------------------------------------------------------------------------------- order route and payments
    describe('order route and payments', () => {
        test('route: the rider position is the origin only while a rider has accepted a live order; other customers get 404', async () => {
            const rider = await FoodDeliveryPartner.create({ phone: '9500000009', status: 'approved', isOnline: true, location: { type: 'Point', coordinates: [75.81, 22.71] } });
            const o = await makeOrder({ orderStatus: 'picked_up', dispatch: { status: 'accepted', deliveryPartnerId: rider._id } });
            const r = await call('GET', `/food/orders/${o._id}/route`);
            assert.equal(r.status, 200);
            assert.equal(r.body.data.target, 'customer');
            assert.deepEqual(r.body.data.origin, { lat: 22.71, lng: 75.81 });
            assert.deepEqual(r.body.data.destination, { lat: 22.72, lng: 75.85 });
            assert.equal(r.body.data.polyline, ''); // no Maps key in tests: still answers
            assert.equal((await call('GET', `/food/orders/${o._id}/route?target=restaurant`)).body.data.target, 'restaurant');
            assert.equal((await call('GET', `/food/orders/${o._id}/route`, { auth: otherToken })).status, 404);
            assert.equal((await call('GET', '/food/orders/nope/route')).status, 404); // a malformed id is just "not found"

            await FoodOrder.updateOne({ _id: o._id }, { $set: { orderStatus: 'delivered' } });
            assert.equal((await call('GET', `/food/orders/${o._id}/route`)).body.data.origin, null);
        });

        test('payments: the payment and any refund, for the owner only', async () => {
            const o = await makeOrder({ payment: { method: 'razorpay', status: 'refunded', amountDue: 300, razorpay: { orderId: 'order_x', paymentId: 'pay_x', signature: 'SECRET' }, refund: { status: 'processed', amount: 300, refundId: 'rf_1' } } });
            const r = await call('GET', `/food/orders/${o._id}/payments`);
            assert.equal(r.status, 200);
            assert.deepEqual(r.body.data.payments.map((p) => p.kind), ['refund', 'payment']);
            assert.equal(r.body.data.payments[1].razorpayPaymentId, 'pay_x');
            assert.ok(!JSON.stringify(r.body).includes('SECRET'));
            assert.equal((await call('GET', `/food/orders/${o._id}/payments`, { auth: otherToken })).status, 404);
        });

        test('routeFor: polyline from Directions with the server key, cached; a Directions failure still answers', async () => {
            let calls = 0;
            const fetchImpl = async (url) => { calls += 1; assert.ok(url.includes('key=SERVER')); return { json: async () => ({ status: 'OK', routes: [{ overview_polyline: { points: 'abc' }, legs: [{ duration: { value: 600 }, distance: { value: 2500 } }] }] }) }; };
            const routes = createOrderRoute({ fetchImpl, mapSettings: { getDistanceMatrixApiKey: async () => 'SERVER' } });
            const order = { _id: 'o1', orderStatus: 'preparing', restaurantId: { location: { coordinates: [75.8, 22.7] } }, deliveryAddress: { location: { coordinates: [75.85, 22.72] } } };
            const a = await routes.routeFor({ order, origin: { lat: 22.71, lng: 75.81 } });
            assert.deepEqual([a.target, a.polyline, a.durationMins, a.distanceKm], ['restaurant', 'abc', 10, 2.5]);
            await routes.routeFor({ order, origin: { lat: 22.7101, lng: 75.8101 } });
            assert.equal(calls, 1); // same ~100 m, cached
            const broken = createOrderRoute({ fetchImpl: async () => { throw new Error('down'); }, mapSettings: { getDistanceMatrixApiKey: async () => 'K' }, log: { warn() {} } });
            const b = await broken.routeFor({ order, origin: { lat: 1, lng: 1 } });
            assert.equal(b.polyline, '');
            assert.deepEqual(b.origin, { lat: 1, lng: 1 });
            assert.equal(legOf({ orderStatus: 'reached_drop' }), 'customer');
            assert.equal(legOf({ orderStatus: 'confirmed' }), 'restaurant');
        });
    });

    // ---------------------------------------------------------------------------------------------------- home sections
    describe('home, dining and search sections (public)', () => {
        test('banners: live only, videos go to the header video, linked restaurants are attached, old path works too', async () => {
            const r = await makeRestaurant({ zoneId: zone._id });
            const banner = await ShowcaseItem.create({ section: 'banner', imageUrl: '/b1.jpg', linkedRestaurantIds: [r._id], order: 1 });
            await ShowcaseItem.create({ section: 'banner', imageUrl: '/off.jpg', isActive: false });
            await ShowcaseItem.create({ section: 'banner', imageUrl: '/later.jpg', startDate: new Date(Date.now() + 86_400_000) });
            await ShowcaseItem.create({ section: 'banner', imageUrl: '/clip.mp4' });
            await ShowcaseItem.create({ section: 'banner', imageUrl: '/taxi.jpg', module: 'taxi' });
            const res = await call('GET', '/food/showcase-items/public', { auth: null });
            assert.equal(res.status, 200);
            assert.deepEqual(res.body.data.banners.map((b) => b.imageUrl), ['/b1.jpg']);
            assert.equal(res.body.data.banners[0].linkedRestaurants[0].restaurantName, r.restaurantName);
            assert.deepEqual((await call('GET', '/food/hero-banners/public', { auth: null })).body.data.banners.map((b) => b.id), [String(banner._id)]);
            assert.deepEqual((await call('GET', '/food/showcase-items/public?module=taxi', { auth: null })).body.data.banners.map((b) => b.imageUrl), ['/taxi.jpg']);
            const v = await call('GET', '/food/hero-banners/home-header-video/public', { auth: null });
            assert.equal(v.body.data.video.sourceUrl, '/clip.mp4');
        });

        test('under-250, home promotion (by zone), gourmet (approved restaurants only) and explore icons', async () => {
            await ShowcaseItem.create({ section: 'under-250', imageUrl: '/u.jpg' });
            const otherZone = await FoodZone.create({ name: 'Other', coordinates: sq(10, 11, 10, 11) });
            await ShowcaseItem.create({ section: 'home-promotion', imageUrl: '/here.jpg', zoneId: zone._id });
            await ShowcaseItem.create({ section: 'home-promotion', imageUrl: '/there.jpg', zoneId: otherZone._id });
            await ShowcaseItem.create({ section: 'home-promotion', imageUrl: '/all.jpg' });
            const good = await makeRestaurant(); const pending = await makeRestaurant({ status: 'pending' });
            await ShowcaseItem.create({ section: 'gourmet', restaurantId: good._id, order: 2 });
            await ShowcaseItem.create({ section: 'gourmet', restaurantId: pending._id, order: 1 });
            await ShowcaseItem.create({ section: 'explore-more', label: 'Offers', imageUrl: '/i.png', ctaLink: '/offers' });

            assert.deepEqual((await call('GET', '/food/showcase-items/under-250/public', { auth: null })).body.data.banners.map((b) => b.imageUrl), ['/u.jpg']);
            const promo = (await call('GET', `/food/showcase-items/home-promotion/public?zoneId=${zone._id}`, { auth: null })).body.data.banners.map((b) => b.imageUrl).sort();
            assert.deepEqual(promo, ['/all.jpg', '/here.jpg']);
            const g = (await call('GET', '/food/showcase-items/gourmet/public', { auth: null })).body.data.restaurants;
            assert.deepEqual(g.map((x) => x.id), [String(good._id)]);
            assert.equal(g[0].name, good.restaurantName);
            const icons = (await call('GET', '/food/explore-icons/public', { auth: null })).body.data.items;
            assert.deepEqual([icons[0].label, icons[0].imageUrl, icons[0].link], ['Offers', '/i.png', '/offers']);
        });

        test('landing settings carry the explore heading and the recommended (approved) restaurants', async () => {
            const a = await makeRestaurant(); const gone = await makeRestaurant({ status: 'rejected' });
            await writeConfig('landing_hero', { exploreMoreHeading: 'Try these', recommendedRestaurantIds: [String(a._id), String(gone._id)] });
            const r = await call('GET', '/food/landing/settings/public', { auth: null });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.exploreMoreHeading, 'Try these');
            assert.equal(r.body.data.ninetyNineStoreMaxPrice, 99);
            assert.deepEqual(r.body.data.recommendedRestaurants.map((x) => String(x._id)), [String(a._id)]);
        });

        test('dining: active categories with slugs; restaurants with dining on, by city and category', async () => {
            const cafe = await DiningCategory.create({ name: 'Cafe Corner', nameKey: 'cafe corner', sortOrder: 1 });
            await DiningCategory.create({ name: 'Hidden', nameKey: 'hidden', isActive: false });
            const c = await call('GET', '/food/dining/categories/public', { auth: null });
            assert.equal(c.status, 200);
            assert.deepEqual(c.body.data.map((x) => [x.name, x.slug]), [['Cafe Corner', 'cafe-corner']]);
            const on = await makeRestaurant({ city: 'Indore', diningSettings: { isEnabled: true, maxGuests: 8, categoryIds: [cafe._id], primaryCategoryId: cafe._id } });
            await makeRestaurant({ city: 'Indore', diningSettings: { isEnabled: false } });
            await makeRestaurant({ city: 'Indore', status: 'pending', diningSettings: { isEnabled: true } });
            await makeRestaurant({ city: 'Bhopal', diningSettings: { isEnabled: true } });
            const all = await call('GET', '/food/dining/restaurants/public', { auth: null });
            assert.equal(all.body.data.length, 2);
            const indore = await call('GET', '/food/dining/restaurants/public?city=indore', { auth: null });
            assert.deepEqual(indore.body.data.map((x) => x.id), [String(on._id)]);
            assert.equal(indore.body.data[0].diningSettings.maxGuests, 8);
            assert.equal(indore.body.data[0].diningSettings.diningType, 'cafe-corner');
            assert.equal((await call('GET', '/food/dining/restaurants/public?category=cafe-corner', { auth: null })).body.data.length, 1);
            assert.deepEqual((await call('GET', '/food/dining/restaurants/public?category=unknown', { auth: null })).body.data, []);
            assert.equal((await call('GET', '/food/dining/restaurants/public?city=(.*', { auth: null })).status, 200); // regex input is escaped
        });

        test('search chips: global categories with an orderable dish from an approved restaurant (zone aware)', async () => {
            const r = await makeRestaurant({ zoneId: zone._id });
            const shown = await makeCategory({ name: 'Biryani' });
            const empty = await makeCategory({ name: 'Empty' });
            const priv = await makeCategory({ name: 'House special', restaurantId: r._id });
            const offline = await makeCategory({ name: 'Offline' });
            await makeItem(r._id, { categoryId: shown._id });
            await makeItem(r._id, { categoryId: priv._id });
            await makeItem(r._id, { categoryId: offline._id, isAvailable: false });
            void empty;
            const res = await call('GET', `/food/search/categories/admin?zoneId=${zone._id}`, { auth: null });
            assert.equal(res.status, 200);
            assert.deepEqual(res.body.data.categories.map((c) => c.name), ['Biryani']);
            assert.deepEqual((await call('GET', `/food/search/categories/admin?zoneId=${new mongoose.Types.ObjectId()}`, { auth: null })).body.data.categories, []);
        });
    });
});
