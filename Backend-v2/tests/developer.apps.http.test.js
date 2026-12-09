import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { AppVault } from '../src/core/appVault/routes.js';
import { AuditLog } from '../src/core/audit/audit.js';

/** Developer panel > Mobile App Keys. */
describe('developer mobile app keys (real app)', () => {
    let app; let token; let admin;
    before(async () => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        app = await startAdminApp();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        const account = await app.superAdmin({ isDeveloper: true });
        admin = account.token;
        token = (await app.call('POST', '/developer/auth/login', { body: { email: account.admin.email, password: account.password } })).body.data.accessToken;
    });
    const list = async () => (await app.call('GET', '/developer/apps', { token })).body.data.apps;
    const put = (body, id = 'user', t = token) => app.call('PUT', `/developer/apps/${id}`, { token: t, body });
    const history = async (id = 'user') => (await app.call('GET', `/developer/apps/${id}/history`, { token })).body.data.history;

    test('only a developer session gets in', async () => {
        for (const p of ['', '/user/history']) assert.equal((await app.call('GET', `/developer/apps${p}`, { token: admin })).status, 403, p);
        assert.equal((await put({ fields: { keyAlias: 'x' } }, 'user', admin)).status, 403);
        assert.equal((await app.call('GET', '/developer/apps')).status, 401);
    });

    test('values are stored encrypted and read back, each app on its own', async () => {
        const r = await put({ fields: { storePassword: 'store-secret-1', keyAlias: 'upload' }, custom: [{ label: 'Play console', value: 'play-secret' }] });
        assert.equal(r.status, 200, r.text);
        const stored = JSON.stringify(await AppVault.findById('user').lean());
        for (const secret of ['store-secret-1', 'play-secret']) assert.ok(!stored.includes(secret), secret);
        const [user, driver] = await list();
        assert.equal(user.fields.storePassword, 'store-secret-1');
        assert.deepEqual(user.custom, [{ label: 'Play console', value: 'play-secret' }]);
        assert.equal(driver.fields.storePassword, '');
        const log = JSON.stringify(await AuditLog.find({}).lean());
        assert.ok(log.includes('developer.app_keys_update'));
        assert.ok(!log.includes('store-secret-1') && !log.includes('play-secret'));
    });

    test('a replaced or removed value is kept in the history', async () => {
        await put({ fields: { keyPassword: 'first' }, custom: [{ label: 'A', value: 'a1' }, { label: 'B', value: 'b1' }] });
        assert.deepEqual((await put({ fields: { keyPassword: 'first' }, custom: [{ label: 'A', value: 'a1' }, { label: 'B', value: 'b1' }] })).body.data.changed, []);
        await put({ fields: { keyPassword: 'second' }, custom: [{ label: 'A', value: 'a2' }] });
        await put({ fields: { keyPassword: '' } });
        const [user] = await list();
        assert.equal(user.fields.keyPassword, '');
        assert.deepEqual(user.custom, [{ label: 'A', value: 'a2' }]);
        assert.deepEqual((await history()).map((h) => `${h.label}=${h.value}`).sort(), ['A=a1', 'B=b1', 'keyPassword=first', 'keyPassword=second']);
    });

    test('with another ENCRYPTION_KEY nothing saved is lost', async () => {
        await put({ fields: { storePassword: 'keep-me' }, custom: [{ label: 'A', value: 'a1' }] });
        process.env.ENCRYPTION_KEY = 'another-key';
        const [user] = await list();
        assert.deepEqual(user.unreadable, ['storePassword', 'A']);
        await put({ fields: { storePassword: '', keyAlias: 'upload' }, custom: [] });
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        const [back] = await list();
        assert.equal(back.fields.storePassword, 'keep-me');
        assert.deepEqual(back.custom, [{ label: 'A', value: 'a1' }]);
    });

    test('bad input is refused', async () => {
        assert.equal((await put({ fields: { unknown: 'x' } })).status, 400);
        assert.equal((await put({ fields: { googleServicesJson: 'not json' } })).status, 400);
        assert.equal((await put({ custom: [{ label: 'A', value: '1' }, { label: 'a', value: '2' }] })).status, 400);
        assert.equal((await put({ fields: { keyAlias: 'x' } }, 'nope')).status, 404);
    });
});
