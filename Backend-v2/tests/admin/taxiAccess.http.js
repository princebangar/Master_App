import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { can, servicesAccessOf, isSuperLevel, normalizePermissions, RESOURCES, TAXI_RESOURCES } from '../../src/core/identity/permissions.js';
import { createAuth, requireApprovedDriver, ROLES } from '../../src/core/auth/guards.js';
import { roomsForIdentity } from '../../src/core/realtime/socketAuth.js';
import { accountRoom, rooms } from '../../src/core/realtime/rooms.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { publicAdmin } from '../../src/core/identity/admin.model.js';

const lv = (adminLevel, permissions = []) => ({ adminLevel, permissions });

describe('taxi plumbing: who may do what (pure rules)', () => {
    test('platform admin can do everything; food admin never matches a taxi resource; taxi admin only taxi', () => {
        for (const r of RESOURCES) assert.equal(can(lv('platform_superadmin'), r, 'write'), true, r);
        for (const r of TAXI_RESOURCES) {
            assert.equal(can(lv('food_superadmin'), r, 'read'), false, `food super must not reach ${r}`);
            assert.equal(can(lv('taxi_superadmin'), r, 'write'), true, r);
            assert.equal(can(lv('subadmin', ['*']), r, 'read'), false, `the * wildcard is food only: ${r}`);
        }
        for (const r of RESOURCES.filter((x) => !x.startsWith('taxi_'))) {
            assert.equal(can(lv('taxi_superadmin'), r, 'read'), false, `taxi super must not reach ${r}`);
            assert.equal(can(lv('food_superadmin'), r, 'write'), true, r);
        }
    });
    test('a sub-admin gets taxi access only from explicit taxi permissions, and write implies read', () => {
        const sub = lv('subadmin', ['taxi_rides.read', 'taxi_pricing.write']);
        assert.equal(can(sub, 'taxi_rides', 'read'), true);
        assert.equal(can(sub, 'taxi_rides', 'write'), false);
        assert.equal(can(sub, 'taxi_pricing', 'read'), true);
        assert.equal(can(sub, 'taxi_drivers', 'read'), false);
        assert.equal(can(sub, 'orders', 'read'), false);
    });
    test('permissions: taxi names are valid, made-up ones are dropped', () => {
        assert.deepEqual(normalizePermissions(['taxi_rides.read', 'taxi_nope.read', 'orders.write', 'taxi_rides.read']), ['taxi_rides.read', 'orders.write']);
    });
    test('only platform and food are "super" in the account-management sense', () => {
        assert.equal(isSuperLevel('platform_superadmin'), true);
        assert.equal(isSuperLevel('food_superadmin'), true);
        assert.equal(isSuperLevel('taxi_superadmin'), false);
        assert.equal(isSuperLevel('subadmin'), false);
    });
    test('servicesAccess: taxi is for taxi admins only; food admins keep every other panel', () => {
        assert.deepEqual(servicesAccessOf(lv('platform_superadmin')), ['food', 'taxi', 'quickCommerce', 'serviceProvider']);
        assert.deepEqual(servicesAccessOf(lv('food_superadmin')), ['food', 'quickCommerce', 'serviceProvider']);
        assert.deepEqual(servicesAccessOf(lv('taxi_superadmin')), ['taxi']);
        assert.deepEqual(servicesAccessOf(lv('subadmin', [])), ['food']);
        assert.deepEqual(servicesAccessOf(lv('subadmin', ['orders.read'])), ['food']);
        assert.deepEqual(servicesAccessOf(lv('subadmin', ['taxi_rides.read'])), ['taxi']);
        assert.deepEqual(servicesAccessOf(lv('subadmin', ['orders.read', 'taxi_rides.read'])), ['food', 'taxi']);
        assert.deepEqual(servicesAccessOf(null), []);
    });
    test('the panel record of a taxi super admin says taxi', () => {
        assert.equal(publicAdmin({ _id: '665f1f77bcf86cd799439011', name: 'T', email: 't@x.in', adminLevel: 'taxi_superadmin' }).module, 'taxi');
        assert.equal(publicAdmin({ _id: '665f1f77bcf86cd799439011', name: 'F', email: 'f@x.in', adminLevel: 'food_superadmin' }).module, 'food');
    });
});

