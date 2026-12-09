import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { makeGateway, multipart, PNG, PDF } from './helpers/partnerHarness.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { createFoodModule } from '../src/verticals/food/food.module.js';
import { createOtpService, defaultSender, OtpChallenge, PhoneProof } from '../src/core/otp/otp.js';
import { AuthSession } from '../src/core/auth/sessions.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { CustomerWallet } from '../src/core/wallet/wallet.model.js';
import { walletBalance, setWalletBalance, walletOf as readWallet, fundedWallets, hasWallet } from './helpers/wallet.js';
import { WalletTopup } from '../src/core/wallet/walletTopup.js';
import { LedgerEntry } from '../src/core/ledger/ledger.js';
import { FoodOrder } from '../src/engines/commerce/orders/order.model.js';
import { config } from '../src/platform/config/env.js';

const PHONE = '9300000001';
const OTHER = '9300000002';

/** The real app, a fake gateway, and a one-time-code service that records the codes it "sends". */
const boot = async ({ otpOpts = {}, cfg = {}, gateway = makeGateway() } = {}) => {
    const sent = [];
    const otpConfig = { ...config, otp: {}, ...cfg };
    const otp = createOtpService({ sender: { send: async (m) => { sent.push(m); } }, config: otpConfig, cooldownMs: 0, maxPerHour: 1000, ...otpOpts });
    const mods = modules.map((m) => (m.name === 'food' ? createFoodModule({ gateway, otp }) : m));
    const server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
    await new Promise((r) => server.listen(0, r));
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;
    const call = async (method, path, { body, token, mp, raw, headers = {} } = {}) => {
        const h = { ...headers };
        if (token) h.authorization = `Bearer ${token}`;
        let payload;
        if (mp) { h['content-type'] = mp.contentType; payload = mp.body; } else if (raw !== undefined) { h['content-type'] = 'application/json'; payload = raw; } else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
        const res = await fetch(`${root}${path}`, { method, headers: h, body: payload });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        return { status: res.status, body: json, data: json?.data, text };
    };
    return { call, sent, gateway, lastCode: () => sent.at(-1)?.code, close: () => new Promise((r) => server.close(r)) };
};

