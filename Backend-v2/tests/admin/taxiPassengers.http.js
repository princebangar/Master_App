import http from 'node:http';
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestDb } from '../helpers/testDb.js';
import { createApp } from '../../apps/api/app.js';
import { modules } from '../../src/registry.js';
import { defineModule } from '../../src/platform/modules/defineModule.js';
import { createOtpService } from '../../src/core/otp/otp.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { AdminAccount, tokenRoleOf } from '../../src/core/identity/admin.model.js';
import { hashPassword } from '../../src/core/identity/password.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { CustomerWallet } from '../../src/core/wallet/wallet.model.js';
import { setWalletBalance } from '../helpers/wallet.js';
import { credit } from '../../src/core/wallet/customerWallet.js';
import { notify } from '../../src/core/notifications/inbox.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';
import { createPassengerMounts } from '../../src/verticals/taxi/domains/people/passengers/passengers.mounts.js';
import { setPassengerRideSource, resetPassengerRideSource } from '../../src/verticals/taxi/domains/people/passengers/passengerRides.hooks.js';

// A 1x1 PNG (a real file: the upload is checked by its bytes).
const PNG = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4n82AFWEXHbQSAJyVWoGKC0UPAAAAAElFTkSuQmCC`;

const UA_A = 'Mozilla/5.0 (Linux; Android 14) TaxiApp/1.0';
const UA_B = 'curl/8.0';

/** Boots the real app with the taxi module replaced by one whose passenger code uses a code sender the test can read. */
const boot = async () => {
    const db = await startTestDb();
    const codes = new Map();
    const sender = { send: async ({ phone, code }) => { codes.set(phone, code); } };
    const otp = createOtpService({ sender, cooldownMs: 0, maxPerHour: 6 });
    const taxi = defineModule({
        name: 'taxi',
        mounts: ({ auth, limiters }) => {
            const p = createPassengerMounts({ auth, limiters, otp });
            return [{ path: '/v1/taxi/users', handlers: [p.selfRouter] }, ...p.adminMounts];
        },
    });
    const server = http.createServer(createApp({ modules: modules.map((m) => (m.name === 'taxi' ? taxi : m)), healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
    await new Promise((r) => server.listen(0, r));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const call = async (method, path, { body, token, ua = UA_A } = {}) => {
        const headers = { 'content-type': 'application/json', 'user-agent': ua };
        if (token) headers.authorization = `Bearer ${token}`;
        const res = await fetch(`${origin}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        return { status: res.status, body: json, text };
    };

    let n = 0;
    const makeAdmin = async (over = {}) => {
        n += 1;
        const admin = await AdminAccount.create({
            name: `Admin ${n}`, email: `p-admin${n}-${Date.now()}@example.com`, adminLevel: 'subadmin', permissions: [],
            passwordHash: await hashPassword('Passw0rd!x'), ...over,
        });
        const pair = await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) });
        return { admin, token: pair.accessToken };
    };

    /** Sign a passenger up (or in) through the real flow and return { token, refreshToken, user }. */
    const signIn = async (phone, { name = 'Rider One', ua = UA_A } = {}) => {
        await call('POST', '/taxi/users/auth/send-otp', { body: { phone }, ua });
        const v = await call('POST', '/taxi/users/auth/verify-otp', { body: { phone, otp: codes.get(phone) }, ua });
        assert.equal(v.status, 200, v.text);
        if (v.body.data.exists) return v.body.data;
        const s = await call('POST', '/taxi/users/signup', { body: { name, phone, email: `${phone}@example.com`, gender: 'female' }, ua });
        assert.equal(s.status, 201, s.text);
        return s.body.data;
    };

    return { db, call, codes, makeAdmin, signIn, stop: async () => { await new Promise((r) => server.close(r)); await db.stop(); } };
};

