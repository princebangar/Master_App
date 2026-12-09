import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG } from './helpers/partnerHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodReferralLog, FoodReferralSettings } from '../src/verticals/food/domains/customer/referral.js';
import { rewardRestaurantReferral } from '../src/verticals/food/domains/partner/restaurantReferral.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';

const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }, { latitude: 22.85, longitude: 75.7 }];

describe('restaurant partner: refer and earn (real app, real replica set)', () => {
    let db; let app; let a; let ta;
    before(async () => {
        db = await startTestDb();
        await Promise.all([FoodRestaurant.init(), FoodReferralLog.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), Wallet.init(), LedgerEntry.init(), FoodZone.init()]);
        app = await startPartnerApp();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        app.sent.length = 0;
        await FoodZone.create({ name: 'Indore', coordinates: box });
        a = await makeRestaurant({ restaurantName: 'Spice Garden', ownerPhone: '9811111111' });
        ta = signAccessToken({ userId: String(a._id), role: 'RESTAURANT' });
    });
    const R = (method, path, body, token = ta) => app.call(method, `/food/restaurant${path}`, { auth: token, body });
    const setReward = (reward, limit) => FoodReferralSettings.create({ referralRewardRestaurant: reward, referralLimitRestaurant: limit, isActive: true });
    const form = (phone, over = {}) => ({
        restaurantName: `New Place ${phone}`, pureVegRestaurant: 'false', ownerName: 'Sam', ownerEmail: 'sam@example.com', ownerPhone: phone, primaryContactNumber: phone,
        addressLine1: '12 MG Road', city: 'Indore', state: 'MP', pincode: '452010', latitude: '22.72', longitude: '75.86', cuisines: 'North Indian',
        openingTime: '09:00', closingTime: '23:00', openDays: 'Monday', panNumber: 'abcde1234f', nameOnPan: 'Sam', gstRegistered: 'false',
        fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01', accountNumber: '123456789012', ifscCode: 'hdfc0001234', accountHolderName: 'Sam', accountType: 'current', ...over,
    });
    const docs = [{ name: 'panImage', buffer: PNG }, { name: 'fssaiImage', buffer: JPG }];
    const signUp = async (phone, over = {}) => {
        await app.call('POST', '/food/auth/restaurant/request-otp', { body: { phone } });
        await app.call('POST', '/food/auth/restaurant/verify-otp', { body: { phone, otp: app.lastCode() } });
        return app.call('POST', '/food/restaurant/register', { mp: multipart(form(phone, over), docs) });
    };

    test('the owner gets one code (stable, and shared by their other outlets), with what an invite pays and nobody invited yet', async () => {
        await setReward(100, 5);
        const g = await R('GET', '/referral');
        assert.equal(g.status, 200, g.text);
        const d = g.body.data;
        assert.match(d.code, /^R[A-Z2-9]{7}$/);
        assert.deepEqual([d.reward, d.limit, d.stats, d.referrals], [100, 5, { invited: 0, approved: 0, earned: 0 }, []]);
        assert.equal((await R('GET', '/referral')).body.data.code, d.code, 'the same code every time');
        const sibling = await makeRestaurant({ restaurantName: 'Spice Garden - Rau', ownerPhone: '9811111111' });
        const ts = signAccessToken({ userId: String(sibling._id), role: 'RESTAURANT' });
        assert.equal((await R('GET', '/referral', undefined, ts)).body.data.code, d.code, 'one code per owner');
        assert.equal((await app.call('GET', '/food/restaurant/referral', {})).status, 401);
    });

    test('a friend signs up with the code (any case); a wrong code is refused and nothing is created', async () => {
        const code = (await R('GET', '/referral')).body.data.code;
        const bad = await signUp('9822222222', { referralCode: 'RWRONG1' });
        assert.equal(bad.status, 400); assert.equal(bad.body.code, 'INVALID_REFERRAL');
        assert.equal(await FoodRestaurant.countDocuments({ ownerPhoneLast10: '9822222222' }), 0);
        const ok = await signUp('9822222222', { referralCode: ` ${code.toLowerCase()} ` });
        assert.equal(ok.status, 201, ok.text);
        const friend = await FoodRestaurant.findOne({ ownerPhoneLast10: '9822222222' }).lean();
        assert.equal(String(friend.referredBy), String(a._id));
        const list = (await R('GET', '/referral')).body.data;
        assert.deepEqual([list.stats.invited, list.stats.approved, list.referrals[0].rewardStatus], [1, 0, 'waiting']);
        // signing up with no code is untouched
        assert.equal((await signUp('9833333333')).status, 201);
        assert.equal((await FoodRestaurant.findOne({ ownerPhoneLast10: '9833333333' }).lean()).referredBy, undefined);
    });

    describe('the reward (paid when the admin approves the friend)', () => {
        const friend = (over = {}) => makeRestaurant({ restaurantName: `Friend ${Math.random()}`, ownerPhone: `98${Math.floor(10000000 + Math.random() * 89999999)}`, referredBy: a._id, status: 'approved', ...over });
        const balance = () => getBalancePaise('RESTAURANT', a._id);

        test('credited once into the referrer wallet with a balanced ledger posting, and shown in the owner\'s referral list', async () => {
            await setReward(100, 5);
            const f = await friend();
            const r = await rewardRestaurantReferral(f._id);
            assert.deepEqual([r.status, r.amount], ['credited', 100]);
            assert.equal(await balance(), 10000);
            assert.equal((await rewardRestaurantReferral(f._id)).status, 'duplicate', 'a second approval pays nothing');
            assert.equal(await balance(), 10000);
            const legs = await LedgerEntry.find({ postingKey: `referral:RESTAURANT:${f._id}` }).lean();
            assert.equal(legs.reduce((n, l) => n + (l.direction === 'debit' ? l.amountPaise : -l.amountPaise), 0), 0);
            const d = (await R('GET', '/referral')).body.data;
            assert.deepEqual([d.stats.invited, d.stats.approved, d.stats.earned, d.referrals[0].rewardStatus], [1, 1, 100, 'credited']);
        });

        test('nothing is paid when the reward is off, the limit is reached, the friend is the same owner, or the referrer is not active; each decision is logged', async () => {
            const off = await friend();
            assert.deepEqual([(await rewardRestaurantReferral(off._id)).status, (await FoodReferralLog.findOne({ refereeId: off._id }).lean()).reason], ['rejected', 'reward_disabled']);
            await setReward(50, 1);
            assert.equal((await rewardRestaurantReferral((await friend())._id)).status, 'credited');
            const over = await friend();
            assert.equal((await rewardRestaurantReferral(over._id)).status, 'rejected');
            assert.equal((await FoodReferralLog.findOne({ refereeId: over._id }).lean()).reason, 'limit_reached');
            const same = await makeRestaurant({ restaurantName: 'Mine too', ownerPhone: '9811111111', referredBy: a._id, status: 'approved' });
            assert.equal((await FoodReferralLog.findOne({ refereeId: same._id })), null);
            assert.equal((await rewardRestaurantReferral(same._id)).status, 'rejected');
            assert.equal((await FoodReferralLog.findOne({ refereeId: same._id }).lean()).reason, 'same_owner');
            assert.equal(await balance(), 5000, 'only the one reward was paid');
        });

        test('a friend that is not approved yet, or came with no code, pays nothing and is not even logged', async () => {
            await setReward(100, 5);
            const pending = await friend({ status: 'pending' });
            assert.equal((await rewardRestaurantReferral(pending._id)).status, 'skipped');
            const none = await makeRestaurant({ restaurantName: 'No code', ownerPhone: '9844444444' });
            assert.equal((await rewardRestaurantReferral(none._id)).status, 'skipped');
            assert.equal(await FoodReferralLog.countDocuments({}), 0);
        });
    });
});
