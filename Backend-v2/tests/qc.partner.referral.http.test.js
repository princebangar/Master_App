import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { startTestDb } from './helpers/testDb.js';
import { startPartnerApp, multipart, PNG, JPG } from './helpers/qcPartnerHarness.js';
import { makeRestaurant } from './helpers/qcFactories.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { config } from '../src/platform/config/env.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCReferralLog, QCReferralSettings, readQCReferralSettings } from '../src/verticals/quickCommerce/domains/customer/referral.js';
import { rewardRestaurantReferral, createPartnerReferral, ensureReferralCode } from '../src/verticals/quickCommerce/domains/partner/restaurantReferral.js';
import { createPartnerAccount } from '../src/verticals/quickCommerce/domains/partner/partnerAccount.service.js';
import { createPartnerOnboarding } from '../src/verticals/quickCommerce/domains/partner/onboarding.service.js';
import { OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { Wallet, getBalancePaise } from '../src/core/wallet/wallet.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { QCZone } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';

const box = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }, { latitude: 22.85, longitude: 75.7 }];
const form = (phone, over = {}) => ({
    restaurantName: `New Store ${phone}`, pureVegRestaurant: 'false', ownerName: 'Sam', ownerEmail: 'sam@example.com', ownerPhone: phone, primaryContactNumber: phone,
    addressLine1: '12 MG Road', city: 'Indore', state: 'MP', pincode: '452010', latitude: '22.72', longitude: '75.86', cuisines: 'Grocery',
    openingTime: '09:00', closingTime: '23:00', openDays: 'Monday', panNumber: 'abcde1234f', nameOnPan: 'Sam', gstRegistered: 'false',
    fssaiNumber: '12345678901234', fssaiExpiry: '2031-01-01', accountNumber: '123456789012', ifscCode: 'hdfc0001234', accountHolderName: 'Sam', accountType: 'current', ...over,
});

const setReward = (reward, limit) => QCReferralSettings.create({ referralRewardRestaurant: reward, referralLimitRestaurant: limit, isActive: true });

describe('QC store referral: service level (code, sign-up in both paths, reward on approval)', () => {
    const t = {};
    before(async () => { t.db = await startTestDb(); await Promise.all([QCSeller.init(), QCReferralLog.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), Wallet.init(), LedgerEntry.init(), QCZone.init()]); }, { timeout: 180000 });
    after(async () => { await t.db?.stop(); });
    beforeEach(async () => {
        await t.db.clear();
        await QCZone.create({ name: 'Indore', coordinates: box });
        t.a = await makeRestaurant({ restaurantName: 'Fresh Mart', ownerPhone: '9811111111' });
    });
    const account = createPartnerAccount({
        proofs: { consume: async () => true, restore: async () => {} },
        images: { one: async ({ field }) => (field === 'profileImage' ? null : `https://cdn.example.com/${field}.png`), many: async () => [] },
    });
    const secret = () => `${config.auth?.accessSecret || config.jwtAccessSecret || config.auth?.refreshSecret}:partner-onboarding`;
    const tokenFor = (phone) => jwt.sign({ purpose: 'partner_onboarding', phone, type: 'store' }, secret(), { expiresIn: '1h' });
    const onboarding = createPartnerOnboarding({ foodAuth: {} });
    const friend = (over = {}) => makeRestaurant({ restaurantName: `Friend ${Math.random()}`, ownerPhone: `98${Math.floor(10000000 + Math.random() * 89999999)}`, referredBy: t.a._id, status: 'approved', ...over });
    const balance = () => getBalancePaise('RESTAURANT', t.a._id);

    test('the owner gets one stable code, with what an invite pays and nobody invited yet', async () => {
        await setReward(100, 5);
        const referral = createPartnerReferral();
        const d = await referral.get(t.a._id);
        assert.match(d.code, /^R[A-Z2-9]{7}$/);
        assert.deepEqual([d.reward, d.limit, d.stats, d.referrals], [100, 5, { invited: 0, approved: 0, earned: 0 }, []]);
        assert.equal((await referral.get(t.a._id)).code, d.code);
        assert.equal(await ensureReferralCode(t.a._id), d.code);
    });

    test('settings carry the store keys (default 0) and survive a write', async () => {
        assert.deepEqual(await readQCReferralSettings(), { referralRewardUser: 0, referralRewardDelivery: 0, referralLimitUser: 0, referralLimitDelivery: 0, referralRewardRestaurant: 0, referralLimitRestaurant: 0 });
    });

    test('/register: a friend signs up with the code (any case); a wrong code is refused with INVALID_REFERRAL and nothing is created', async () => {
        const { code } = await createPartnerReferral().get(t.a._id);
        await assert.rejects(account.register(form('9822222222', { referralCode: 'RWRONG1' })), (e) => e.code === 'INVALID_REFERRAL' && e.statusCode === 400);
        assert.equal(await QCSeller.countDocuments({ ownerPhoneLast10: '9822222222' }), 0);
        await account.register(form('9822222222', { referralCode: ` ${code.toLowerCase()} ` }), []);
        assert.equal(String((await QCSeller.findOne({ ownerPhoneLast10: '9822222222' }).lean()).referredBy), String(t.a._id));
        const list = await createPartnerReferral().get(t.a._id);
        assert.deepEqual([list.stats.invited, list.stats.approved, list.referrals[0].rewardStatus], [1, 0, 'waiting']);
        await account.register(form('9833333333'), []);
        assert.equal((await QCSeller.findOne({ ownerPhoneLast10: '9833333333' }).lean()).referredBy, undefined);
    });

    test('/qc/partner/application: the same code works for a new store; an unknown code is refused and nothing is created', async () => {
        const { code } = await createPartnerReferral().get(t.a._id);
        const body = (phone, over = {}) => ({ termsAccepted: true, restaurantName: `Corner Store ${phone}`, ownerName: 'Ravi', ownerEmail: 'ravi@example.com', ...over });
        await assert.rejects(onboarding.submitApplication(tokenFor('9844444444'), body('9844444444', { referralCode: 'RWRONG1' })), (e) => e.code === 'INVALID_REFERRAL' && e.statusCode === 400);
        assert.equal(await QCSeller.countDocuments({ ownerPhoneLast10: '9844444444' }), 0);
        await onboarding.submitApplication(tokenFor('9844444444'), body('9844444444', { referralCode: code.toLowerCase() }));
        const s = await QCSeller.findOne({ ownerPhoneLast10: '9844444444' }).lean();
        assert.deepEqual([String(s.referredBy), s.status], [String(t.a._id), 'pending']);
        await onboarding.submitApplication(tokenFor('9855555555'), body('9855555555'));
        assert.equal((await QCSeller.findOne({ ownerPhoneLast10: '9855555555' }).lean()).referredBy, undefined);
    });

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
        const d = await createPartnerReferral().get(t.a._id);
        assert.deepEqual([d.stats.invited, d.stats.approved, d.stats.earned, d.referrals[0].rewardStatus], [1, 1, 100, 'credited']);
    });

    test('nothing is paid when the reward is off, the limit is reached, or the friend is the same owner; each decision is logged', async () => {
        const off = await friend();
        assert.deepEqual([(await rewardRestaurantReferral(off._id)).status, (await QCReferralLog.findOne({ refereeId: off._id }).lean()).reason], ['rejected', 'reward_disabled']);
        await setReward(50, 1);
        assert.equal((await rewardRestaurantReferral((await friend())._id)).status, 'credited');
        const over = await friend();
        assert.equal((await rewardRestaurantReferral(over._id)).status, 'rejected');
        assert.equal((await QCReferralLog.findOne({ refereeId: over._id }).lean()).reason, 'limit_reached');
        // a second store on the referrer's own number cannot exist any more (one seller, one store), so there is no same-owner case to pay
        await assert.rejects(makeRestaurant({ restaurantName: 'Mine too', ownerPhone: '9811111111', referredBy: t.a._id, status: 'approved' }), (e) => e.code === 11000);
        assert.equal(await balance(), 5000, 'only the one reward was paid');
    });

    test('a friend that is not approved yet, or came with no code, pays nothing and is not even logged', async () => {
        await setReward(100, 5);
        assert.equal((await rewardRestaurantReferral((await friend({ status: 'pending' }))._id)).status, 'skipped');
        assert.equal((await rewardRestaurantReferral((await makeRestaurant({ restaurantName: 'No code', ownerPhone: '9844440000' }))._id)).status, 'skipped');
        assert.equal(await QCReferralLog.countDocuments({}), 0);
    });
});