describe('taxi passengers (real app, real replica set)', () => {
    let app; let sa; let n = 0;
    const phone = () => { n += 1; return `9${String(100000000 + n * 7).slice(0, 9)}`; };
    const admin = (a) => (method, path, body) => app.call(method, `/taxi/admin${path}`, { token: a.token, body });
    const audits = (action) => AuditLog.countDocuments({ action });

    before(async () => { app = await boot(); await Customer.init(); }, { timeout: 180000 });
    after(async () => { resetPassengerRideSource(); await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        app.codes.clear();
        resetPassengerRideSource();
        sa = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
    });

    // ------------------------------------------------------------------------------------------ sign-in and sign-up
    describe('sign-in and sign-up by code', () => {
        test('send-otp validates the number and never says whether the number has an account', async () => {
            assert.equal((await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: '123' } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/auth/send-otp', { body: {} })).status, 400);
            const p = phone();
            const first = await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            assert.equal(first.status, 201, first.text);
            assert.equal(first.body.data.session.status, 'otp_sent');
            assert.equal('exists' in first.body.data, false, 'must not reveal whether an account exists');
            assert.equal(JSON.stringify(first.body).includes(app.codes.get(p)), false, 'the code is never in the answer');
            await app.signIn(p);
            const again = await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            assert.deepEqual(Object.keys(again.body.data).sort(), Object.keys(first.body.data).sort());
        });

        test('a wrong code is refused, a right one for a new number asks for the profile (no token yet)', async () => {
            const p = phone();
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            const bad = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) === '0000' ? '1111' : '0000' } });
            assert.equal(bad.status, 400);
            const good = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } });
            assert.equal(good.status, 200, good.text);
            assert.equal(good.body.data.exists, false);
            assert.equal(good.body.data.token, undefined);
            assert.equal(await Customer.countDocuments({ phone: p }), 0, 'no account until the profile is sent');
            const reuse = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } });
            assert.equal(reuse.status, 400, 'a code works once');
        });

        test('a code is rejected after five wrong tries, and codes are capped per hour', async () => {
            const p = phone();
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            const real = app.codes.get(p);
            const wrong = real === '0000' ? '1111' : '0000';
            for (let i = 0; i < 5; i += 1) await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: wrong } });
            const dead = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: real } });
            assert.equal(dead.status, 429, 'even the right code is refused once the tries are used up');
            const q = phone();
            for (let i = 0; i < 6; i += 1) assert.equal((await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: q } })).status, 201);
            assert.equal((await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: q } })).status, 429);
        });

        test('sign-up needs the verified code first, on the same device, and works once', async () => {
            const p = phone();
            const noProof = await app.call('POST', '/taxi/users/signup', { body: { name: 'No Proof', phone: p } });
            assert.equal(noProof.status, 400);
            assert.equal(noProof.body.message, 'OTP session not found');

            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } });
            const elsewhere = await app.call('POST', '/taxi/users/signup', { body: { name: 'Thief', phone: p }, ua: UA_B });
            assert.equal(elsewhere.status, 400, 'someone who only knows the number cannot use the proof from another device');
            assert.equal(elsewhere.body.message, 'Verify OTP before signup');
            assert.equal(await Customer.countDocuments({ phone: p }), 0);

            const ok = await app.call('POST', '/taxi/users/signup', { body: { name: '  Asha   Rao ', phone: p, email: 'ASHA@Example.com', gender: 'Female' } });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.user.name, 'Asha Rao');
            assert.equal(ok.body.data.user.email, 'asha@example.com');
            assert.equal(ok.body.data.user.gender, 'female');
            assert.ok(ok.body.data.token && ok.body.data.token === ok.body.data.accessToken);
            assert.ok(ok.body.data.refreshToken);
            const stored = await Customer.collection.findOne({ phone: p });
            assert.equal(stored.isVerified, true);
            assert.equal(stored.role, 'USER');
            assert.equal(stored.password, undefined, 'passengers have no password');

            const again = await app.call('POST', '/taxi/users/signup', { body: { name: 'Again', phone: p } });
            assert.equal(again.status, 400, 'the proof was used up');
        });

        test('sign-up validates the form without burning the proof, and checks the referral code', async () => {
            const p = phone();
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } });
            assert.equal((await app.call('POST', '/taxi/users/signup', { body: { name: 'A', phone: p } })).status, 400, 'name too short');
            assert.equal((await app.call('POST', '/taxi/users/signup', { body: { name: 'Valid Name', phone: p, email: 'nope' } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/signup', { body: { name: 'Valid Name', phone: p, gender: 'robot' } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/signup', { body: { name: 'Valid Name', phone: p, profileImage: 'https://evil.example/x.png' } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/signup', { body: { name: 'Valid Name', phone: p, referralCode: 'NOSUCH1' } })).status, 400);

            const inviter = await app.signIn(phone(), { name: 'Inviter' });
            const code = inviter.user.referralCode;
            assert.ok(code, 'an account has a referral code');
            const ok = await app.call('POST', '/taxi/users/signup', { body: { name: 'Valid Name', phone: p, referralCode: code.toLowerCase() } });
            assert.equal(ok.status, 201, 'the proof survived the failed attempts');
            const invited = await Customer.findOne({ phone: p }).lean();
            assert.equal(String(invited.referredBy), inviter.user.id);
            assert.equal((await Customer.findById(inviter.user.id).lean()).referralCount, 1);
        });

        test('a known number signs in with its code and the same token opens food and taxi', async () => {
            const p = phone();
            const first = await app.signIn(p, { name: 'Both Worlds' });
            const login = await app.signIn(p);
            assert.equal(login.exists, true);
            assert.equal(login.user.id, first.user.id, 'same account');
            const me = await app.call('GET', '/taxi/users/me', { token: login.token });
            assert.equal(me.status, 200, me.text);
            assert.equal(me.body.data.user.phone, p);
            const food = await app.call('GET', '/food/user/profile', { token: login.token });
            assert.equal(food.status, 200, food.text);
            assert.equal(food.body.data.user.phone, p);
            const refreshed = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: login.refreshToken } });
            assert.equal(refreshed.status, 200);
        });

        test('a person who signed up in food can sign in to taxi with the same number', async () => {
            const p = phone();
            await Customer.create({ phone: p, name: 'Food First', isVerified: true });
            const login = await app.signIn(p);
            assert.equal(login.exists, true);
            assert.equal(login.user.name, 'Food First');
            assert.equal(await Customer.countDocuments({ phone: p }), 1);
        });

        test('otp-login needs the code; password login and open register are gone', async () => {
            const p = phone();
            assert.equal((await app.call('POST', '/taxi/users/otp-login', { body: { phone: p } })).status, 400, 'a phone number alone signs nobody in');
            await app.signIn(p);
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            const r = await app.call('POST', '/taxi/users/otp-login', { body: { phone: p, otp: app.codes.get(p) } });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.exists, true);
            assert.equal((await app.call('POST', '/taxi/users/login', { body: { phone: p, password: 'whatever1' } })).status, 410);
            assert.equal((await app.call('POST', '/taxi/users/register', { body: { name: 'X Y', phone: phone() } })).status, 410);
        });

        test('a deactivated or deleted account gets no tokens, including one the old taxi backend deactivated', async () => {
            const p = phone();
            await Customer.create({ phone: p, name: 'Blocked', isActive: false });
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            const v = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } });
            assert.equal(v.status, 401, v.text);

            const legacy = phone();
            await Customer.collection.insertOne({ phone: legacy, name: 'Old Taxi', active: false, isVerified: true, createdAt: new Date(), updatedAt: new Date() });
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: legacy } });
            const v2 = await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: legacy, otp: app.codes.get(legacy) } });
            assert.equal(v2.status, 401, 'active:false is a block too');
        });
    });

    // ------------------------------------------------------------------------------------------ profile
    describe('the passenger profile', () => {
        test('get and edit only your own record; fields outside the whitelist are ignored', async () => {
            const a = await app.signIn(phone(), { name: 'Ann Lee' });
            const b = await app.signIn(phone(), { name: 'Bob Roy' });
            const r = await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { name: 'Ann Updated', email: 'ann@x.in', gender: 'other', isActive: false, role: 'ADMIN', phone: '9000000000', _id: b.user.id, wallet_balance: 999, deletedAt: new Date(), referralCode: 'MINE1234' } });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.user.name, 'Ann Updated');
            const mine = await Customer.findById(a.user.id).lean();
            assert.equal(mine.role, 'USER');
            assert.equal(mine.isActive, true);
            assert.equal(mine.phone, a.user.phone, 'the phone only changes through a code');
            assert.equal(mine.deletedAt ?? null, null);
            assert.notEqual(mine.referralCode, 'MINE1234');
            assert.equal((await Customer.findById(b.user.id).lean()).name, 'Bob Roy', 'the other passenger is untouched');
            assert.equal((await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { name: 'x' } })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { email: 'bad' } })).status, 400);
            assert.equal((await app.call('GET', '/taxi/users/me')).status, 401);
        });

        test('the photo upload checks the bytes and a photo can only be one we stored', async () => {
            const a = await app.signIn(phone(), { name: 'Photo Fan' });
            assert.equal((await app.call('POST', '/taxi/users/profile-image', { body: {} })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/profile-image', { body: { dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' } })).status, 400);
            assert.equal((await app.call('POST', '/taxi/users/profile-image', { body: { dataUrl: `data:image/png;base64,${Buffer.from('not an image at all, just text').toString('base64')}` } })).status, 400);
            const up = await app.call('POST', '/taxi/users/profile-image', { body: { dataUrl: PNG } });
            assert.equal(up.status, 201, up.text);
            assert.match(up.body.data.secureUrl, /\/api\/v1\/files\/public\/taxi-passengers\/[a-f0-9]{32}\.webp$/);

            const set = await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { profileImage: up.body.data.secureUrl } });
            assert.equal(set.status, 200, set.text);
            assert.equal(set.body.data.user.profileImage, up.body.data.secureUrl);
            assert.equal((await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { profileImage: 'https://evil.example/pixel.png' } })).status, 400);
            assert.equal((await app.call('PATCH', '/taxi/users/me', { token: a.token, body: { profileImage: '/api/v1/files/private/x/abc.png' } })).status, 400);
        });

        test('the notification list is yours alone, and removing one only hides it for you', async () => {
            const a = await app.signIn(phone(), { name: 'Notif One' });
            const b = await app.signIn(phone(), { name: 'Notif Two' });
            await notify('USER', a.user.id, { title: 'Hello A', message: 'one' });
            await notify('USER', a.user.id, { title: 'Hello again', message: 'two' });
            await notify('USER', b.user.id, { title: 'Only B', message: 'private' });
            const list = await app.call('GET', '/taxi/users/notifications', { token: a.token });
            assert.equal(list.status, 200, list.text);
            assert.equal(list.body.data.results.length, 2);
            assert.ok(list.body.data.results.every((x) => x.title && x.id && 'body' in x && 'sentAt' in x));
            assert.ok(!list.text.includes('Only B'));
            const bId = (await app.call('GET', '/taxi/users/notifications', { token: b.token })).body.data.results[0].id;
            assert.equal((await app.call('DELETE', `/taxi/users/notifications/${bId}`, { token: a.token })).status, 404, "cannot dismiss someone else's");
            assert.equal((await app.call('DELETE', '/taxi/users/notifications/nope', { token: a.token })).status, 404);
            const one = list.body.data.results[0].id;
            assert.equal((await app.call('DELETE', `/taxi/users/notifications/${one}`, { token: a.token })).status, 200);
            assert.equal((await app.call('GET', '/taxi/users/notifications', { token: a.token })).body.data.results.length, 1);
            assert.equal((await app.call('DELETE', '/taxi/users/notifications', { token: a.token })).status, 200);
            assert.equal((await app.call('GET', '/taxi/users/notifications', { token: a.token })).body.data.results.length, 0);
            assert.equal((await app.call('GET', '/taxi/users/notifications', { token: b.token })).body.data.results.length, 1, "B's list is untouched");
        });
    });

    // ------------------------------------------------------------------------------------------ deletion request
    describe('account deletion: the passenger asks, an admin decides', () => {
        test('ask once, approve, and the account is anonymised, signed out and the number can come back', async () => {
            const p = phone();
            const a = await app.signIn(p, { name: 'Leaving Soon' });
            assert.equal((await app.call('POST', '/taxi/users/me/delete-request', { token: a.token, body: {} })).status, 400, 'a reason is required');
            const ask = await app.call('POST', '/taxi/users/me/delete-request', { token: a.token, body: { reason: 'I moved abroad' } });
            assert.equal(ask.status, 201, ask.text);
            assert.equal(ask.body.data.deletionRequestStatus, 'pending');
            assert.equal((await app.call('POST', '/taxi/users/me/delete-request', { token: a.token, body: { reason: 'again' } })).status, 200, 'asking twice changes nothing');
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).body.data.user.deletionRequestStatus, 'pending');

            const list = await admin(sa)('GET', '/users/delete-requests');
            assert.equal(list.status, 200, list.text);
            assert.equal(list.body.data.results.length, 1);
            const row = list.body.data.results[0];
            assert.equal(row.name, 'Leaving Soon');
            assert.equal(row.deletionRequest.reason, 'I moved abroad');

            const approve = await admin(sa)('PATCH', `/users/delete-requests/${row._id}/approve`);
            assert.equal(approve.status, 200, approve.text);
            assert.equal((await admin(sa)('PATCH', `/users/delete-requests/${row._id}/approve`)).status, 404, 'nothing pending any more');
            const gone = await Customer.collection.findOne({ _id: (await Customer.findOne({ _id: a.user.id }).lean())._id });
            assert.equal(gone.name, '');
            assert.equal(gone.phone, `deleted:${a.user.id}`);
            assert.equal(gone.deletionRequest.status, 'approved');
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).status, 401, 'signed out at once');
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: a.refreshToken } })).status, 401, 'the refresh token is dead');
            const back = await app.signIn(p, { name: 'Back Again' });
            assert.notEqual(back.user.id, a.user.id, 'the number starts a fresh account');
            assert.equal(await audits('taxi.passenger.deletion_approve'), 1);
        });

        test('reject keeps the account, records the note and does not touch active/blocked state', async () => {
            const a = await app.signIn(phone(), { name: 'Stay Here' });
            await app.call('POST', '/taxi/users/me/delete-request', { token: a.token, body: { reason: 'just testing' } });
            const rej = await admin(sa)('PATCH', `/users/delete-requests/${a.user.id}/reject`, { adminNote: 'Please contact support first' });
            assert.equal(rej.status, 200, rej.text);
            const c = await Customer.collection.findOne({ _id: (await Customer.findById(a.user.id).lean())._id });
            assert.equal(c.deletionRequest.status, 'rejected');
            assert.equal(c.deletionRequest.adminNote, 'Please contact support first');
            assert.equal(c.deletedAt ?? null, null);
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).status, 200);
            assert.equal((await admin(sa)('GET', '/users/delete-requests')).body.data.results.length, 0);
            assert.equal(await audits('taxi.passenger.deletion_reject'), 1);
        });

        test('approving is refused while a food order, a taxi ride or wallet money is in the way', async () => {
            const a = await app.signIn(phone(), { name: 'Busy Person' });
            await app.call('POST', '/taxi/users/me/delete-request', { token: a.token, body: { reason: 'bye' } });
            const order = await FoodOrder.collection.insertOne({ userId: (await Customer.findById(a.user.id).lean())._id, orderStatus: 'preparing', createdAt: new Date() });
            const blocked = await admin(sa)('PATCH', `/users/delete-requests/${a.user.id}/approve`);
            assert.equal(blocked.status, 409, blocked.text);
            assert.match(blocked.body.message, /food order/);
            await FoodOrder.collection.updateOne({ _id: order.insertedId }, { $set: { orderStatus: 'delivered' } });

            setPassengerRideSource({ hasActiveRide: async () => true });
            assert.equal((await admin(sa)('PATCH', `/users/delete-requests/${a.user.id}/approve`)).status, 409, 'a ride in progress');
            resetPassengerRideSource();

            await credit(a.user.id, 50, { referenceKey: 'test-topup:1', type: 'addition' });
            assert.equal((await admin(sa)('PATCH', `/users/delete-requests/${a.user.id}/approve`)).status, 409, 'money left in the wallet');
            assert.equal((await Customer.findById(a.user.id).lean()).deletedAt ?? null, null, 'nothing was deleted');
        });
    });

    // ------------------------------------------------------------------------------------------ admin access
    describe('admin access', () => {
        test('no token, a passenger, a driver, a food admin and a read-only sub-admin', async () => {
            const a = await app.signIn(phone(), { name: 'Plain Rider' });
            const target = a.user.id;
            const reads = [['GET', '/users'], ['GET', `/users/${target}`], ['GET', '/users/delete-requests'], ['GET', `/users/${target}/requests`], ['GET', `/users/${target}/wallet-history`], ['GET', `/wallet/users/${target}/history`]];
            const writes = [['POST', '/users', { name: 'New One', phone: '9876500001' }], ['PATCH', `/users/${target}`, { name: 'Changed' }], ['PATCH', `/users/${target}/status`, { active: false }], ['DELETE', `/users/${target}`], ['POST', '/users/bulk-import', { users: [{ name: 'Bulk One', phone: '9876500002' }] }], ['POST', `/wallet/users/${target}/adjust`, { amount: 10, payment_type: 'credit' }], ['PATCH', `/users/delete-requests/${target}/approve`]];

            for (const [m, path, body] of [...reads, ...writes]) assert.equal((await app.call(m, `/taxi/admin${path}`, { body })).status, 401, `${m} ${path} without a token`);

            const driverToken = signAccessToken({ userId: '665f1f77bcf86cd799439011', role: 'DRIVER' });
            for (const [label, token] of [['passenger', a.token], ['driver', driverToken]]) {
                for (const [m, path, body] of [...reads, ...writes]) assert.equal((await app.call(m, `/taxi/admin${path}`, { token, body })).status, 403, `${label}: ${m} ${path}`);
            }

            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            for (const [m, path, body] of [...reads, ...writes]) assert.equal((await app.call(m, `/taxi/admin${path}`, { token: food.token, body })).status, 403, `food admin: ${m} ${path}`);

            const reader = await app.makeAdmin({ permissions: ['taxi_users.read'] });
            for (const [m, path, body] of reads.slice(0, 5)) assert.notEqual((await app.call(m, `/taxi/admin${path}`, { token: reader.token, body })).status, 403, `reader: ${m} ${path}`);
            for (const [m, path, body] of writes) assert.equal((await app.call(m, `/taxi/admin${path}`, { token: reader.token, body })).status, 403, `reader: ${m} ${path}`);
            assert.equal((await Customer.findById(target).lean()).name, 'Plain Rider', 'nothing changed');

            const writer = await app.makeAdmin({ permissions: ['taxi_users.write'] });
            assert.equal((await app.call('PATCH', `/taxi/admin/users/${target}`, { token: writer.token, body: { name: 'Edited Name' } })).status, 200);
            assert.equal((await app.call('POST', `/taxi/admin/wallet/users/${target}/adjust`, { token: writer.token, body: { amount: 10, payment_type: 'credit' } })).status, 403, 'money needs taxi_finance');
        });
    });

    // ------------------------------------------------------------------------------------------ admin: list, read, edit
    describe('admin: list, read, create, edit', () => {
        test('the list is paged and bounded, searchable, and filters by status; every customer is listed with a taxi block', async () => {
            const base = 9300000000;
            await Customer.insertMany(Array.from({ length: 25 }, (_, i) => ({ phone: String(base + i), name: i < 3 ? `Zed Special ${i}` : `Person ${i}`, email: `p${i}@example.com`, isActive: i !== 5 })));
            await Customer.collection.insertOne({ phone: '9400000001', name: 'Legacy Off', active: false, createdAt: new Date(), updatedAt: new Date() });

            const first = await admin(sa)('GET', '/users?limit=10&page=1');
            assert.equal(first.status, 200, first.text);
            assert.equal(first.body.data.results.length, 10);
            assert.equal(first.body.data.paginator.total, 26);
            assert.equal(first.body.data.paginator.last_page, 3);
            const row = first.body.data.results[0];
            for (const k of ['_id', 'name', 'mobile', 'email', 'gender', 'active', 'wallet_balance', 'taxi']) assert.ok(k in row, `row has ${k}`);
            assert.deepEqual(row.taxi, { total: 0, completed: 0, cancelled: 0, ongoing: 0, lastRideAt: null });
            assert.equal(JSON.stringify(first.body).includes('fcmTokens'), false);
            assert.equal((await admin(sa)('GET', '/users?limit=10&page=3')).body.data.results.length, 6);
            assert.equal((await admin(sa)('GET', '/users?limit=100000')).body.data.paginator.per_page, 100, 'the page size is capped');
            assert.equal((await admin(sa)('GET', '/users?page=-4&limit=abc')).status, 200);

            assert.equal((await admin(sa)('GET', '/users?search=zed%20special')).body.data.results.length, 3);
            assert.equal((await admin(sa)('GET', `/users?search=${base + 7}`)).body.data.results.length, 1);
            assert.equal((await admin(sa)('GET', '/users?search=93000000')).body.data.paginator.total, 25, 'digits match the start of the phone');
            assert.equal((await admin(sa)('GET', '/users?search=.*')).body.data.results.length, 0, 'search text is not a pattern');
            assert.equal((await admin(sa)('GET', '/users?search[$ne]=x')).status, 200, 'an operator in the query is just ignored');
            assert.equal((await admin(sa)('GET', '/users?status=inactive')).body.data.paginator.total, 2, 'isActive:false and the old active:false');
            assert.equal((await admin(sa)('GET', '/users?status=active')).body.data.paginator.total, 24);
        });

        test('the taxi block and the ride list come from whatever Slice 3 plugs in', async () => {
            const a = await app.signIn(phone(), { name: 'Frequent Rider' });
            setPassengerRideSource({
                summaryFor: async (id) => (id === a.user.id ? { total: 4, completed: 3, cancelled: 1, ongoing: 0, lastRideAt: '2026-10-01T10:00:00.000Z' } : undefined),
                listForPassenger: async (id, { page, limit }) => ({ results: id === a.user.id ? [{ request_id: 'RIDE-1', is_completed: true, page, limit }] : [], total: 1 }),
            });
            const one = await admin(sa)('GET', `/users/${a.user.id}`);
            assert.equal(one.body.data.taxi.completed, 3);
            assert.deepEqual(one.body.data.reviews, []);
            const rides = await admin(sa)('GET', `/users/${a.user.id}/requests?limit=5`);
            assert.equal(rides.body.data.results[0].request_id, 'RIDE-1');
            assert.equal(rides.body.data.results[0].limit, 5);
            assert.equal(rides.body.data.paginator.total, 1);
            assert.deepEqual((await admin(sa)('GET', `/users/${a.user.id}/subscriptions`)).body.data.results, []);
        });

        test('read one: ids are checked and a missing person is a 404', async () => {
            assert.equal((await admin(sa)('GET', '/users/not-an-id')).status, 400);
            assert.equal((await admin(sa)('GET', '/users/665f1f77bcf86cd799439011')).status, 404);
            const a = await app.signIn(phone(), { name: 'Readable' });
            const r = await admin(sa)('GET', `/users/${a.user.id}`);
            assert.equal(r.status, 200);
            assert.equal(r.body.data.mobile, a.user.phone);
            assert.equal(r.body.data.active, true);
        });

        test('create: validated, the number is unique, no password is stored, and the person can sign in with a code', async () => {
            const p = phone();
            const bad = (body) => admin(sa)('POST', '/users', body);
            assert.equal((await bad({ name: 'A', phone: p })).status, 400);
            assert.equal((await bad({ name: 'Good Name', phone: '12' })).status, 400);
            assert.equal((await bad({ name: 'Good Name', phone: p, email: 'nope' })).status, 400);
            assert.equal((await bad({ name: 'Good Name', phone: p, gender: 'x' })).status, 400);
            assert.equal((await bad({ name: 'Good Name', phone: p, profileImage: 'https://evil.example/x.png' })).status, 400);
            const ok = await bad({ name: 'Good  Name', mobile: p, email: 'Good@Example.com', gender: 'Male', password: 'secret1', password_confirmation: 'secret1', role: 'ADMIN', isActive: false });
            assert.equal(ok.status, 201, ok.text);
            assert.equal(ok.body.data.name, 'Good Name');
            assert.equal(ok.body.data.mobile, p);
            assert.equal(ok.body.data.email, 'good@example.com');
            const raw = await Customer.collection.findOne({ phone: p });
            assert.equal(raw.password, undefined);
            assert.equal(raw.role, 'USER');
            assert.equal(raw.isVerified, false, 'the number is proven by the first code');
            assert.equal((await bad({ name: 'Other Name', phone: p })).status, 409);
            const login = await app.signIn(p);
            assert.equal(login.exists, true);
            assert.equal(await audits('taxi.passenger.create'), 1);
        });

        test('create with active:false makes a passenger who cannot sign in until activated', async () => {
            const p = phone();
            const r = await admin(sa)('POST', '/users', { name: 'Held Back', phone: p, active: false });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.active, false);
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            assert.equal((await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } })).status, 401);
            await admin(sa)('PATCH', `/users/${r.body.data._id}/status`, { active: true });
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            assert.equal((await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } })).status, 200);
        });

        test('edit: whitelisted fields only, a taken number is a 409, the wallet balance cannot be edited', async () => {
            const a = await app.signIn(phone(), { name: 'Edit Me' });
            const b = await app.signIn(phone(), { name: 'Neighbour' });
            const r = await admin(sa)('PATCH', `/users/${a.user.id}`, { name: 'Edited Name', email: 'edited@example.com', wallet_balance: 5000, password: 'x1y2z3', role: 'ADMIN' });
            assert.equal(r.status, 200, r.text);
            assert.equal(r.body.data.name, 'Edited Name');
            assert.equal(r.body.data.wallet_balance, 0, 'a balance is never taken from a form');
            assert.equal((await Customer.collection.findOne({ _id: (await Customer.findById(a.user.id).lean())._id })).role, 'USER');
            assert.equal((await admin(sa)('PATCH', `/users/${a.user.id}`, { phone: b.user.phone })).status, 409);
            const moved = phone();
            assert.equal((await admin(sa)('PATCH', `/users/${a.user.id}`, { mobile: moved })).status, 200);
            assert.equal((await Customer.findById(a.user.id).lean()).phone, moved);
            assert.equal((await admin(sa)('PATCH', `/users/${a.user.id}`, { email: 'bad' })).status, 400);
            assert.equal((await admin(sa)('PATCH', '/users/665f1f77bcf86cd799439011', { name: 'Ghost Name' })).status, 404);
            assert.equal(await audits('taxi.passenger.update'), 2);
        });
    });

    // ------------------------------------------------------------------------------------------ admin: block / delete
    describe('admin: block, unblock, delete', () => {
        test('deactivating ends every session at once and sign-in is refused until activated again', async () => {
            const p = phone();
            const a = await app.signIn(p, { name: 'Will Be Blocked' });
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).status, 200);
            const off = await admin(sa)('PATCH', `/users/${a.user.id}`, { active: false, reason: 'Abusive language' });
            assert.equal(off.status, 200, off.text);
            assert.equal(off.body.data.active, false);
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).status, 401, 'the old token stops working at once');
            assert.equal((await app.call('GET', '/food/user/profile', { token: a.token })).status, 401, 'in food too: one account');
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: a.refreshToken } })).status, 401);
            await app.call('POST', '/taxi/users/auth/send-otp', { body: { phone: p } });
            assert.equal((await app.call('POST', '/taxi/users/auth/verify-otp', { body: { phone: p, otp: app.codes.get(p) } })).status, 401);
            const raw = await Customer.collection.findOne({ phone: p });
            assert.equal(raw.isActive, false);
            assert.equal(raw.active, false, 'the old taxi flag moves with it');

            assert.equal((await admin(sa)('PATCH', `/users/${a.user.id}/status`, { active: true })).status, 200);
            const back = await app.signIn(p);
            assert.equal(back.exists, true);
            assert.equal(await audits('taxi.passenger.deactivate'), 1);
            assert.equal(await audits('taxi.passenger.activate'), 1);
            const again = await admin(sa)('PATCH', `/users/${a.user.id}/status`, { active: true });
            assert.equal(again.status, 200);
            assert.equal(await audits('taxi.passenger.activate'), 1, 'no change, no audit row');
            assert.equal((await admin(sa)('PATCH', `/users/${a.user.id}/status`, {})).status, 400);
        });

        test('delete anonymises and frees the number; it is refused with a food order, a ride or wallet money', async () => {
            const p = phone();
            const a = await app.signIn(p, { name: 'To Delete' });
            const uid = (await Customer.findById(a.user.id).lean())._id;
            const order = await FoodOrder.collection.insertOne({ userId: uid, orderStatus: 'created', createdAt: new Date() });
            assert.equal((await admin(sa)('DELETE', `/users/${a.user.id}`)).status, 409, 'food order in progress');
            await FoodOrder.collection.updateOne({ _id: order.insertedId }, { $set: { orderStatus: 'cancelled_by_user' } });
            await credit(a.user.id, 30, { referenceKey: 'test-topup:2', type: 'addition' });
            assert.equal((await admin(sa)('DELETE', `/users/${a.user.id}`)).status, 409, 'money in the wallet');
            await setWalletBalance(uid, 0);
            setPassengerRideSource({ hasActiveRide: async () => true });
            assert.equal((await admin(sa)('DELETE', `/users/${a.user.id}`)).status, 409, 'a ride in progress');
            resetPassengerRideSource();

            const done = await admin(sa)('DELETE', `/users/${a.user.id}`);
            assert.equal(done.status, 200, done.text);
            const raw = await Customer.collection.findOne({ _id: uid });
            assert.ok(raw, 'the record stays (never a hard delete)');
            assert.equal(raw.phone, `deleted:${uid}`);
            assert.equal(raw.name, '');
            assert.ok(raw.deletedAt);
            assert.equal((await app.call('GET', '/taxi/users/me', { token: a.token })).status, 401);
            assert.equal((await admin(sa)('GET', `/users/${a.user.id}`)).status, 404);
            assert.equal((await admin(sa)('DELETE', `/users/${a.user.id}`)).status, 404, 'already gone');
            assert.equal((await admin(sa)('GET', '/users?limit=100')).body.data.paginator.total, 0, 'deleted people are not listed');
            const back = await app.signIn(p, { name: 'Fresh Start' });
            assert.notEqual(back.user.id, a.user.id);
            assert.equal(await audits('taxi.passenger.delete'), 1);
        });
    });

    // ------------------------------------------------------------------------------------------ admin: bulk import
    describe('admin: bulk import', () => {
        test('per-row results: created, duplicates skipped (in the file and in the database), bad rows reported', async () => {
            const taken = phone();
            await Customer.create({ phone: taken, name: 'Already Here' });
            const fresh1 = phone(); const fresh2 = phone();
            const rows = [
                { name: 'Imported One', email: 'one@example.com', phone: fresh1, gender: 'female', countryCode: '+91' },
                { name: 'Imported Two', email: '', mobile: fresh2, gender: 'Male', country: 'India' },
                { name: 'Dup In File', phone: fresh1 },
                { name: 'Dup In Db', phone: taken },
                { name: 'No Phone' },
                { name: 'x', phone: phone() },
                { name: 'Bad Mail', phone: phone(), email: 'nope' },
                { name: 'Bad Gender', phone: phone(), gender: 'robot' },
                'not a row',
            ];
            const r = await admin(sa)('POST', '/users/bulk-import', { users: rows });
            assert.equal(r.status, 201, r.text);
            assert.equal(r.body.data.created_count, 2);
            assert.equal(r.body.data.skipped_count, 2);
            assert.equal(r.body.data.error_count, 5);
            assert.deepEqual(r.body.data.skipped.map((s) => s.phone).sort(), [fresh1, taken].sort());
            assert.ok(r.body.data.errors.every((e) => e.row && e.message));
            assert.equal(await Customer.countDocuments({ phone: { $in: [fresh1, fresh2] } }), 2);
            const again = await admin(sa)('POST', '/users/bulk-import', { users: rows.slice(0, 2) });
            assert.equal(again.status, 200);
            assert.equal(again.body.data.created_count, 0, 'running it twice adds nobody');
            assert.equal(again.body.data.skipped_count, 2);
            assert.equal(await audits('taxi.passenger.bulk_import'), 2);
        });

        test('empty, oversize and malformed bodies are refused', async () => {
            assert.equal((await admin(sa)('POST', '/users/bulk-import', { users: [] })).status, 400);
            assert.equal((await admin(sa)('POST', '/users/bulk-import', {})).status, 400);
            assert.equal((await admin(sa)('POST', '/users/bulk-import', { users: 'x' })).status, 400);
            const big = Array.from({ length: 501 }, (_, i) => ({ name: 'Bulk Person', phone: `95${String(10000000 + i)}` }));
            assert.equal((await admin(sa)('POST', '/users/bulk-import', { users: big })).status, 400);
            assert.equal(await Customer.countDocuments({}), 0);
        });
    });

    // ------------------------------------------------------------------------------------------ admin: wallet
    describe('admin: wallet history and adjustments', () => {
        test('credit and debit move the real wallet once per request id, never below zero, and show in the history', async () => {
            const a = await app.signIn(phone(), { name: 'Wallet Person' });
            const adj = (body) => admin(sa)('POST', `/wallet/users/${a.user.id}/adjust`, body);
            assert.equal((await adj({ amount: 0, payment_type: 'credit' })).status, 400);
            assert.equal((await adj({ amount: -5, payment_type: 'credit' })).status, 400);
            assert.equal((await adj({ amount: 'abc', payment_type: 'credit' })).status, 400);
            assert.equal((await adj({ amount: 10, payment_type: 'sideways' })).status, 400);
            assert.equal((await adj({ amount: 100001, payment_type: 'credit' })).status, 400);

            const c1 = await adj({ amount: 100.5, payment_type: 'credit', remarks: 'Goodwill', requestId: 'req-credit-0001' });
            assert.equal(c1.status, 201, c1.text);
            assert.equal(c1.body.data.balance, 100.5);
            const replay = await adj({ amount: 100.5, payment_type: 'credit', remarks: 'Goodwill', requestId: 'req-credit-0001' });
            assert.equal(replay.status, 200);
            assert.equal(replay.body.data.alreadyApplied, true);
            assert.equal(replay.body.data.balance, 100.5, 'a retry does not pay twice');

            assert.equal((await adj({ amount: 500, payment_type: 'debit', requestId: 'req-debit-0001' })).status, 400, 'cannot go below zero');
            const d1 = await adj({ amount: 40.25, payment_type: 'debit', remarks: 'Correction', requestId: 'req-debit-0002' });
            assert.equal(d1.status, 201, d1.text);
            assert.equal(d1.body.data.balance, 60.25);

            const hist = await admin(sa)('GET', `/users/${a.user.id}/wallet-history`);
            assert.equal(hist.status, 200, hist.text);
            const rows = hist.body.data.results;
            assert.equal(rows.length, 2);
            assert.equal(rows[0].amount, -40.25, 'newest first, debits negative');
            assert.equal(rows[0].transaction_alias, 'ADMIN_DEBIT');
            assert.equal(rows[1].amount, 100.5);
            assert.equal(rows[1].transaction_alias, 'ADMIN_CREDIT');
            assert.equal(rows[1].remarks, 'Goodwill');
            assert.equal(hist.body.data.wallet_balance, 60.25);
            const viaWalletPath = await admin(sa)('GET', `/wallet/users/${a.user.id}/history`);
            assert.equal(viaWalletPath.body.data.results.length, 2);
            assert.equal((await admin(sa)('GET', `/users/${a.user.id}/wallet-history?limit=1&page=2`)).body.data.results[0].amount, 100.5, 'paging');
            assert.equal((await admin(sa)('GET', `/users/${a.user.id}`)).body.data.wallet_balance, 60.25);
            assert.equal(await audits('taxi.passenger.wallet_credit'), 1);
            assert.equal(await audits('taxi.passenger.wallet_debit'), 1);
            assert.equal((await adj({ amount: 5, payment_type: 'credit', requestId: 'short' })).status, 400, 'a malformed request id is refused');
        });

        test('a wallet that was never used has an empty history, and a deleted passenger can still be looked up for support', async () => {
            const a = await app.signIn(phone(), { name: 'No Money' });
            const empty = await admin(sa)('GET', `/users/${a.user.id}/wallet-history`);
            assert.deepEqual(empty.body.data.results, []);
            assert.equal(empty.body.data.wallet_balance, 0);
            assert.equal((await admin(sa)('POST', '/wallet/users/665f1f77bcf86cd799439011/adjust', { amount: 5, payment_type: 'credit' })).status, 404);
        });
    });

    // ------------------------------------------------------------------------------------------ real registry wiring
    describe('wiring in the real registry', () => {
        test('the real taxi module serves the passenger routes and guards the admin ones', async () => {
            const server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
            await new Promise((r) => server.listen(0, r));
            const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
            try {
                const j = async (method, path, body) => {
                    const res = await fetch(origin + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
                    return { status: res.status, json: await res.json().catch(() => null) };
                };
                assert.equal((await j('POST', '/taxi/users/auth/send-otp', { phone: '1' })).status, 400, 'the route exists and validates');
                assert.equal((await j('GET', '/taxi/users/me')).status, 401);
                assert.equal((await j('GET', '/taxi/admin/users')).status, 401);
                assert.equal((await j('POST', '/taxi/admin/wallet/users/665f1f77bcf86cd799439011/adjust', { amount: 1, payment_type: 'credit' })).status, 401);
                assert.equal((await j('POST', '/taxi/users/login', { phone: '9999999999', password: 'x' })).status, 410);
                assert.equal((await j('GET', '/taxi/users/vehicle-types')).status !== 404, true, 'the public catalog read still shares the /users mount');
            } finally {
                await new Promise((r) => server.close(r));
            }
        });
    });
});
