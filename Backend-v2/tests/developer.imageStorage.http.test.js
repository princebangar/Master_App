import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startAdminApp } from './helpers/adminHarness.js';
import { clearEnvSettingsCache } from '../src/core/envSettings/store.js';
import { clearUploadProviderCache, UploadSettings } from '../src/core/files/cloudinary.js';
import { createFileStorage, keyFromReference } from '../src/core/files/storage.js';
import { AuditLog } from '../src/core/audit/audit.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4n82AFWEXHbQSAJyVWoGKC0UPAAAAAElFTkSuQmCC', 'base64');
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40, 3)]);

/** Developer panel > Image Storage, and the storage that follows it. */
describe('developer image storage (real app)', () => {
    let app; let token; let admin;
    before(async () => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        app = await startAdminApp();
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        process.env.ENCRYPTION_KEY = 'test-encryption-key';
        for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) delete process.env[k];
        clearEnvSettingsCache(); clearUploadProviderCache();
        const account = await app.superAdmin({ isDeveloper: true });
        admin = account.token;
        token = (await app.call('POST', '/developer/auth/login', { body: { email: account.admin.email, password: account.password } })).body.data.accessToken;
    });
    const get = (t = token) => app.call('GET', '/developer/image-storage', { token: t });
    const put = (body, t = token) => app.call('PUT', '/developer/image-storage', { token: t, body });

    test('only a developer session gets in', async () => {
        assert.equal((await get(admin)).status, 403);
        assert.equal((await put({ provider: 'local' }, admin)).status, 403);
        assert.equal((await app.call('POST', '/developer/image-storage/test', { token: admin })).status, 403);
    });

    test('the disk is the default, and Cloudinary cannot be chosen before its keys are saved', async () => {
        const r = (await get()).body.data;
        assert.equal(r.provider, 'local');
        assert.equal(r.cloudinaryConfigured, false);
        assert.ok(r.localUploadDir);
        assert.equal((await put({ provider: 'cloudinary' })).status, 400);
        assert.equal((await put({ provider: 'elsewhere' })).status, 400);
        assert.equal((await app.call('POST', '/developer/image-storage/test', { token })).status, 400);
        assert.equal((await put({ provider: 'local' })).status, 200);
    });

    test('with keys saved the choice is kept, and the keys are checked first', async () => {
        const saved = await app.call('PUT', '/developer/env', { token, body: { CLOUDINARY_CLOUD_NAME: 'democloud', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' } });
        assert.equal(saved.status, 200, saved.text);
        assert.deepEqual((({ cloudinaryConfigured, cloudName }) => ({ cloudinaryConfigured, cloudName }))((await get()).body.data), { cloudinaryConfigured: true, cloudName: 'democloud' });
        // no network in tests: Cloudinary cannot be reached, so the switch is refused and nothing is saved
        const realFetch = globalThis.fetch;
        const cloudReply = (reply) => { globalThis.fetch = (url, init) => (String(url).includes('api.cloudinary.com') ? Promise.resolve(reply()) : realFetch(url, init)); }; // the test client uses fetch too
        cloudReply(() => new Response(JSON.stringify({ error: { message: 'Invalid api_key' } }), { status: 401 }));
        try {
            assert.equal((await put({ provider: 'cloudinary' })).status, 400);
            assert.equal((await get()).body.data.provider, 'local');
            cloudReply(() => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
            assert.equal((await put({ provider: 'cloudinary' })).status, 200);
        } finally { globalThis.fetch = realFetch; }
        assert.equal((await get()).body.data.provider, 'cloudinary');
        assert.equal((await UploadSettings.findById('upload').lean()).provider, 'cloudinary');
        assert.ok(JSON.stringify(await AuditLog.find({}).lean()).includes('developer.image_storage'));
    });
});

describe('storage with Cloudinary chosen', () => {
    let dir;
    before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cdn-')); });
    after(async () => { await fs.rm(dir, { recursive: true, force: true }); });
    const fakeCloud = ({ on = true, fail = false } = {}) => {
        const calls = { uploads: [], destroyed: [] };
        return {
            calls,
            enabled: async () => on,
            cloudName: () => 'democloud',
            url: (key) => `https://res.cloudinary.com/democloud/image/upload/${key.slice('public/cdn/'.length)}`,
            upload: async (buffer, id) => { if (fail) throw new Error('down'); calls.uploads.push({ id, size: buffer.length }); },
            destroy: async (id) => { calls.destroyed.push(id); },
        };
    };

    test('public pictures go to Cloudinary, their link and key round-trip, and removing destroys the remote copy', async () => {
        const cloud = fakeCloud();
        const storage = createFileStorage({ root: dir, publicBaseUrl: 'https://x.test', cloud });
        const a = await storage.put({ buffer: PNG, folder: 'food/menu' });
        assert.match(a.key, /^public\/cdn\/food\/menu\/[a-f0-9]{32}\.webp$/);
        assert.equal(a.url, `https://res.cloudinary.com/democloud/image/upload/${a.key.slice('public/cdn/'.length)}`);
        assert.equal(storage.publicUrl(a.key), a.url);
        assert.equal(keyFromReference(a.url, storage), a.key);
        assert.equal(keyFromReference(a.url.replace('/upload/', '/upload/v123/'), storage), a.key);
        assert.equal(keyFromReference(a.url.replace('democloud', 'othercloud'), storage), null);
        assert.equal(keyFromReference(a.url.replace('.webp', '.svg'), storage), null);
        await storage.remove(a.key);
        assert.deepEqual(cloud.calls.destroyed, [a.key.slice('public/cdn/'.length).replace(/\.webp$/, '')]);
    });

    test('documents, PDFs and a folder called cdn stay on this server', async () => {
        const cloud = fakeCloud();
        const storage = createFileStorage({ root: dir, publicBaseUrl: 'https://x.test', cloud });
        const doc = await storage.put({ buffer: PNG, folder: 'kyc', visibility: 'private' });
        const pdf = await storage.put({ buffer: PDF, folder: 'kyc' });
        assert.ok(doc.key.startsWith('private/') && pdf.key.startsWith('public/kyc/'));
        assert.equal(cloud.calls.uploads.length, 0);
        const l = await storage.put({ buffer: PNG, folder: 'cdn/x' }); // would pass for a Cloudinary key if the folder were kept
        assert.equal(cloud.calls.uploads.length, 1);
        assert.match(cloud.calls.uploads[0].id, /^x-cdn\/x\//);
        const off = createFileStorage({ root: dir, publicBaseUrl: 'https://x.test', cloud: fakeCloud({ on: false }) });
        const local = await off.put({ buffer: PNG, folder: 'cdn/x' });
        assert.match(local.key, /^public\/local-cdn\/x\//);
        assert.ok(l.key.startsWith('public/cdn/x-cdn/'));
    });

    test('when Cloudinary fails the picture is saved on the server, and with it off nothing is sent', async () => {
        const down = createFileStorage({ root: dir, publicBaseUrl: 'https://x.test', cloud: fakeCloud({ fail: true }) });
        const a = await down.put({ buffer: PNG, folder: 'food' });
        assert.match(a.key, /^public\/food\/[a-f0-9]{32}\.webp$/);
        assert.ok(a.url.startsWith('https://x.test/api/v1/files/public/food/'));
        const cloud = fakeCloud({ on: false });
        await createFileStorage({ root: dir, publicBaseUrl: 'https://x.test', cloud }).put({ buffer: PNG, folder: 'food' });
        assert.equal(cloud.calls.uploads.length, 0);
    });
});
