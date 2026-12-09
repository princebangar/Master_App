import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { AdminAccount } from '../../src/core/identity/admin.model.js';
import { AdminInvite } from '../../src/core/identity/adminInvite.model.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { config } from '../../src/platform/config/env.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';

describe('admin auth and account management (real app, real replica set)', () => {
    let app; let mails;
    before(async () => {
        mails = [];
        app = await startAdminApp({ mailer: { send: async (m) => { mails.push(m); return { sent: true }; } } });
        await AdminAccount.init(); await AdminInvite.init();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); mails.length = 0; });

    const login = (email, password) => app.call('POST', '/food/auth/admin/login', { body: { email, password } });

    describe('login', () => {
        test('returns tokens and the profile the panel stores, and never the password hash', async () => {
            const { admin, password } = await app.superAdmin();
            const r = await login(admin.email, password);
            assert.equal(r.status, 200);
            const d = r.body.data;
            assert.ok(d.accessToken && d.refreshToken);
            assert.equal(d.user.email, admin.email);
            assert.deepEqual(d.user.permissions, ['*']);
            assert.equal(d.user.adminLevel, 'platform_superadmin');
            assert.ok(!/passwordHash|scrypt\$/.test(r.text));
            const me = await app.call('GET', '/food/auth/me', { token: d.accessToken });
            assert.equal(me.status, 200);
            assert.equal(me.body.data.user.email, admin.email);
        });

        test('a wrong password and an unknown email give the same answer', async () => {
            const { admin } = await app.superAdmin();
            const a = await login(admin.email, 'wrongpass1');
            const b = await login('nobody@example.com', 'wrongpass1');
            assert.equal(a.status, 401); assert.equal(b.status, 401);
            assert.equal(a.body.message, b.body.message);
        });

        test('NoSQL operators in the body are rejected, not evaluated', async () => {
            await app.superAdmin();
            for (const body of [{ email: { $gt: '' }, password: 'x' }, { email: 'a@b.co', password: { $ne: 1 } }, { email: ['a@b.co'], password: 'x' }]) {
                const r = await app.call('POST', '/food/auth/admin/login', { body });
                assert.ok([400, 401].includes(r.status), `status ${r.status}`);
                assert.notEqual(r.status, 200);
            }
        });

        test('five wrong passwords lock the account, even for the right password', async () => {
            const { admin, password } = await app.superAdmin();
            for (let i = 0; i < 5; i += 1) assert.equal((await login(admin.email, 'wrongpass1')).status, 401);
            assert.equal((await login(admin.email, password)).status, 429);
        });

        test('a deactivated admin cannot sign in', async () => {
            const { admin, password } = await app.superAdmin({ isActive: false });
            assert.equal((await login(admin.email, password)).status, 403);
        });
    });

    describe('guarding /food/admin', () => {
        test('no token 401; a customer or rider token 403; an admin token passes', async () => {
            const { token } = await app.superAdmin();
            assert.equal((await app.call('GET', '/food/admin/admin-management/permissions')).status, 401);
            const user = signAccessToken({ userId: '665f1f77bcf86cd799439011', role: 'USER' });
            // A USER token needs its account; without one the auth layer answers 401, with one the role check answers 403.
            assert.ok([401, 403].includes((await app.call('GET', '/food/admin/admin-management/permissions', { token: user })).status));
            assert.equal((await app.call('GET', '/food/admin/admin-management/permissions', { token })).status, 200);
        });

        test('a forged token for an admin that does not exist is refused', async () => {
            const forged = signAccessToken({ userId: '665f1f77bcf86cd799439011', role: 'ADMIN' });
            assert.equal((await app.call('GET', '/food/admin/admin-management/permissions', { token: forged })).status, 401);
        });

        test('deactivating an admin cuts their live token at once', async () => {
            const a = await app.makeAdmin({ permissions: ['subadmins.read'] });
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: a.token })).status, 200);
            await AdminAccount.updateOne({ _id: a.admin._id }, { $set: { isActive: false } });
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: a.token })).status, 403);
        });
    });

    describe('refresh and logout', () => {
        test('refresh trades a good refresh token for a working access token (the shipped apps keep their refresh token)', async () => {
            const { admin, password } = await app.superAdmin();
            const { refreshToken } = (await login(admin.email, password)).body.data;
            const r1 = await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken } });
            assert.equal(r1.status, 200);
            assert.ok(r1.body.data.accessToken);
            assert.equal((await app.call('GET', '/food/auth/me', { token: r1.body.data.accessToken })).status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: 'garbage' } })).status, 401);
            assert.ok([400, 401].includes((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: { $ne: 1 } } })).status));
        });

        test('an admin deactivated after signing in cannot refresh', async () => {
            const { admin, password } = await app.superAdmin();
            const { refreshToken } = (await login(admin.email, password)).body.data;
            await AdminAccount.updateOne({ _id: admin._id }, { $set: { isActive: false } });
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken } })).status, 401);
        });

        test('logout revokes the refresh token', async () => {
            const { admin, password } = await app.superAdmin();
            const { refreshToken } = (await login(admin.email, password)).body.data;
            assert.equal((await app.call('POST', '/food/auth/logout', { body: { refreshToken } })).status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken } })).status, 401);
        });
    });

    describe('profile and password', () => {
        test('profile update only takes name, phone and image, and is audited', async () => {
            const { admin, token } = await app.superAdmin();
            const r = await app.call('PATCH', '/auth/admin/profile', { token, body: { name: 'New Name', phone: '9999999999' } });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.admin.name, 'New Name');
            // mass assignment attempt
            assert.equal((await app.call('PATCH', '/auth/admin/profile', { token, body: { adminLevel: 'platform_superadmin', permissions: ['*'] } })).status, 400);
            assert.equal(await AuditLog.countDocuments({ action: 'admin.profile_update', actorId: admin._id }), 1);
        });

        test('changing the password needs the current one, enforces the policy and ends other sessions', async () => {
            const { admin, token, password } = await app.superAdmin();
            const old = (await login(admin.email, password)).body.data;
            assert.equal((await app.call('POST', '/auth/admin/change-password', { token, body: { currentPassword: 'nope-nope1', newPassword: 'Newpass123' } })).status, 400);
            assert.equal((await app.call('POST', '/auth/admin/change-password', { token, body: { currentPassword: password, newPassword: 'short' } })).status, 400);
            const ok = await app.call('POST', '/auth/admin/change-password', { token, body: { currentPassword: password, newPassword: 'Newpass123' } });
            assert.equal(ok.status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: old.refreshToken } })).status, 401);
            assert.equal((await login(admin.email, password)).status, 401);
            assert.equal((await login(admin.email, 'Newpass123')).status, 200);
            // the fresh pair handed back keeps the caller signed in
            assert.equal((await app.call('GET', '/food/auth/me', { token: ok.body.data.accessToken })).status, 200);
            // the old /food/auth/admin spelling reaches the same account routes
            const again = await app.call('POST', '/food/auth/admin/change-password', { token: ok.body.data.accessToken, body: { currentPassword: 'Newpass123', newPassword: 'Newpass456' } });
            assert.equal(again.status, 200);
            assert.equal((await login(admin.email, 'Newpass456')).status, 200);
            assert.equal((await app.call('POST', '/food/auth/admin/forgot-password/request-otp', { body: { email: 'ghost@example.com' } })).status, 200);
        });
    });

    describe('forgot password', () => {
        test('answers the same for unknown emails, sends a 6-digit code, resets once, ends sessions', async () => {
            const { admin, password } = await app.superAdmin();
            const old = (await login(admin.email, password)).body.data;
            const unknown = await app.call('POST', '/auth/admin/forgot-password/request-otp', { body: { email: 'ghost@example.com' } });
            const real = await app.call('POST', '/auth/admin/forgot-password/request-otp', { body: { email: admin.email } });
            assert.equal(unknown.status, 200); assert.equal(real.status, 200);
            assert.equal(unknown.body.message, real.body.message);
            assert.equal(mails.length, 1);
            const code = /(\d{6})/.exec(mails[0].text)[1];
            assert.ok(!/passwordHash|resetCode/.test(real.text));

            assert.equal((await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: '000000', newPassword: 'Brandnew123' } })).status, 400);
            const reset = await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: code, newPassword: 'Brandnew123' } });
            assert.equal(reset.status, 200);
            assert.equal((await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: code, newPassword: 'Another1234' } })).status, 400);
            assert.equal((await login(admin.email, 'Brandnew123')).status, 200);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: old.refreshToken } })).status, 401);
        });

        test('the development fixed code (4 digits) also opens a reset that was really requested, and only then', { skip: !config.otp?.fixedCode && 'OTP_FIXED_CODE is not set' }, async () => {
            const { admin } = await app.superAdmin();
            const fixed = config.otp.fixedCode;
            // nothing requested yet: the fixed code opens nothing
            assert.equal((await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: fixed, newPassword: 'Brandnew123' } })).status, 400);
            await app.call('POST', '/auth/admin/forgot-password/request-otp', { body: { email: admin.email } });
            assert.equal((await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: fixed, newPassword: 'Brandnew123' } })).status, 200);
            assert.equal((await login(admin.email, 'Brandnew123')).status, 200);
        });

        test('the code dies after five wrong guesses', async () => {
            const { admin } = await app.superAdmin();
            await app.call('POST', '/auth/admin/forgot-password/request-otp', { body: { email: admin.email } });
            const code = /(\d{6})/.exec(mails[0].text)[1];
            const wrong = code === '111111' ? '222222' : '111111';
            for (let i = 0; i < 5; i += 1) await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: wrong, newPassword: 'Brandnew123' } });
            assert.equal((await app.call('POST', '/auth/admin/forgot-password/reset', { body: { email: admin.email, otp: code, newPassword: 'Brandnew123' } })).status, 400);
        });
    });

    describe('account management', () => {
        test('needs the subadmins permission: none 403, read lists but cannot create', async () => {
            const none = await app.makeAdmin();
            const reader = await app.makeAdmin({ permissions: ['subadmins.read'] });
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: none.token })).status, 403);
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: reader.token })).status, 200);
            const r = await app.call('POST', '/food/admin/admin-management/admins', { token: reader.token, body: { name: 'X Y', email: 'x@y.co', password: 'Passw0rd1' } });
            assert.equal(r.status, 403);
        });

        test('create validates, hashes the password, never returns secrets, and writes an audit entry', async () => {
            const { token, admin } = await app.superAdmin();
            const zone = await FoodZone.create({ name: 'Z', coordinates: [{ latitude: 1, longitude: 1 }, { latitude: 1, longitude: 2 }, { latitude: 2, longitude: 2 }] });
            const bad = await app.call('POST', '/food/admin/admin-management/admins', { token, body: { name: 'A', email: 'not-an-email', password: 'Passw0rd1' } });
            assert.equal(bad.status, 400);
            const weak = await app.call('POST', '/food/admin/admin-management/admins', { token, body: { name: 'Sub Admin', email: 'sub@example.com', password: 'abc' } });
            assert.equal(weak.status, 400);
            const r = await app.call('POST', '/food/admin/admin-management/admins', {
                token, body: { name: 'Sub Admin', email: 'Sub@Example.com', password: 'Passw0rd1', permissions: ['orders.write', 'bogus.perm', '*'], food_zone_ids: [String(zone._id)] },
            });
            assert.equal(r.status, 201, r.text);
            assert.deepEqual(r.body.data.permissions, ['orders.write']); // unknown and '*' dropped for a sub-admin
            assert.equal(r.body.data.email, 'sub@example.com');
            assert.ok(!/passwordHash|scrypt\$/.test(r.text));
            const dup = await app.call('POST', '/food/admin/admin-management/admins', { token, body: { name: 'Sub Two', email: 'sub@example.com', password: 'Passw0rd1' } });
            assert.equal(dup.status, 409);
            const log = await AuditLog.findOne({ action: 'admin.create' }).lean();
            assert.equal(String(log.actorId), String(admin._id));
            assert.ok(!JSON.stringify(log).includes('Passw0rd1'));
            // the new admin can sign in and is limited to what was granted
            const t = (await login('sub@example.com', 'Passw0rd1')).body.data.accessToken;
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: t })).status, 403);
        });

        test('no privilege escalation: a sub-admin cannot grant what they lack, create super admins, or edit themselves', async () => {
            const mgr = await app.makeAdmin({ permissions: ['subadmins.write', 'orders.read'] });
            const create = (body) => app.call('POST', '/food/admin/admin-management/admins', { token: mgr.token, body: { name: 'Nu Admin', email: `n${Math.random().toString(36).slice(2)}@ex.com`, password: 'Passw0rd1', ...body } });
            assert.equal((await create({ permissions: ['orders.write'] })).status, 403);
            assert.equal((await create({ permissions: ['reports.read'] })).status, 403);
            assert.equal((await create({ adminLevel: 'food_superadmin' })).status, 403);
            assert.equal((await create({ permissions: ['orders.read'] })).status, 201);
            const self = await app.call('PATCH', `/food/admin/admin-management/admins/${mgr.admin._id}`, { token: mgr.token, body: { permissions: ['*'] } });
            assert.equal(self.status, 403);
            assert.equal((await app.call('DELETE', `/food/admin/admin-management/admins/${mgr.admin._id}`, { token: mgr.token })).status, 403);
            const sup = await app.superAdmin();
            assert.equal((await app.call('PATCH', `/food/admin/admin-management/admins/${sup.admin._id}`, { token: mgr.token, body: { isActive: false } })).status, 403);
        });

        test('a malformed or injected id is a 400, an unknown id a 404', async () => {
            const { token } = await app.superAdmin();
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins/not-an-id', { token })).status, 400);
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins/665f1f77bcf86cd799439011', { token })).status, 404);
            const r = await app.call('GET', '/food/admin/admin-management/admins?search[$ne]=x&limit=-5&page=abc', { token });
            assert.equal(r.status, 200);
        });

        test('changing access or deactivating revokes the target\'s sessions; delete removes the account', async () => {
            const { token } = await app.superAdmin();
            const t = await app.makeAdmin({ permissions: ['subadmins.read'] });
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: t.token })).status, 200);
            const patch = await app.call('PATCH', `/food/admin/admin-management/admins/${t.admin._id}`, { token, body: { permissions: ['orders.read'] } });
            assert.equal(patch.status, 200);
            assert.equal((await app.call('GET', '/food/admin/admin-management/admins', { token: t.token })).status, 401);
            assert.equal((await app.call('POST', '/food/auth/refresh-token', { body: { refreshToken: t.refreshToken } })).status, 401);
            assert.equal((await app.call('DELETE', `/food/admin/admin-management/admins/${t.admin._id}`, { token })).status, 200);
            assert.equal(await AdminAccount.countDocuments({ _id: t.admin._id }), 0);
            assert.equal(await AuditLog.countDocuments({ action: 'admin.delete' }), 1);
        });
    });

    describe('invitations and sign-up', () => {
        const invite = async (token, body = {}) => app.call('POST', '/food/admin/admin-management/invites', { token, body: { email: 'new@example.com', permissions: ['orders.read'], ...body } });

        test('an invite is single-use, bound to the email, and the invitee cannot pick their own access', async () => {
            const { token } = await app.superAdmin();
            const inv = await invite(token);
            assert.equal(inv.status, 201);
            const code = inv.body.data.inviteCode;
            assert.ok(!(await AdminInvite.findOne().lean()).codeHash.includes(code));
            const signup = (over = {}) => app.call('POST', '/food/auth/admin/signup', { body: { name: 'New Person', email: 'new@example.com', password: 'Passw0rd1', inviteCode: code, ...over } });
            assert.equal((await signup({ email: 'other@example.com' })).status, 400);
            assert.equal((await signup({ inviteCode: 'x'.repeat(40) })).status, 400);
            assert.equal((await signup({ password: 'short' })).status, 400);
            const ok = await signup({ adminLevel: 'platform_superadmin', permissions: ['*'] });
            assert.equal(ok.status, 201);
            assert.deepEqual(ok.body.data.user.permissions, ['orders.read']);
            assert.equal(ok.body.data.user.adminLevel, 'subadmin');
            assert.equal((await signup()).status, 400);
        });

        test('two sign-ups racing on one invite: exactly one wins', async () => {
            const { token } = await app.superAdmin();
            const code = (await invite(token)).body.data.inviteCode;
            const go = (name) => app.call('POST', '/food/auth/admin/signup', { body: { name, email: 'new@example.com', password: 'Passw0rd1', inviteCode: code } });
            const rs = await Promise.all([go('Racer One'), go('Racer Two'), go('Racer Three')]);
            assert.equal(rs.filter((r) => r.status === 201).length, 1);
            assert.equal(await AdminAccount.countDocuments({ email: 'new@example.com' }), 1);
        });

        test('expired invites do not work', async () => {
            const { token } = await app.superAdmin();
            const code = (await invite(token)).body.data.inviteCode;
            await AdminInvite.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
            const r = await app.call('POST', '/food/auth/admin/signup', { body: { name: 'Late One', email: 'new@example.com', password: 'Passw0rd1', inviteCode: code } });
            assert.equal(r.status, 400);
        });
    });
});