describe('customer sign-in, profile and wallet (real app, real replica set)', () => {
    let db; let app;
    before(async () => {
        db = await startTestDb();
        await Promise.all([Customer.init(), OtpChallenge.init(), PhoneProof.init(), AuthSession.init(), CustomerWallet.init(), WalletTopup.init(), LedgerEntry.init()]);
        app = await boot();
    }, { timeout: 180000 });
    after(async () => { await app?.close(); await db?.stop(); });
    beforeEach(async () => { await db.clear(); app.sent.length = 0; app.gateway.payments.clear(); });

    const login = async (phone = PHONE, extra = {}) => {
        const req = await app.call('POST', '/food/auth/user/request-otp', { body: { phone } });
        assert.equal(req.status, 200, req.text);
        return app.call('POST', '/food/auth/user/verify-otp', { body: { phone, otp: app.lastCode(), ...extra } });
    };
    const signedIn = async (phone = PHONE, extra = {}) => { const r = await login(phone, extra); assert.equal(r.status, 200, r.text); return r.data; };

    describe('request and verify the code (sign-up on first login)', () => {
        test('first login creates the account and says the name is still needed; the second login finds it', async () => {
            const first = await login();
            assert.equal(first.status, 200);
            const d = first.data;
            assert.ok(d.accessToken && d.refreshToken);
            assert.equal(d.isNewUser, true);
            assert.equal(d.needsNamePrompt, true);
            assert.equal(d.user.phone, PHONE);
            assert.equal(d.user.role, 'USER');
            assert.ok(d.user.id && d.user._id);
            assert.ok(!('fcmTokens' in d.user) && !('addresses' in d.user));
            assert.equal(await Customer.countDocuments({}), 1);

            const second = await login();
            assert.equal(second.data.isNewUser, false);
            assert.equal(second.data.user.id, d.user.id);
            assert.equal(await Customer.countDocuments({}), 1);
        });

        test('the same person written +91 / with spaces is one account', async () => {
            const a = await signedIn('+91 93000-00001');
            const b = await signedIn('09300000001'.slice(1));
            assert.equal(a.user.id, b.user.id);
        });

        test('a name given at verify is kept (cleaned); an existing name is not overwritten by a later login', async () => {
            const d = await signedIn(PHONE, { name: '  Asha   <b>Rao</b> ' });
            assert.equal(d.needsNamePrompt, false);
            assert.ok(!/[<>]/.test(d.user.name));
            const again = await signedIn(PHONE, { name: 'Someone Else' });
            assert.equal(again.user.name, d.user.name);
        });

        test('asking for a code never reveals whether the number has an account', async () => {
            const unknown = await app.call('POST', '/food/auth/user/request-otp', { body: { phone: '9000000000' } });
            await login();
            const known = await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            assert.equal(unknown.status, 200);
            assert.deepEqual(Object.keys(unknown.data).sort(), Object.keys(known.data).sort());
        });

        test('the shared login screen paths work the same way', async () => {
            const req = await app.call('POST', '/auth/unified/request-otp', { body: { phone: PHONE } });
            assert.equal(req.status, 200);
            const ver = await app.call('POST', '/auth/unified/verify-otp', { body: { phone: PHONE, otp: app.lastCode(), fcmToken: 'tok-'.padEnd(30, 'x'), platform: 'mobile' } });
            assert.equal(ver.status, 200);
            assert.ok(ver.data.accessToken);
            assert.deepEqual((await Customer.findOne({ phone: PHONE }).lean()).fcmTokenMobile, ['tok-'.padEnd(30, 'x')]);
        });

        test('the old /food/auth/unified spelling of the shared login works too', async () => {
            assert.equal((await app.call('POST', '/food/auth/unified/request-otp', { body: { phone: PHONE } })).status, 200);
            const ver = await app.call('POST', '/food/auth/unified/verify-otp', { body: { phone: PHONE, otp: app.lastCode() } });
            assert.equal(ver.status, 200);
            assert.ok(ver.data.accessToken);
        });

        test('a code works once: replaying it, or a newer request, kills the old one', async () => {
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const code = app.lastCode();
            assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: code } })).status, 200);
            const replay = await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: code } });
            assert.equal(replay.status, 400);
            assert.equal(await AuthSession.countDocuments({}), 1);

            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const old = app.lastCode();
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            if (app.lastCode() !== old) assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: old } })).status, 400);
        });

        test('two simultaneous correct submissions: exactly one wins, one account', async () => {
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const code = app.lastCode();
            const rs = await Promise.all(Array.from({ length: 6 }, () => app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: code } })));
            assert.equal(rs.filter((r) => r.status === 200).length, 1);
            assert.equal(await Customer.countDocuments({}), 1);
        });

        test('a code for one number does not open another', async () => {
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const r = await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: OTHER, otp: app.lastCode() } });
            assert.equal(r.status, 400);
            assert.equal(await Customer.countDocuments({}), 0);
        });

        test('hostile input is a 400 and creates nothing', async () => {
            for (const phone of ['', 'abc', '123', null, { $ne: 1 }, ['9300000001'], 'x'.repeat(5000), '93000000019300000001930000000193']) {
                const r = await app.call('POST', '/food/auth/user/request-otp', { body: { phone } });
                assert.equal(r.status, 400, JSON.stringify(phone)?.slice(0, 40));
            }
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const code = app.lastCode();
            for (const otp of [undefined, null, '', 'abcd', '12', '1234567', { $gt: '' }, [code], [...code], { toString: 'x' }, `${code}'; drop`]) {
                const r = await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp } });
                assert.ok([400, 429].includes(r.status), `${JSON.stringify(otp)} -> ${r.status}`);
            }
            assert.equal(await Customer.countDocuments({}), 0);
            assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { raw: '{"phone": ' })).status, 400);
            assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { body: [1, 2] })).status, 400);
            assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: code, name: { $ne: 1 }, ref: { $ne: 1 }, fcmToken: { a: 1 } } })).status, 200);
        });

        test('a hostile referral code is ignored, a real one is recorded', async () => {
            const inviter = await signedIn(OTHER);
            const code = (await Customer.findById(inviter.user.id).lean()).referralCode;
            assert.ok(code);
            const d = await signedIn(PHONE, { ref: code });
            assert.equal(String((await Customer.findById(d.user.id).lean()).referredBy), inviter.user.id);
            await Customer.deleteMany({ phone: PHONE });
            const e = await signedIn(PHONE, { ref: { $ne: null } });
            assert.equal((await Customer.findById(e.user.id).lean()).referredBy, null);
        });
    });

    describe('rate limits and lockouts', () => {
        test('five wrong guesses kill the code even for the right answer', async () => {
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const right = app.lastCode();
            const wrong = right === '1111' ? '2222' : '1111';
            for (let i = 0; i < 5; i += 1) assert.equal((await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: wrong } })).status, 400);
            const r = await app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: right } });
            assert.equal(r.status, 429);
            assert.equal(await Customer.countDocuments({}), 0);
        });

        test('parallel guesses cannot beat the attempt cap', async () => {
            await app.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
            const right = app.lastCode();
            const wrong = right === '1111' ? '2222' : '1111';
            const rs = await Promise.all(Array.from({ length: 20 }, () => app.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: wrong } })));
            assert.equal(rs.filter((r) => r.status === 400).length, 5);
            assert.equal(rs.filter((r) => r.status === 429).length, 15);
        });

        test('a new code cannot be asked for too soon, nor more than the hourly limit', async () => {
            const strict = await boot({ otpOpts: { cooldownMs: 30_000, maxPerHour: 3 } });
            try {
                assert.equal((await strict.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } })).status, 200);
                const soon = await strict.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
                assert.equal(soon.status, 429);
                assert.equal(soon.body.code ?? soon.body.error?.code ?? 'OTP_COOLDOWN', 'OTP_COOLDOWN');
            } finally { await strict.close(); }
            const hourly = await boot({ otpOpts: { cooldownMs: 0, maxPerHour: 3 } });
            try {
                await OtpChallenge.deleteMany({});
                for (let i = 0; i < 3; i += 1) assert.equal((await hourly.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } })).status, 200);
                assert.equal((await hourly.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } })).status, 429);
                assert.equal((await hourly.call('POST', '/food/auth/user/request-otp', { body: { phone: OTHER } })).status, 200, 'another number is unaffected');
            } finally { await hourly.close(); }
        });

        test('an expired code is refused', async () => {
            let t = Date.now();
            const aging = await boot({ otpOpts: { now: () => t } });
            try {
                await aging.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
                t += 6 * 60_000;
                const r = await aging.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: aging.lastCode() } });
                assert.equal(r.status, 400);
            } finally { await aging.close(); }
        });

        test('a sender that fails leaves no usable code and a 503', async () => {
            const sent = [];
            const bad = createOtpService({ sender: { send: async (m) => { sent.push(m); throw new Error('sms down'); } }, config: { ...config, otp: {} }, cooldownMs: 0 });
            const mods = modules.map((m) => (m.name === 'food' ? createFoodModule({ gateway: makeGateway(), otp: bad }) : m));
            const server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
            await new Promise((r) => server.listen(0, r));
            try {
                const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/food/auth/user/request-otp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: PHONE }) });
                assert.equal(res.status, 503);
                assert.equal(await OtpChallenge.countDocuments({ phone: PHONE }), 0);
            } finally { await new Promise((r) => server.close(r)); }
        });
    });

    describe('the development fixed code', () => {
        test('1234 works for customer sign-in (and 123456 for the 6-digit restaurant and rider codes) when it is set', async () => {
            const dev = await boot({ cfg: { isProd: false, otp: { fixedCode: '1234' } } });
            try {
                for (const [path, extra, code] of [['user', {}, '1234'], ['restaurant', {}, '123456'], ['delivery', {}, '123456']]) {
                    const q = await dev.call('POST', `/food/auth/${path}/request-otp`, { body: { phone: PHONE } });
                    assert.equal(q.status, 200, path);
                    assert.equal(dev.lastCode(), code);
                    const v = await dev.call('POST', `/food/auth/${path}/verify-otp`, { body: { phone: PHONE, otp: code, ...extra } });
                    assert.equal(v.status, 200, `${path}: ${v.text}`);
                }
                // a wrong 4-digit code is still wrong
                await dev.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
                assert.equal((await dev.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: '4321' } })).status, 400);
            } finally { await dev.close(); }
        });

        test('production never uses it: the code is random, and without a real sender nothing is sent', async () => {
            const prodCfg = { ...config, isProd: true, otp: { fixedCode: '1234' } };
            const sent = [];
            const svc = createOtpService({ sender: { send: async (m) => { sent.push(m.code); } }, config: prodCfg, cooldownMs: 0, maxPerHour: 1000 });
            for (let i = 0; i < 25; i += 1) await svc.request('customer-login', PHONE);
            assert.ok(sent.every((c) => /^\d{4}$/.test(c)));
            assert.ok(sent.some((c) => c !== '1234'), 'a production code was the fixed one every time');
            const noSender = createOtpService({ sender: defaultSender({ config: prodCfg }), config: prodCfg, cooldownMs: 0 });
            await assert.rejects(() => noSender.request('customer-login', OTHER), (e) => e.statusCode === 503);
            assert.equal(await OtpChallenge.countDocuments({ phone: OTHER }), 0, 'nothing usable was left behind');
        });
    });

    describe('tokens: refresh, logout, me, blocked and deleted customers', () => {
        test('/me answers for the customer; refresh gives a working access token; logout kills the refresh token', async () => {
            const d = await signedIn();
            const me = await app.call('GET', '/food/auth/me', { token: d.accessToken });
            assert.equal(me.status, 200);
            assert.equal(me.data.user.phone, PHONE);

            const ref = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } });
            assert.equal(ref.status, 200);
            assert.equal((await app.call('GET', '/food/auth/me', { token: ref.data.accessToken })).status, 200);

            const out = await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken } });
            assert.equal(out.status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } })).status, 401);
            // logging out twice, or with junk, is harmless
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken } })).status, 200);
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken: 'junk' } })).status, 200);
        });

        test('refresh refuses junk, a missing token, an access token and a token of another kind', async () => {
            const d = await signedIn();
            for (const refreshToken of ['junk', '', d.accessToken, signAccessToken({ userId: d.user.id, role: 'USER' }), 123]) {
                const r = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken } });
                assert.ok([400, 401].includes(r.status), `${String(refreshToken).slice(0, 20)} -> ${r.status}`);
            }
            assert.equal((await app.call('GET', '/food/auth/me')).status, 401);
            assert.equal((await app.call('GET', '/food/auth/me', { token: 'junk' })).status, 401);
        });

        test('logout takes the device push token off the account', async () => {
            const tok = 'device-token-'.padEnd(40, 'z');
            const d = await signedIn(PHONE, { fcmToken: tok, platform: 'web' });
            assert.deepEqual((await Customer.findById(d.user.id).lean()).fcmTokens, [tok]);
            await app.call('POST', '/food/auth/logout', { body: { refreshToken: d.refreshToken, fcmToken: tok } });
            assert.deepEqual((await Customer.findById(d.user.id).lean()).fcmTokens, []);
        });

        test('a blocked customer gets no tokens, and a block ends the sessions they already had', async () => {
            const d = await signedIn();
            await Customer.updateOne({ _id: d.user.id }, { $set: { isActive: false } });
            const sessionsBefore = await AuthSession.countDocuments({});
            const r = await login();
            assert.equal(r.status, 401);
            assert.match(r.body.message, /deactivated/i);
            assert.equal(await AuthSession.countDocuments({}), sessionsBefore, 'no session was issued');
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: d.refreshToken } })).status, 401);
            assert.equal((await app.call('GET', '/food/user/profile', { token: d.accessToken })).status, 401);
            assert.equal((await app.call('GET', '/food/auth/me', { token: d.accessToken })).status, 401);
            assert.equal((await app.call('GET', '/food/user/wallet', { token: d.accessToken })).status, 401);
        });

        test('a token for a customer that does not exist is refused', async () => {
            const ghost = signAccessToken({ userId: '64b000000000000000000001', role: 'USER' });
            assert.equal((await app.call('GET', '/food/user/profile', { token: ghost })).status, 401);
            assert.equal((await app.call('GET', '/food/user/wallet', { token: ghost })).status, 401);
        });

        test('other roles keep their own refresh and /me', async () => {
            const rest = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: signAccessToken({ userId: '64b000000000000000000001', role: 'RESTAURANT' }) } });
            assert.equal(rest.status, 401);
        });
    });

    describe('profile', () => {
        test('get, edit and read back; role, status and wallet cannot be reached through the body', async () => {
            const d = await signedIn();
            const t = d.accessToken;
            const patch = await app.call('PATCH', '/food/user/profile', { token: t, body: {
                name: 'Asha Rao', email: 'Asha@Example.com', phone: '+91 9300000001', dateOfBirth: '1995-04-12', anniversary: '2020-02-29', gender: 'female',
                role: 'ADMIN', isActive: false, isVerified: false, balance: 999999, referralCount: 50, fcmTokens: ['x'], deletedAt: new Date(), _id: '64b000000000000000000001',
            } });
            assert.equal(patch.status, 200, patch.text);
            assert.equal(patch.data.user.name, 'Asha Rao');
            assert.equal(patch.data.user.email, 'asha@example.com');
            assert.equal(patch.data.user.gender, 'female');
            assert.equal(patch.data.user.role, 'USER');
            const row = await Customer.findById(d.user.id).lean();
            assert.equal(row.isActive, true); assert.equal(row.isVerified, true); assert.equal(row.referralCount, 0); assert.deepEqual(row.fcmTokens, []); assert.equal(row.deletedAt, null);
            assert.equal(new Date(row.dateOfBirth).toISOString().slice(0, 10), '1995-04-12');
            assert.equal((await app.call('GET', '/food/user/profile', { token: t })).data.user.name, 'Asha Rao');
            assert.equal((await app.call('PATCH', '/food/user/profile', { token: t, body: { name: 'Asha Rao', email: '', dateOfBirth: null } })).data.user.email, '');
        });

        test('bad values are 400s and change nothing', async () => {
            const d = await signedIn(PHONE, { name: 'Keep Me' });
            const bad = [{ name: { $ne: 1 } }, { name: 'x' }, { name: 'a'.repeat(300) }, { name: ['Asha'] }, { email: 'not-an-email' }, { email: { $ne: 1 } }, { email: `${'a'.repeat(300)}@x.com` },
                { dateOfBirth: '2999-01-01' }, { dateOfBirth: '1995-02-31' }, { dateOfBirth: 'yesterday' }, { gender: 'robot' },
                { profileImage: 'https://evil.example/x.png' }, { profileImage: 'javascript:alert(1)' }, { phone: 'abc' }, { phone: '9111111111' }];
            for (const body of bad) {
                const r = await app.call('PATCH', '/food/user/profile', { token: d.accessToken, body });
                assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
            }
            assert.equal((await app.call('PATCH', '/food/user/profile', { token: d.accessToken, body: [1] })).status, 400);
            assert.equal((await Customer.findById(d.user.id).lean()).name, 'Keep Me');
            assert.equal((await app.call('PATCH', '/food/user/profile', { body: { name: 'Zed Zed' } })).status, 401);
        });

        test('avatar: a real image is stored and shown; a script, a PDF or nothing is refused', async () => {
            const d = await signedIn();
            const ok = await app.call('POST', '/food/user/profile/profile-image', { token: d.accessToken, mp: multipart({}, [{ name: 'file', filename: 'me.png', buffer: PNG, type: 'image/png' }]) });
            assert.equal(ok.status, 200, ok.text);
            assert.match(ok.data.profileImage, /\/api\/v1\/files\/public\/customers\/[a-f0-9]{32}\.webp$/);
            assert.equal((await app.call('GET', '/food/user/profile', { token: d.accessToken })).data.user.profileImage, ok.data.profileImage);
            // the same link can be sent back in a profile edit
            assert.equal((await app.call('PATCH', '/food/user/profile', { token: d.accessToken, body: { profileImage: ok.data.profileImage } })).status, 200);
            for (const part of [{ name: 'file', filename: 'x.png', buffer: Buffer.from('<script>alert(1)</script>'.padEnd(80, ' ')), type: 'image/png' }, { name: 'file', filename: 'x.pdf', buffer: PDF, type: 'application/pdf' }]) {
                const r = await app.call('POST', '/food/user/profile/profile-image', { token: d.accessToken, mp: multipart({}, [part]) });
                assert.equal(r.status, 400, r.text);
            }
            assert.equal((await app.call('POST', '/food/user/profile/profile-image', { token: d.accessToken, mp: multipart({}, []) })).status, 400);
        });

        test('changing the phone needs a code sent to the NEW number, and cannot take another customer\'s number', async () => {
            const d = await signedIn();
            await signedIn(OTHER);
            const t = d.accessToken;
            assert.equal((await app.call('POST', '/food/user/profile/phone/request-otp', { token: t, body: { phone: OTHER } })).status, 409);
            assert.equal((await app.call('POST', '/food/user/profile/phone/request-otp', { token: t, body: { phone: PHONE } })).status, 400);
            assert.equal((await app.call('POST', '/food/user/profile/phone/request-otp', { token: t, body: { phone: '9300000009' } })).status, 200);
            assert.equal(app.sent.at(-1).phone, '9300000009');
            assert.equal((await app.call('POST', '/food/user/profile/phone/verify-otp', { token: t, body: { phone: '9300000009', otp: app.lastCode() === '0000' ? '1111' : '0000' } })).status, 400);
            const done = await app.call('POST', '/food/user/profile/phone/verify-otp', { token: t, body: { phone: '9300000009', otp: app.lastCode() } });
            assert.equal(done.status, 200, done.text);
            assert.equal(done.data.user.phone, '9300000009');
            // the old number is free; the new one signs in to the same account
            assert.equal((await signedIn('9300000009')).user.id, d.user.id);
        });
    });

    describe('delete account', () => {
        test('refused while an order is in progress or the wallet holds money', async () => {
            const d = await signedIn();
            await FoodOrder.collection.insertOne({ userId: new (await import('mongoose')).default.Types.ObjectId(d.user.id), orderStatus: 'preparing', createdAt: new Date() });
            let r = await app.call('DELETE', '/food/user/profile', { token: d.accessToken });
            assert.equal(r.status, 409);
            await FoodOrder.deleteMany({});
            await setWalletBalance(d.user.id, 50);
            r = await app.call('DELETE', '/food/user/profile', { token: d.accessToken });
            assert.equal(r.status, 409);
            assert.equal((await Customer.findById(d.user.id).lean()).deletedAt, null);
        });

        test('deleting ends every session, hides the data, and the number can sign up again as a new customer', async () => {
            const d = await signedIn(PHONE, { name: 'Asha Rao', fcmToken: 'tok-'.padEnd(30, 'q') });
            const second = await signedIn();
            const r = await app.call('DELETE', '/food/user/profile', { token: d.accessToken });
            assert.equal(r.status, 200, r.text);
            const row = await Customer.findById(d.user.id).lean();
            assert.ok(row.deletedAt); assert.equal(row.isActive, false); assert.equal(row.name, ''); assert.deepEqual(row.fcmTokens, []);
            assert.ok(!String(row.phone).includes(PHONE));
            for (const rt of [d.refreshToken, second.refreshToken]) assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: rt } })).status, 401);
            assert.equal((await app.call('GET', '/food/auth/me', { token: d.accessToken })).status, 401);

            const again = await signedIn();
            assert.equal(again.isNewUser, true);
            assert.notEqual(again.user.id, d.user.id);
            assert.equal((await app.call('DELETE', '/food/user/profile', { token: d.accessToken })).status, 401);
        });
    });

    describe('push tokens for customers', () => {
        test('save for web and mobile, no duplicates, remove, and only for your own account', async () => {
            const d = await signedIn();
            const other = await signedIn(OTHER);
            const web = 'web-token-'.padEnd(40, 'a'); const mob = 'mobile-token-'.padEnd(40, 'b');
            assert.equal((await app.call('POST', '/fcm-tokens/save', { token: d.accessToken, body: { token: web, platform: 'web' } })).status, 200);
            assert.equal((await app.call('POST', '/fcm-tokens/save', { token: d.accessToken, body: { token: web } })).status, 200);
            assert.equal((await app.call('POST', '/fcm-tokens/mobile/save', { token: d.accessToken, body: { token: mob } })).status, 200);
            let row = await Customer.findById(d.user.id).lean();
            assert.deepEqual(row.fcmTokens, [web]); assert.deepEqual(row.fcmTokenMobile, [mob]);
            assert.deepEqual((await Customer.findById(other.user.id).lean()).fcmTokens, []);
            for (const token of ['', null, { $ne: 1 }, 'x'.repeat(5000)]) assert.equal((await app.call('POST', '/fcm-tokens/save', { token: d.accessToken, body: { token } })).status, 400);
            assert.equal((await app.call('POST', '/fcm-tokens/save', { body: { token: web } })).status, 401);
            assert.equal((await app.call('DELETE', `/fcm-tokens/remove/${web}`, { token: d.accessToken, body: { platform: 'web' } })).status, 200);
            assert.equal((await app.call('DELETE', `/fcm-tokens/remove/${mob}`, { token: d.accessToken, body: { platform: 'mobile' } })).status, 200);
            row = await Customer.findById(d.user.id).lean();
            assert.deepEqual(row.fcmTokens, []); assert.deepEqual(row.fcmTokenMobile, []);
        });
    });

    describe('wallet and top-up', () => {
        const topup = async (d, amount) => app.call('POST', '/food/user/wallet/topup/order', { token: d.accessToken, body: { amount } });
        const pay = (order, rupees, paymentId) => { app.gateway.capture(order.razorpay.orderId, paymentId, rupees); return { razorpayOrderId: order.razorpay.orderId, razorpayPaymentId: paymentId, razorpaySignature: `sig:${order.razorpay.orderId}:${paymentId}`, amount: rupees }; };
        const verify = (d, body) => app.call('POST', '/food/user/wallet/topup/verify', { token: d.accessToken, body });

        test('a new customer has an empty wallet in the shape the screen reads', async () => {
            const d = await signedIn();
            const w = await app.call('GET', '/food/user/wallet', { token: d.accessToken });
            assert.equal(w.status, 200);
            assert.equal(w.data.wallet.balance, 0);
            assert.deepEqual(w.data.wallet.transactions, []);
            assert.equal((await app.call('GET', '/food/user/wallet')).status, 401);
        });

        const hook = (orderId, paymentId, rupees, { event = 'payment.captured', eventId = 'evt_' + paymentId, sig = 'good', status = 'captured' } = {}) => app.call('POST', '/food/payments/webhook', {
            headers: { 'x-razorpay-signature': sig, 'x-razorpay-event-id': eventId },
            body: { event, payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: Math.round(rupees * 100), status } } } },
        });

        test('the app died after paying: the gateway webhook credits the top-up, once, even when delivered twice or together with verify', async () => {
            const d = await signedIn();
            const o = await topup(d, 120);
            app.gateway.capture(o.data.razorpay.orderId, 'pay_W1', 120);
            const rs = await Promise.all([hook(o.data.razorpay.orderId, 'pay_W1', 120), hook(o.data.razorpay.orderId, 'pay_W1', 120), verify(d, pay(o.data, 120, 'pay_W1'))]);
            assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
            assert.equal(await walletBalance(d.user.id), 120);
            assert.equal((await readWallet(d.user.id)).transactions.length, 1);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: 'wallet-topup:pay_W1' }), 2);
            assert.equal((await WalletTopup.findOne({ razorpayOrderId: o.data.razorpay.orderId }).lean()).status, 'credited');
            assert.equal((await hook(o.data.razorpay.orderId, 'pay_W1', 120, { eventId: 'evt_other_copy' })).status, 200);
            assert.equal(await walletBalance(d.user.id), 120, 'a differently-numbered copy of the same payment still credits nothing more');
        });

        test('the webhook does not credit a wrong amount, an uncaptured payment, an unsigned call or a payment that is not a top-up', async () => {
            const d = await signedIn();
            const o = await topup(d, 200);
            const id = o.data.razorpay.orderId;
            assert.equal((await hook(id, 'pay_X1', 1)).status, 200);
            assert.equal((await hook(id, 'pay_X2', 200, { status: 'authorized', eventId: 'evt_x2' })).status, 200);
            assert.equal((await hook(id, 'pay_X3', 200, { sig: 'bad', eventId: 'evt_x3' })).status, 401);
            assert.equal((await hook('order_not_ours', 'pay_X4', 200)).status, 200);
            assert.equal(await walletBalance(d.user.id), 0);
            assert.equal((await WalletTopup.findOne({ razorpayOrderId: id }).lean()).status, 'created');
        });

        test('bad amounts are refused before any gateway order is made', async () => {
            const d = await signedIn();
            const ordersBefore = app.gateway.orders; // the fake gateway's counter is shared by the whole file
            for (const amount of [0, -5, 0.5, 0.001, 12.345, 50001, 1e9, 'abc', '', null, undefined, NaN, Infinity, { $gt: 0 }, [100], true, '1e3', '0x10', '10; drop']) {
                const r = await topup(d, amount);
                assert.equal(r.status, 400, `${JSON.stringify(amount)} -> ${r.status} ${r.text.slice(0, 80)}`);
            }
            assert.equal(app.gateway.orders, ordersBefore);
            assert.equal(await WalletTopup.countDocuments({}), 0);
        });

        test('create order, pay, verify: the wallet is credited the exact amount, with a ledger entry and a transaction row', async () => {
            const d = await signedIn();
            const o = await topup(d, 250.5);
            assert.equal(o.status, 200, o.text);
            assert.deepEqual(Object.keys(o.data.razorpay).sort(), ['amount', 'currency', 'key', 'orderId']);
            assert.equal(o.data.razorpay.amount, 25050);
            assert.equal(o.data.razorpay.currency, 'INR');

            const v = await verify(d, pay(o.data, 250.5, 'pay_A1'));
            assert.equal(v.status, 200, v.text);
            assert.equal(v.data.wallet.balance, 250.5);
            const w = (await app.call('GET', '/food/user/wallet', { token: d.accessToken })).data.wallet;
            assert.equal(w.balance, 250.5);
            assert.equal(w.transactions.length, 1);
            assert.equal(w.transactions[0].type, 'addition');
            assert.equal(w.transactions[0].amount, 250.5);
            assert.equal(w.transactions[0].status, 'Completed');
            assert.equal(w.transactions[0].razorpayPaymentId, 'pay_A1');
            assert.ok(!('referenceKey' in w.transactions[0]) && !('razorpaySignature' in w.transactions[0]));

            const legs = await LedgerEntry.find({ postingKey: 'wallet-topup:pay_A1' }).lean();
            assert.equal(legs.length, 2);
            assert.equal(legs.find((l) => l.direction === 'credit').amountPaise, 25050);
            assert.ok(legs.every((l) => Number.isSafeInteger(l.amountPaise)));
            assert.equal((await WalletTopup.findOne({ razorpayOrderId: o.data.razorpay.orderId }).lean()).status, 'credited');
        });

        test('verifying the same payment again, one after another or all at once, credits exactly once', async () => {
            const d = await signedIn();
            const o = await topup(d, 100);
            const body = pay(o.data, 100, 'pay_B1');
            const rs = await Promise.all(Array.from({ length: 12 }, () => verify(d, body)));
            assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
            const again = await verify(d, body);
            assert.equal(again.status, 200);
            assert.equal(again.data.alreadyCredited, true);
            const w = await readWallet(d.user.id);
            assert.equal(w.balance, 100);
            assert.equal(w.transactions.length, 1);
            assert.equal(await LedgerEntry.countDocuments({ postingKey: 'wallet-topup:pay_B1' }), 2);
        });

        test('a different payment id on an order that is already paid is refused', async () => {
            const d = await signedIn();
            const o = await topup(d, 100);
            assert.equal((await verify(d, pay(o.data, 100, 'pay_C1'))).status, 200);
            const second = pay(o.data, 100, 'pay_C2');
            assert.equal((await verify(d, second)).status, 409);
            assert.equal((await walletBalance(d.user.id)), 100);
        });

        test('a forged signature, an unpaid payment, a wrong amount or somebody else\'s order credits nothing', async () => {
            const d = await signedIn();
            const thief = await signedIn(OTHER);
            const o = await topup(d, 500);
            const good = pay(o.data, 500, 'pay_D1');
            assert.equal((await verify(d, { ...good, razorpaySignature: 'forged' })).status, 400);
            assert.equal((await verify(d, { ...good, razorpaySignature: undefined })).status, 400);
            assert.equal((await verify(d, { razorpayOrderId: 'nope', razorpayPaymentId: 'pay_x', razorpaySignature: 'sig:nope:pay_x' })).status, 400);
            assert.equal((await verify(thief, good)).status, 400, 'another customer cannot claim this order');

            // gateway says only Rs 1 was captured
            const o2 = await topup(d, 500);
            app.gateway.capture(o2.data.razorpay.orderId, 'pay_D2', 1);
            assert.equal((await verify(d, { razorpayOrderId: o2.data.razorpay.orderId, razorpayPaymentId: 'pay_D2', razorpaySignature: `sig:${o2.data.razorpay.orderId}:pay_D2`, amount: 500 })).status, 400);
            // the app lying about the amount does not matter either: the stored amount is the one used
            const o3 = await topup(d, 10);
            app.gateway.capture(o3.data.razorpay.orderId, 'pay_D3', 10);
            const lie = await verify(d, { razorpayOrderId: o3.data.razorpay.orderId, razorpayPaymentId: 'pay_D3', razorpaySignature: `sig:${o3.data.razorpay.orderId}:pay_D3`, amount: 99999 });
            assert.equal(lie.status, 200);
            assert.equal(lie.data.wallet.balance, 10);
            // payment captured for a different order
            const o4 = await topup(d, 20);
            app.gateway.capture(o.data.razorpay.orderId, 'pay_D4', 20);
            assert.equal((await verify(d, { razorpayOrderId: o4.data.razorpay.orderId, razorpayPaymentId: 'pay_D4', razorpaySignature: `sig:${o4.data.razorpay.orderId}:pay_D4` })).status, 400);
            // gateway has not heard of the payment (down / unknown)
            const o5 = await topup(d, 20);
            assert.equal((await verify(d, { razorpayOrderId: o5.data.razorpay.orderId, razorpayPaymentId: 'pay_unknown', razorpaySignature: `sig:${o5.data.razorpay.orderId}:pay_unknown` })).status, 503);
            // not captured yet
            const o6 = await topup(d, 20);
            app.gateway.payments.set('pay_D6', { id: 'pay_D6', order_id: o6.data.razorpay.orderId, status: 'created', amount: 2000 });
            assert.equal((await verify(d, { razorpayOrderId: o6.data.razorpay.orderId, razorpayPaymentId: 'pay_D6', razorpaySignature: `sig:${o6.data.razorpay.orderId}:pay_D6` })).status, 400);

            assert.equal((await walletBalance(d.user.id)), 10);
            assert.equal(await hasWallet(thief.user.id).then(Number), 0);
            assert.equal(await LedgerEntry.countDocuments({}), 2);
        });

        test('one gateway payment cannot fund two wallets', async () => {
            const a = await signedIn(); const b = await signedIn(OTHER);
            const oa = await topup(a, 30); const ob = await topup(b, 30);
            assert.equal((await verify(a, pay(oa.data, 30, 'pay_E1'))).status, 200);
            // b presents the same payment id against b's own order: the gateway says it belongs to a's order
            app.gateway.payments.set('pay_E1', { id: 'pay_E1', order_id: ob.data.razorpay.orderId, status: 'captured', amount: 3000 });
            const r = await verify(b, { razorpayOrderId: ob.data.razorpay.orderId, razorpayPaymentId: 'pay_E1', razorpaySignature: `sig:${ob.data.razorpay.orderId}:pay_E1` });
            assert.equal(r.status, 409);
            assert.equal(await fundedWallets([b.user.id]), 0);
        });

        test('amounts stay exact: ten top-ups of Rs 0.10 .. and odd paise add up to the paise', async () => {
            const d = await signedIn();
            let paise = 0;
            for (const [i, rupees] of [1.1, 2.2, 0.01 + 1, 19.99, 3.3, 7.07, 1.15, 2.35, 4.05, 100.1].entries()) {
                const o = await topup(d, rupees);
                assert.equal(o.status, 200, `${rupees}`);
                assert.equal(o.data.razorpay.amount, Math.round(rupees * 100));
                assert.equal((await verify(d, pay(o.data, rupees, `pay_F${i}`))).status, 200);
                paise += Math.round(rupees * 100);
            }
            const w = await readWallet(d.user.id);
            assert.equal(Math.round(w.balance * 100), paise);
            assert.equal(w.balance, paise / 100);
            const ledger = await LedgerEntry.aggregate([{ $match: { kind: 'wallet.topup', direction: 'credit' } }, { $group: { _id: null, t: { $sum: '$amountPaise' } } }]);
            assert.equal(ledger[0].t, paise);
        });

        test('transactions list pages newest first', async () => {
            const d = await signedIn();
            for (const [i, r] of [10, 20, 30].entries()) { const o = await topup(d, r); await verify(d, pay(o.data, r, `pay_G${i}`)); }
            const p = await app.call('GET', '/food/user/wallet/transactions?limit=2&page=1', { token: d.accessToken });
            assert.equal(p.status, 200);
            assert.deepEqual(p.data.transactions.map((t) => t.amount), [30, 20]);
            assert.equal(p.data.pagination.total, 3);
            const q = await app.call('GET', '/food/user/wallet/transactions?limit=abc&page=-4', { token: d.accessToken });
            assert.equal(q.status, 200);
        });

        test('payments not set up on the server: a clear 503, nothing stored', async () => {
            const g = makeGateway(); g.isConfigured = async () => false;
            const off = await boot({ gateway: g });
            try {
                const res = await off.call('POST', '/food/auth/user/request-otp', { body: { phone: PHONE } });
                assert.equal(res.status, 200);
                const v = await off.call('POST', '/food/auth/user/verify-otp', { body: { phone: PHONE, otp: off.lastCode() } });
                const r = await off.call('POST', '/food/user/wallet/topup/order', { token: v.data.accessToken, body: { amount: 100 } });
                assert.equal(r.status, 503);
                assert.equal(await WalletTopup.countDocuments({}), 0);
            } finally { await off.close(); }
        });
    });
});
