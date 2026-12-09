import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';

/** Master > Platform settings > Push notifications: the Firebase service account is saved, shown (never its key) and removed here. */
describe('Firebase service account in Master (real app)', () => {
    let app; let sa;
    const envBefore = { path: process.env.FIREBASE_SERVICE_ACCOUNT_PATH, json: process.env.FIREBASE_SERVICE_ACCOUNT_JSON, gac: process.env.GOOGLE_APPLICATION_CREDENTIALS };
    before(async () => {
        // No server file either, so "nothing anywhere" is what the page sees until one is saved.
        process.env.FIREBASE_SERVICE_ACCOUNT_PATH = ''; process.env.FIREBASE_SERVICE_ACCOUNT_JSON = ''; process.env.GOOGLE_APPLICATION_CREDENTIALS = '';
        app = await startAdminApp();
    }, { timeout: 180000 });
    after(async () => {
        await app?.stop();
        process.env.FIREBASE_SERVICE_ACCOUNT_PATH = envBefore.path ?? ''; process.env.FIREBASE_SERVICE_ACCOUNT_JSON = envBefore.json ?? ''; process.env.GOOGLE_APPLICATION_CREDENTIALS = envBefore.gac ?? '';
    });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });

    const account = { type: 'service_account', project_id: 'demo-proj', client_email: 'push@demo-proj.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' };
    const get = () => app.call('GET', '/platform/settings/profile/firebase', { token: sa.token });

    test('nothing saved: says so; saving shows who it is for and never the key; removing goes back to nothing', async () => {
        let r = await get();
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data, { saved: null, inUse: { source: 'none' } });

        r = await app.call('PUT', '/platform/settings/profile/firebase', { token: sa.token, body: { serviceAccount: JSON.stringify(account) } });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.saved.project_id, 'demo-proj');
        assert.equal(r.body.data.inUse.source, 'master');
        assert.ok(!r.text.includes('PRIVATE KEY'));
        assert.equal((await get()).body.data.inUse.client_email, account.client_email);

        r = await app.call('DELETE', '/platform/settings/profile/firebase', { token: sa.token });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.data, { saved: null, inUse: { source: 'none' } });
    });

    test('junk is refused and nothing is stored; no sign-in, no access', async () => {
        assert.equal((await app.call('PUT', '/platform/settings/profile/firebase', { token: sa.token, body: { serviceAccount: '{"type":"x"}' } })).status, 400);
        assert.equal((await app.call('PUT', '/platform/settings/profile/firebase', { token: sa.token, body: {} })).status, 400);
        assert.equal((await get()).body.data.saved, null);
        assert.ok([401, 403].includes((await app.call('GET', '/platform/settings/profile/firebase')).status));
        assert.ok([401, 403].includes((await app.call('DELETE', '/platform/settings/profile/firebase')).status));
    });
});