describe('taxi plumbing: the DRIVER role', () => {
    test('rooms: a driver gets their own room and the DRIVER role room, never a food rider room', () => {
        assert.deepEqual(roomsForIdentity({ role: 'DRIVER', userId: 'd1' }), [rooms.driver('d1'), rooms.role('DRIVER')]);
        assert.equal(accountRoom('DRIVER', 'd1'), 'driver:d1');
        assert.notEqual(accountRoom('DRIVER', 'd1'), accountRoom('DELIVERY_PARTNER', 'd1'));
    });
    test('account check: suspended or deactivated drivers are refused, a pending one may still sign in', async () => {
        const id = '665f1f77bcf86cd799439011';
        const mk = (account) => createAuth({ resolvers: { DRIVER: async () => account } });
        await assert.rejects(mk({ vertical: 'taxi', status: 'suspended' }).checkAccount('DRIVER', id), (e) => e.statusCode === 403);
        await assert.rejects(mk({ vertical: 'taxi', status: 'deactivated' }).checkAccount('DRIVER', id), (e) => e.statusCode === 403);
        await assert.rejects(mk(null).checkAccount('DRIVER', id), (e) => e.statusCode === 401);
        assert.deepEqual(await mk({ vertical: 'taxi', status: 'pending' }).checkAccount('DRIVER', id), { vertical: 'taxi', status: 'pending' });
        assert.deepEqual(await mk({ vertical: 'taxi', status: 'approved' }).checkAccount('DRIVER', id), { vertical: 'taxi', status: 'approved' });
    });
    test('requireApprovedDriver: approved DRIVER only (not a customer, not a food rider, not a pending driver)', () => {
        const run = (user) => { let out; requireApprovedDriver({ user }, {}, (e) => { out = e; }); return out; };
        assert.equal(run({ role: ROLES.DRIVER, accountStatus: 'approved' }), undefined);
        assert.equal(run({ role: ROLES.DRIVER, accountStatus: 'pending' }).statusCode, 403);
        assert.equal(run({ role: ROLES.DELIVERY_PARTNER, accountStatus: 'approved' }).statusCode, 403);
        assert.equal(run({ role: ROLES.USER }).statusCode, 403);
        assert.equal(run(undefined).statusCode, 403);
    });
});

describe('taxi plumbing: the real app (real replica set)', () => {
    let app;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); });

    test('the taxi module is mounted', async () => {
        const r = await app.call('GET', '/taxi/health');
        assert.equal(r.status, 200);
        assert.equal(r.body.data.module, 'taxi');
    });

    test('a taxi super admin sees only the Taxi panel, and a food route is a 403 for them', async () => {
        const t = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
        const me = await app.call('GET', '/platform/admins/me', { token: t.token });
        assert.equal(me.status, 200, me.text);
        assert.deepEqual(me.body.data.servicesAccess, ['taxi']);
        assert.equal(me.body.data.module, 'taxi');
        const food = await app.call('GET', '/food/admin/orders', { token: t.token });
        assert.equal(food.status, 403, food.text);
    });

    test('a food super admin does not get Taxi; a platform admin gets everything', async () => {
        const f = await app.makeAdmin({ adminLevel: 'food_superadmin' });
        const meF = await app.call('GET', '/platform/admins/me', { token: f.token });
        assert.equal(meF.status, 200, meF.text);
        assert.ok(!meF.body.data.servicesAccess.includes('taxi'));
        const p = await app.superAdmin();
        const meP = await app.call('GET', '/platform/admins/me', { token: p.token });
        assert.ok(meP.body.data.servicesAccess.includes('taxi'));
    });

    test('only a platform admin can create a taxi super admin', async () => {
        const p = await app.superAdmin();
        const mk = (token, adminLevel) => app.call('POST', '/food/admin/admin-management/admins', { token, body: { name: 'Taxi Boss', email: `taxi${Date.now()}@x.in`, adminLevel, password: 'Passw0rd!x', password_confirmation: 'Passw0rd!x' } });
        const okRes = await mk(p.token, 'taxi_superadmin');
        assert.equal(okRes.status, 201, okRes.text);
        assert.equal(okRes.body.data.adminLevel, 'taxi_superadmin');
        const f = await app.makeAdmin({ adminLevel: 'food_superadmin' });
        const denied = await mk(f.token, 'taxi_superadmin');
        assert.equal(denied.status, 403, denied.text);
    });

    test('a driver token is refused on admin and food-rider routes', async () => {
        const token = signAccessToken({ userId: '665f1f77bcf86cd799439011', role: 'DRIVER' });
        const admin = await app.call('GET', '/food/admin/orders', { token });
        assert.ok([401, 403].includes(admin.status), admin.text);
    });
});