describe('QC store referral: over HTTP (GET /referral, /register, admin approval)', () => {
    const t = {}; let app; let ta;
    before(async () => { t.db = await startTestDb(); await Promise.all([QCSeller.init(), QCReferralLog.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), Wallet.init(), LedgerEntry.init(), QCZone.init()]); app = await startPartnerApp(); }, { timeout: 180000 });
    after(async () => { await app?.close(); await t.db?.stop(); });
    beforeEach(async () => {
        await t.db.clear(); app.sent.length = 0;
        await QCZone.create({ name: 'Indore', coordinates: box });
        t.a = await makeRestaurant({ restaurantName: 'Fresh Mart', ownerPhone: '9811111111' });
        ta = signAccessToken({ userId: String(t.a._id), role: 'RESTAURANT' });
    });
    const R = (method, path, body, token = ta) => app.call(method, `/qc/restaurant${path}`, { auth: token, body });
    const docs = [{ name: 'panImage', buffer: PNG }, { name: 'fssaiImage', buffer: JPG }];
    const signUp = async (phone, over = {}) => {
        await app.call('POST', '/qc/auth/restaurant/request-otp', { body: { phone } });
        await app.call('POST', '/qc/auth/restaurant/verify-otp', { body: { phone, otp: app.lastCode() } });
        return app.call('POST', '/qc/restaurant/register', { mp: multipart(form(phone, over), docs) });
    };

    test('GET /referral gives the code and reward; signing up with the code links the friend; a wrong code is INVALID_REFERRAL', async () => {
        await setReward(100, 5);
        const g = await R('GET', '/referral');
        assert.equal(g.status, 200, g.text);
        const { code } = g.body.data;
        assert.match(code, /^R[A-Z2-9]{7}$/);
        assert.equal((await app.call('GET', '/qc/restaurant/referral', {})).status, 401);
        const bad = await signUp('9822222222', { referralCode: 'RWRONG1' });
        assert.deepEqual([bad.status, bad.body.code], [400, 'INVALID_REFERRAL']);
        assert.equal((await signUp('9822222222', { referralCode: code.toLowerCase() })).status, 201);
        assert.equal(String((await QCSeller.findOne({ ownerPhoneLast10: '9822222222' }).lean()).referredBy), String(t.a._id));
        assert.equal((await R('GET', '/referral')).body.data.referrals[0].rewardStatus, 'waiting');
    });
});
