import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { TaxiCancelReason } from '../../src/verticals/taxi/domains/catalog/cancelReasons.js';
import { AuditLog } from '../../src/core/audit/audit.js';

describe('taxi cancel reasons (real app, real replica set)', () => {
    let app; let boss; let reader; let writer; let foodAdmin; let userToken;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        boss = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
        reader = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.read'] });
        writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.write'] });
        foodAdmin = await app.makeAdmin({ adminLevel: 'food_superadmin' });
        const c = await Customer.create({ phone: '9400000002', name: 'Asha' });
        userToken = (await sessions.issue({ userId: String(c._id), role: 'USER' })).accessToken;
    });
    const A = (a, m, p, body) => app.call(m, `/taxi/admin/cancel-reasons${p}`, { token: a.token, body });

    test('an empty list is filled once with defaults, per user type, and the public list shows active ones only', async () => {
        const all = (await A(boss, 'GET', '')).body.data.results;
        assert.ok(all.filter((r) => r.userType === 'user').length >= 3 && all.filter((r) => r.userType === 'driver').length >= 3);
        assert.equal((await A(boss, 'GET', '')).body.data.results.length, all.length, 'not seeded twice');
        await A(boss, 'PATCH', `/${all[0].id}`, { active: false });
        const pub = (await app.call('GET', '/taxi/cancel-reasons?userType=user')).body.data.results;
        assert.ok(pub.every((r) => r.userType === 'user' && r.active));
        assert.ok(!pub.some((r) => r.id === all[0].id));
    });
    test('create, edit, delete; a duplicate is 409; a short reason is 400; each write is audited', async () => {
        const made = await A(boss, 'POST', '', { reason: 'Driver rude on call', userType: 'user' });
        assert.equal(made.status, 201);
        const id = made.body.data.id;
        assert.equal((await A(boss, 'POST', '', { reason: 'Driver rude on call', userType: 'user' })).status, 409);
        assert.equal((await A(boss, 'POST', '', { reason: 'ab', userType: 'user' })).status, 400);
        assert.equal((await A(boss, 'POST', '', { reason: 'Driver rude on call', userType: 'driver' })).status, 201, 'same text for the other type is fine');
        assert.equal((await A(boss, 'PATCH', `/${id}`, { reason: 'Driver was rude' })).body.data.reason, 'Driver was rude');
        assert.equal((await A(boss, 'DELETE', `/${id}`)).status, 200);
        assert.equal((await A(boss, 'DELETE', `/${id}`)).status, 404);
        assert.equal(await TaxiCancelReason.countDocuments({ reason: 'Driver was rude' }), 0);
        assert.ok(await AuditLog.countDocuments({ action: /taxi\.cancel_reason\./ }) >= 3);
    });
    test('who may do what: no token 401, food admin 403, reader reads but cannot write, customer token 403 on admin routes', async () => {
        assert.equal((await app.call('GET', '/taxi/admin/cancel-reasons')).status, 401);
        assert.equal((await A(foodAdmin, 'GET', '')).status, 403);
        assert.equal((await A(reader, 'GET', '')).status, 200);
        assert.equal((await A(reader, 'POST', '', { reason: 'Nope nope', userType: 'user' })).status, 403);
        assert.equal((await A(writer, 'POST', '', { reason: 'Writer reason', userType: 'driver' })).status, 201);
        assert.equal((await app.call('POST', '/taxi/admin/cancel-reasons', { token: userToken, body: { reason: 'Hack hack', userType: 'user' } })).status, 403);
    });
});
