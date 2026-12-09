import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { PlatformProfile } from '../src/core/settings/platformProfile.model.js';
import { createFileStorage } from '../src/core/files/storage.js';

/** The pictures behind the customer app's home tabs: set by the admin, handed to the app by the public config, stored in high definition. */
describe('customer app home pictures', () => {
    let db; let server; let base;
    before(async () => {
        db = await startTestDb();
        server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }) }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });
    beforeEach(async () => { await db.clear(); });

    test('nothing set: the public config gives empty links (the app then shows a colour gradient)', async () => {
        const body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.heroImages, { food: '', rides: '', dailyneeds: '' });
    });

    test('what the admin saved comes back per tab; a site path becomes a full link', async () => {
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.foodHeroUrl': 'https://cdn.example.com/food.webp', 'customerApp.ridesHeroUrl': '/api/v1/files/public/platform/customer-app/r.webp' } }, { upsert: true });
        const body = await (await fetch(`${base}/app-config`)).json();
        assert.equal(body.data.heroImages.food, 'https://cdn.example.com/food.webp');
        assert.match(body.data.heroImages.rides, /^http:\/\/127\.0\.0\.1:\d+\/api\/v1\/files\/public\/platform\/customer-app\/r\.webp$/);
        assert.equal(body.data.heroImages.dailyneeds, '');
        assert.equal(body.data.walletEnabled, true, 'the wallet switch is still in the same answer');
    });

    test('rides tiles: all four are on until the admin switches one off; the answer says which', async () => {
        let body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.rideServices, { bikeTaxi: true, parcel: true, outstation: true, rental: true });
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.rideServices.rental': false, 'customerApp.rideServices.outstation': false } }, { upsert: true });
        body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.rideServices, { bikeTaxi: true, parcel: true, outstation: false, rental: false });
        assert.deepEqual(body.data.enabledServices, { food: true, rides: true, dailyneeds: true, services: true });
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.enabledServices.rides': false, 'customerApp.enabledServices.services': false } }, { upsert: true });
        body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.enabledServices, { food: true, rides: false, dailyneeds: true, services: false });
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.enabledServices.rides': true, 'customerApp.enabledServices.services': true } });
    });

    test('home page footer: built-in words until the admin sets them; what they save comes back; switched off is reported', async () => {
        let body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.footer, { enabled: true, brand: 'aodo', food: 'Great food, delivered to your door.', dailyneeds: 'Fresh essentials, delivered to your doorstep.', rides: 'Safe rides, wherever you are going.' });
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.footerBrand': 'Acme', 'customerApp.footerDailyneedsTagline': 'Everything for home.' } }, { upsert: true });
        body = await (await fetch(`${base}/app-config`)).json();
        assert.equal(body.data.footer.brand, 'Acme');
        assert.equal(body.data.footer.dailyneeds, 'Everything for home.');
        assert.equal(body.data.footer.food, 'Great food, delivered to your door.', 'a tagline left empty keeps its built-in words');
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: { 'customerApp.footerEnabled': false } });
        body = await (await fetch(`${base}/app-config`)).json();
        assert.equal(body.data.footer.enabled, false);
    });

    test('log in / sign up screens: nothing set gives empty values; what the admin saved comes back, sign up falls back to the log in picture, a bad colour is dropped', async () => {
        let body = await (await fetch(`${base}/app-config`)).json();
        assert.deepEqual(body.data.auth, { loginImage: '', signupImage: '', verifyImage: '', primaryColor: '', buttonFrom: '', buttonTo: '' });
        assert.deepEqual(body.data.legal, { terms: false, privacy: false });
        await PlatformProfile.updateOne({ _id: 'platform' }, { $set: {
            'customerApp.loginImageUrl': 'https://cdn.example.com/login.webp', 'customerApp.authPrimaryColor': '#E53935',
            'customerApp.verifyImageUrl': 'https://cdn.example.com/verify.webp', 'customerApp.authButtonFrom': '#10B981', 'customerApp.authButtonTo': 'not-a-colour',
            'legal.terms': '<p>Our terms</p>', 'legal.privacy': '<p> </p>',
        } }, { upsert: true });
        body = await (await fetch(`${base}/app-config`)).json();
        assert.equal(body.data.auth.loginImage, 'https://cdn.example.com/login.webp');
        assert.equal(body.data.auth.signupImage, 'https://cdn.example.com/login.webp');
        assert.equal(body.data.auth.verifyImage, 'https://cdn.example.com/verify.webp');
        assert.equal(body.data.auth.primaryColor, '#E53935');
        assert.equal(body.data.auth.buttonFrom, '#10B981');
        assert.equal(body.data.auth.buttonTo, '');
        assert.deepEqual(body.data.legal, { terms: true, privacy: false }, 'a page with only tags and spaces counts as empty');
    });

    test('hd storage keeps a large picture large and sharp; the normal path still shrinks it', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hero-'));
        try {
            const storage = createFileStorage({ root: dir, publicBaseUrl: 'http://x' });
            const big = await sharp({ create: { width: 2400, height: 1500, channels: 3, background: '#e53935' } }).jpeg().toBuffer();
            const normal = await storage.put({ buffer: big, folder: 'misc' });
            const hd = await storage.put({ buffer: big, folder: 'platform/customer-app', hd: true });
            const wN = (await sharp(await fs.readFile(path.join(dir, normal.key))).metadata()).width;
            const wH = (await sharp(await fs.readFile(path.join(dir, hd.key))).metadata()).width;
            assert.equal(wN, 1600);
            assert.equal(wH, 2400);
            assert.equal(hd.mime, 'image/webp');
        } finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
});
