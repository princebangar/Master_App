import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAdminApp } from './helpers/adminHarness.js';
import { EnvSettings, envSettings, clearEnvSettingsCache } from '../src/core/envSettings/store.js';
import { migrateEnvToDb } from '../scripts/migrateEnvToDb.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';

/** `npm run env:to-db`: the panel's keys move from the two .env files into the database. Works on temporary files. */
describe('copy .env keys into the database', () => {
    let app; let dir; let files; let lines;
    const log = (line) => lines.push(line);
    before(async () => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-to-db-'));
        files = { backendFile: path.join(dir, 'backend.env'), frontendFile: path.join(dir, 'frontend.env') };
        fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ project_id: 'p', client_email: 'a@p', private_key: 'PRIVATE' }));
        fs.writeFileSync(files.backendFile, 'MONGODB_URI=mongodb://nope\nJWT_ACCESS_SECRET=secretsecretsecret\nRAZORPAY_KEY_ID=rzp_test_x\nFIREBASE_API_KEY=webkey\nFIREBASE_SERVICE_ACCOUNT_PATH=account.json\n');
        fs.writeFileSync(files.frontendFile, 'VITE_API_BASE_URL=http://x\nVITE_FIREBASE_VAPID_KEY=vapid\nVITE_FIREBASE_API_KEY=ignored-backend-wins\n');
        app = await startAdminApp();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
    beforeEach(async () => { await app.db.clear(); clearEnvSettingsCache(); lines = []; });

    test('a dry run writes nothing and prints no value', async () => {
        const r = await migrateEnvToDb({ ...files, log });
        assert.deepEqual(r.add.sort(), ['FIREBASE_SERVICE_ACCOUNT', 'RAZORPAY_KEY_ID', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_VAPID_KEY']);
        assert.equal(await EnvSettings.countDocuments(), 0);
        assert.ok(!/rzp_test_x|webkey|PRIVATE|secretsecret/.test(lines.join('\n')));
    });

    test('--apply saves only panel keys, encrypted; the public env then serves them', async () => {
        await migrateEnvToDb({ ...files, apply: true, log });
        const keys = await envSettings();
        assert.equal(keys.VITE_FIREBASE_API_KEY, 'webkey');
        assert.equal(JSON.parse(keys.FIREBASE_SERVICE_ACCOUNT).private_key, 'PRIVATE');
        assert.ok(!('MONGODB_URI' in keys) && !('JWT_ACCESS_SECRET' in keys));
        assert.ok(!JSON.stringify(await EnvSettings.findById('app_env').lean()).includes('rzp_test_x'));
        const served = (await app.call('GET', '/env/public')).body.data;
        assert.equal(served.FIREBASE_API_KEY, 'webkey');
        assert.equal(served.FIREBASE_VAPID_KEY, 'vapid');
        assert.ok(!/PRIVATE|rzp_test_x/.test(JSON.stringify(served)));
    });

    test('--clean leaves only startup keys, keeps a backup, and never drops an unsaved value', async () => {
        const copy = { backendFile: path.join(dir, 'clean-backend.env'), frontendFile: path.join(dir, 'clean-frontend.env') };
        fs.copyFileSync(files.backendFile, copy.backendFile);
        fs.copyFileSync(files.frontendFile, copy.frontendFile);
        const before = fs.readFileSync(copy.backendFile, 'utf8');
        await PlatformProfile.create({ _id: 'platform', integrations: { razorpay: { keyId: 'rzp_live_panel' } } });
        const r = await migrateEnvToDb({ ...copy, apply: true, clean: true, log });
        assert.deepEqual(r.clash, ['RAZORPAY_KEY_ID']);
        assert.ok(!('RAZORPAY_KEY_ID' in await envSettings()));
        const backend = fs.readFileSync(copy.backendFile, 'utf8');
        assert.match(backend, /MONGODB_URI=/);
        assert.match(backend, /JWT_ACCESS_SECRET=/);
        assert.match(backend, /RAZORPAY_KEY_ID=rzp_test_x/);
        assert.doesNotMatch(backend, /FIREBASE_/);
        const frontend = fs.readFileSync(copy.frontendFile, 'utf8');
        assert.match(frontend, /VITE_API_BASE_URL=/);
        assert.match(frontend, /ignored-backend-wins/); // another value than the saved one: not thrown away
        assert.doesNotMatch(frontend, /VAPID/);
        assert.equal(fs.readFileSync(`${copy.backendFile}.before-db`, 'utf8'), before);
        assert.ok(!/rzp_test_x|webkey|PRIVATE/.test(lines.join('\n')));
    });

    test('a saved value is kept unless --overwrite', async () => {
        await migrateEnvToDb({ ...files, apply: true, log });
        fs.appendFileSync(files.backendFile, 'RAZORPAY_KEY_ID=rzp_test_new\n');
        assert.ok((await migrateEnvToDb({ ...files, apply: true, log })).kept.includes('RAZORPAY_KEY_ID'));
        assert.equal((await envSettings()).RAZORPAY_KEY_ID, 'rzp_test_x');
        await migrateEnvToDb({ ...files, apply: true, overwrite: true, log });
        assert.equal((await envSettings()).RAZORPAY_KEY_ID, 'rzp_test_new');
    });
});
