import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { makeRestaurant } from './helpers/foodFactories.js';
import { FoodRestaurant } from '../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodZone } from '../src/verticals/food/domains/admin/pricingConfig.models.js';
import { ShowcaseItem } from '../src/core/content/cms.models.js';
import { AuditLog } from '../src/core/audit/audit.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const point = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const INDORE = { lat: 22.72, lng: 75.86 };
const DELHI = { lat: 28.6, lng: 77.2 };
const NOWHERE = { lat: 0, lng: 0 };

describe('home banners: the words, zone-wise reads, restaurant-linked banners (real app, real replica set)', () => {
    let app; let sa; let indore; let delhi; let indoreRest; let delhiRest;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([FoodRestaurant.init(), ShowcaseItem.init(), AuditLog.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        indore = await FoodZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) });
        delhi = await FoodZone.create({ name: 'Delhi', coordinates: box(28.4, 28.8, 77.0, 77.4) });
        indoreRest = await makeRestaurant({ restaurantName: 'Indore Biryani', location: point(INDORE.lng, INDORE.lat), zoneId: indore._id });
        delhiRest = await makeRestaurant({ restaurantName: 'Delhi Kebabs', location: point(DELHI.lng, DELHI.lat), zoneId: delhi._id });
    });

    const create = (body) => app.call('POST', '/food/showcase-items', { token: sa.token, body: { title: 'Heading', imageUrl: '/api/v1/files/public/showcase/x.webp', module: 'food', ...body } });
    const read = async (at) => {
        const q = at ? `?lat=${at.lat}&lng=${at.lng}` : '';
        const r = await app.call('GET', `/food/showcase-items/public${q}`);
        assert.equal(r.status, 200, r.text);
        return r.body.data.banners.map((b) => b.title).sort();
    };
    const add = async (title, over = {}) => { const r = await create({ title, ...over }); assert.equal(r.status, 201, r.text); return r.body.data.banner; };

    test('the words and their layout are saved and come back as set', async () => {
        const b = await add('Biryani Fest', { label: 'Layered slow', badge: 'FEST', ctaText: 'Order now', textPosition: 'bottom-right', textColor: '#111111', accentColor: '#E23744', overlay: 'light', showCountdown: true });
        assert.equal(b.label, 'Layered slow'); assert.equal(b.badge, 'FEST'); assert.equal(b.ctaText, 'Order now');
        assert.equal(b.textPosition, 'bottom-right'); assert.equal(b.textColor, '#111111'); assert.equal(b.accentColor, '#E23744');
        assert.equal(b.overlay, 'light'); assert.equal(b.showCountdown, true);
        const shown = (await app.call('GET', `/food/showcase-items/public?lat=${INDORE.lat}&lng=${INDORE.lng}`)).body.data.banners[0];
        assert.equal(shown.textPosition, 'bottom-right'); assert.equal(shown.badge, 'FEST'); assert.equal(shown.overlay, 'light');
    });

    test('a banner saved without any of it gets the defaults (words left, gradient wash, white text, no countdown)', async () => {
        const b = await add('Plain');
        assert.equal(b.textPosition, 'center-left'); assert.equal(b.overlay, 'gradient'); assert.equal(b.textColor, '#FFFFFF');
        assert.equal(b.showCountdown, false); assert.equal(b.badge, '');
    });

    test('the panel sends everything as text: the countdown tick arrives as "true"', async () => {
        const b = await add('From the form', { showCountdown: 'true', endDate: new Date(Date.now() + 36e5).toISOString() });
        assert.equal(b.showCountdown, true);
    });

    test('validation: an unknown position or wash, a colour that is not #RRGGBB, an over-long badge', async () => {
        assert.equal((await create({ textPosition: 'middle' })).status, 400);
        assert.equal((await create({ overlay: 'sparkle' })).status, 400);
        assert.equal((await create({ textColor: 'red' })).status, 400);
        assert.equal((await create({ accentColor: '#12345' })).status, 400);
        assert.equal((await create({ badge: 'x'.repeat(31) })).status, 400);
    });

    test('zone-wise: a customer sees their zone\'s banners and the every-zone ones, never another zone\'s', async () => {
        await add('Everywhere');
        await add('Indore only', { zoneId: String(indore._id) });
        await add('Delhi only', { zoneId: String(delhi._id) });
        assert.deepEqual(await read(INDORE), ['Everywhere', 'Indore only']);
        assert.deepEqual(await read(DELHI), ['Delhi only', 'Everywhere']);
    });

    test('no location, or a place in no zone: only the every-zone banners (another zone\'s banner never leaks)', async () => {
        await add('Everywhere');
        await add('Indore only', { zoneId: String(indore._id) });
        assert.deepEqual(await read(null), ['Everywhere']);
        assert.deepEqual(await read(NOWHERE), ['Everywhere']);
    });

    test('a banner pointing to a restaurant is for where that restaurant delivers', async () => {
        const b = await add('Indore Biryani banner');
        const linked = await app.call('PATCH', `/food/showcase-items/${b.id}/link-restaurants`, { token: sa.token, body: { restaurantIds: [String(indoreRest._id)] } });
        assert.equal(linked.status, 200, linked.text);
        assert.deepEqual(await read(INDORE), ['Indore Biryani banner']);
        assert.deepEqual(await read(DELHI), [], 'a Delhi customer cannot order from an Indore restaurant');
        assert.deepEqual(await read(null), ['Indore Biryani banner'], 'no place known yet: nothing to rule it out');
        void delhiRest;
    });

    test('switched off, not started yet, or past its end: not shown', async () => {
        const off = await add('Off');
        await app.call('PATCH', `/food/showcase-items/${off.id}/status`, { token: sa.token, body: { isActive: false } });
        await add('Not yet', { startDate: new Date(Date.now() + 36e5).toISOString() });
        await add('Over', { endDate: new Date(Date.now() - 36e5).toISOString() });
        await add('Live', { endDate: new Date(Date.now() + 36e5).toISOString() });
        assert.deepEqual(await read(INDORE), ['Live']);
    });

    test('only an admin can create one', async () => {
        const r = await app.call('POST', '/food/showcase-items', { body: { title: 'x', imageUrl: '/api/v1/files/public/showcase/x.webp' } });
        assert.ok([401, 403].includes(r.status), `got ${r.status}`);
    });
});
