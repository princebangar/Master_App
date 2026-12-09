import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAdminApp } from './helpers/adminHarness.js';
import { EnvSettings, clearEnvSettingsCache } from '../src/core/envSettings/store.js';
import { credentials } from '../src/core/settings/credentials.js';
import { mapSettings } from '../src/core/settings/mapSettings.js';

/** Developer panel > Environment & Keys. Works on a temporary .env file, never the real one. */
describe('developer environment and keys (real app)', () => {
    let app; let token; let admin; let dir; let file;
    before(async () => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-env-'));
        file = path.join(dir, '.env');
        process.env.SERVER_ENV_FILE = file;
        app = await startAdminApp();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.SERVER_ENV_FILE; });
    beforeEach(async () => {
        await app.db.clear();
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        clearEnvSettingsCache(); credentials.invalidateCache(); mapSettings.invalidateCache();
        fs.writeFileSync(file, '# server\r\nPORT=5000\r\nJWT_ACCESS_SECRET=abcdefghijklmnopqrstuvwxyz012345\r\nENCRYPTION_KEY=test-encryption-key\r\n');
        const account = await app.superAdmin({ isDeveloper: true });
        admin = account.token;
        token = (await app.call('POST', '/developer/auth/login', { body: { email: account.admin.email, password: account.password } })).body.data.accessToken;
    });
    const get = (p = '', t = token) => app.call('GET', `/developer/env${p}`, { token: t });
    const put = (body, p = '', t = token) => app.call('PUT', `/developer/env${p}`, { token: t, body });

    test('only a developer session gets in', async () => {
        for (const p of ['', '/server', '/server?reveal=1']) assert.equal((await get(p, admin)).status, 403, p);
        assert.equal((await put({ RAZORPAY_MODE: 'live' }, '', admin)).status, 403);
        assert.equal((await put({ PORT: '6000' }, '/server', admin)).status, 403);
        assert.equal((await app.call('POST', '/developer/env/reload', { token: admin })).status, 403);
    });

    test('keys are stored encrypted, grouped, and come into force; removing one goes back', async () => {
        const r = await put({ RAZORPAY_MODE: 'live', RAZORPAY_LIVE_KEY_ID: 'rzp_live_abc', RAZORPAY_LIVE_KEY_SECRET: 'topsecretvalue', PETPOOJA_APP_KEY: 'pp-key', GOOGLE_MAPS_API_KEY: 'AIzaPanel' });
        assert.equal(r.status, 200, r.text);
        const doc = await EnvSettings.findById('app_env').lean();
        assert.ok(doc.settings.razorpay.RAZORPAY_LIVE_KEY_SECRET);
        assert.ok(doc.settings.petpooja.PETPOOJA_APP_KEY);
        assert.ok(!JSON.stringify(doc).includes('topsecretvalue'));
        const keys = (await get()).body.data.keys;
        assert.deepEqual(keys.RAZORPAY_LIVE_KEY_SECRET, { value: 'topsecretvalue', isOverridden: true });
        const pay = await credentials.razorpay();
        assert.equal(pay.keyId, 'rzp_live_abc');
        assert.equal(pay.keySecret, 'topsecretvalue');
        assert.equal(await mapSettings.getGoogleMapsApiKey(), 'AIzaPanel');
        assert.equal(process.env.PETPOOJA_APP_KEY, 'pp-key');

        assert.equal((await put({ RAZORPAY_LIVE_KEY_ID: '', PETPOOJA_APP_KEY: '' })).status, 200);
        assert.notEqual((await credentials.razorpay()).keyId, 'rzp_live_abc');
        assert.equal(process.env.PETPOOJA_APP_KEY, undefined);
    });

    test('SMS follows the panel once its API key is saved; default OTP switches it off', async () => {
        assert.equal((await credentials.sms()).enabled, false);
        await put({ SMS_INDIA_HUB_API_KEY: 'k', SMS_INDIA_HUB_SENDER_ID: 'AODOIN', SMS_INDIA_HUB_DLT_TEMPLATE_ID: '1', SMS_INDIA_HUB_OTP_TEMPLATE: 'Code ##var##' });
        const on = await credentials.sms();
        assert.equal(on.enabled && on.verified, true);
        await put({ USE_DEFAULT_OTP: 'true' });
        assert.equal((await credentials.sms()).enabled, false);
    });

    test('bad values are refused, and nothing is saved without ENCRYPTION_KEY', async () => {
        for (const body of [{ NOT_A_KEY: 'x' }, { RAZORPAY_MODE: 'demo' }, { OTP_MAX_ATTEMPTS: 'five' }, { RATE_LIMIT_MAX: '0' }, { FIREBASE_SERVICE_ACCOUNT: '{}' }]) {
            assert.equal((await put(body)).status, 400, JSON.stringify(body));
        }
        delete process.env.ENCRYPTION_KEY;
        const r = await put({ EMAIL_PASS: 'pw' });
        assert.equal(r.status, 503);
        assert.match(r.body.message, /ENCRYPTION_KEY/);
        assert.equal(await EnvSettings.countDocuments(), 0);
    });

    test('server .env: secrets masked unless revealed, safe writes only', async () => {
        const masked = (await get('/server')).body.data;
        assert.equal(masked.PORT.value, '5000');
        assert.equal(masked.JWT_ACCESS_SECRET.value, '');
        assert.equal(masked.JWT_ACCESS_SECRET.secretValue, undefined);
        assert.equal((await get('/server?reveal=1')).body.data.JWT_ACCESS_SECRET.secretValue, 'abcdefghijklmnopqrstuvwxyz012345');

        for (const body of [{ ENCRYPTION_KEY: 'new' }, { PORT: 'abc' }, { MONGODB_URI: 'http://x' }, { OTHER: '1' }, { NODE_ENV: 'production' }]) {
            assert.equal((await put(body, '/server')).status, 400, JSON.stringify(body));
        }
        const r = await put({ PORT: '6000', REDIS_ENABLED: 'false', JWT_ACCESS_SECRET: '' }, '/server');
        assert.equal(r.status, 200, r.text);
        const text = fs.readFileSync(file, 'utf8');
        assert.equal(text, '# server\r\nPORT=6000\r\nJWT_ACCESS_SECRET=abcdefghijklmnopqrstuvwxyz012345\r\nENCRYPTION_KEY=test-encryption-key\r\nREDIS_ENABLED=false\r\n');
        assert.match(fs.readFileSync(`${file}.previous`, 'utf8'), /PORT=5000/);
        assert.equal((await app.call('POST', '/developer/env/reload', { token })).status, 400); // not under PM2 here
    });
});
