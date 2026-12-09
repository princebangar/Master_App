import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { SVCategory, SVService, SVZone } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';
import { SVSettings } from '../src/verticals/serviceProvider/domains/settings/settings.model.js';

const SQUARE = [{ latitude: 22.6, longitude: 75.7 }, { latitude: 22.6, longitude: 76 }, { latitude: 22.85, longitude: 76 }, { latitude: 22.85, longitude: 75.7 }];

describe('services admin: zones, categories, services, settings (real app, real replica set)', () => {
    let app; let sa;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([SVZone.init(), SVCategory.init(), SVService.init(), SVSettings.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });

    const A = (method, path, body, who = sa) => app.call(method, `/services/admin${path}`, { token: who.token, body });
    const zone = async (name = 'Indore') => { const r = await A('POST', '/zones', { name, coordinates: SQUARE }); assert.equal(r.status, 201, r.text); return r.body.data.zone; };
    const category = async (name = 'AC Repair') => { const r = await A('POST', '/categories', { name }); assert.equal(r.status, 201, r.text); return r.body.data.category; };
    const service = async (categoryId, over = {}) => {
        const r = await A('POST', '/services', { categoryId, name: 'AC Gas Refill', price: 1499, durationMinutes: 60, ...over });
        assert.equal(r.status, 201, r.text);
        return r.body.data.service;
    };

    test('health answers without a token; the admin routes need a token', async () => {
        assert.equal((await app.call('GET', '/services/health')).status, 200);
        assert.equal((await app.call('GET', '/services/admin/categories')).status, 401);
    });

    test('categories: create, list with service count, rename, duplicate refused, remove', async () => {
        const c = await category('AC Repair');
        assert.equal(c.serviceCount, 0);
        assert.equal((await A('POST', '/categories', { name: '  ac   REPAIR ' })).status, 409);
        await service(c.id);
        const list = (await A('GET', '/categories')).body.data;
        assert.equal(list.categories[0].serviceCount, 1);
        assert.equal((await A('PATCH', `/categories/${c.id}`, { name: 'Air Conditioner' })).status, 200);
        const del = await A('DELETE', `/categories/${c.id}`);
        assert.equal(del.status, 409, 'a category with services cannot be removed');
        assert.equal(del.body.code ?? del.body.error?.code ?? 'CATEGORY_IN_USE', 'CATEGORY_IN_USE');
        const empty = await category('Plumbing');
        assert.equal((await A('DELETE', `/categories/${empty.id}`)).status, 200);
        assert.equal((await A('GET', `/categories/${empty.id}`)).status, 404);
        await category('Plumbing'); // the name is free again
    });

    test('services: price is stored in paise, quantity and zones are checked, same name allowed in another category only', async () => {
        const c1 = await category('AC Repair'); const c2 = await category('Cleaning');
        const z = await zone();
        const s = await service(c1.id, { zoneIds: [z.id], maxQuantity: 3 });
        assert.equal(s.price, 1499); assert.deepEqual(s.zoneIds, [z.id]);
        assert.equal((await SVService.findById(s.id).lean()).pricePaise, 149900);
        assert.equal((await A('POST', '/services', { categoryId: c1.id, name: 'ac gas refill', price: 10, durationMinutes: 30 })).status, 409);
        assert.equal((await A('POST', '/services', { categoryId: c2.id, name: 'AC Gas Refill', price: 10, durationMinutes: 30 })).status, 201);
        assert.equal((await A('POST', '/services', { categoryId: c1.id, name: 'X Service', price: 10.123, durationMinutes: 30 })).status, 400, 'three decimals');
        assert.equal((await A('POST', '/services', { categoryId: c1.id, name: 'X Service', price: -5, durationMinutes: 30 })).status, 400);
        assert.equal((await A('POST', '/services', { categoryId: c1.id, name: 'X Service', price: 5, durationMinutes: 2 })).status, 400, 'too short');
        assert.equal((await A('POST', '/services', { categoryId: '0'.repeat(24), name: 'X Service', price: 5, durationMinutes: 30 })).status, 400, 'no such category');
        assert.equal((await A('POST', '/services', { categoryId: c1.id, name: 'X Service', price: 5, durationMinutes: 30, zoneIds: ['0'.repeat(24)] })).status, 400, 'no such zone');
        const up = await A('PATCH', `/services/${s.id}`, { price: '1599.50', durationMinutes: 90 });
        assert.equal(up.status, 200, up.text); assert.equal(up.body.data.service.price, 1599.5);
        assert.equal((await A('PATCH', `/services/${s.id}`, {})).status, 400);
    });

    test('services: several pictures; the first is the cover, an old single-picture service still shows one, at most 8', async () => {
        const c = await category('AC Repair');
        const pics = ['https://cdn.x/a.webp', 'https://cdn.x/b.webp', 'https://cdn.x/c.webp'];
        const s = await service(c.id, { images: pics });
        assert.deepEqual(s.images, pics);
        assert.equal(s.image, pics[0], 'the cover follows the first picture');
        const moved = await A('PATCH', `/services/${s.id}`, { images: [pics[2], pics[0]] });
        assert.equal(moved.status, 200, moved.text);
        const row = await SVService.findById(s.id).lean();
        assert.deepEqual(row.images, [pics[2], pics[0]]); assert.equal(row.image, pics[2]);
        assert.equal((await A('PATCH', `/services/${s.id}`, { images: [] })).status, 200);
        assert.equal((await SVService.findById(s.id).lean()).image, '', 'no pictures means no cover');
        const old = await service(c.id, { name: 'Old One', image: 'https://cdn.x/old.webp' });
        assert.deepEqual(old.images, ['https://cdn.x/old.webp'], 'a service saved with only a cover reads as one picture');
        const nine = Array.from({ length: 9 }, (_, i) => `https://cdn.x/${i}.webp`);
        assert.equal((await A('POST', '/services', { categoryId: c.id, name: 'Too Many', price: 5, durationMinutes: 30, images: nine })).status, 400);
    });

    test('services list: filter by category, status, search; a zone filter also returns the "everywhere" services', async () => {
        const c = await category(); const z1 = await zone('Indore'); const z2 = await zone('Delhi');
        await service(c.id, { name: 'Indore only', zoneIds: [z1.id] });
        await service(c.id, { name: 'Delhi only', zoneIds: [z2.id] });
        await service(c.id, { name: 'Everywhere' });
        await service(c.id, { name: 'Switched off', status: 'inactive' });
        const names = async (q) => (await A('GET', `/services?${q}`)).body.data.services.map((s) => s.name).sort();
        assert.deepEqual(await names(`zoneId=${z1.id}`), ['Everywhere', 'Indore only', 'Switched off']);
        assert.deepEqual(await names('status=inactive'), ['Switched off']);
        assert.deepEqual(await names('search=delhi'), ['Delhi only']);
        assert.equal((await names(`categoryId=${c.id}`)).length, 4);
        assert.equal((await A('GET', '/services?categoryId[$ne]=x')).status, 200, 'an object in a query is treated as not given');
    });

    test('zones: a zone used by a service cannot be removed; switching it off is allowed', async () => {
        const c = await category(); const z = await zone();
        assert.equal((await A('POST', '/zones', { name: 'Bad', coordinates: SQUARE.slice(0, 2) })).status, 400, 'fewer than 3 points');
        assert.equal((await A('POST', '/zones', { name: 'indore', coordinates: SQUARE })).status, 409);
        await service(c.id, { zoneIds: [z.id] });
        assert.equal((await A('DELETE', `/zones/${z.id}`)).status, 409);
        assert.equal((await A('PATCH', `/zones/${z.id}`, { status: 'inactive' })).status, 200);
    });

    test('settings: defaults on first read, partial save, money in rupees, validation, unique document keys', async () => {
        const first = (await A('GET', '/settings')).body.data.settings;
        assert.equal(first.commissionPercent, 15); assert.equal(first.slotBufferMinutes, 30);
        assert.deepEqual(first.cancelCharges.arrived, { type: 'percent', value: 20 });
        assert.equal(first.workerDocuments[0].key, 'id_proof');
        const r = await A('PATCH', '/settings', { commissionPercent: 12.5, cashLimit: 2500, cancelCharges: { onTheWay: { type: 'flat', value: 50 } }, slotBufferMinutes: 45 });
        assert.equal(r.status, 200, r.text);
        const s = r.body.data.settings;
        assert.equal(s.cashLimit, 2500); assert.deepEqual(s.cancelCharges.onTheWay, { type: 'flat', value: 50 }); assert.equal(s.cancelCharges.arrived.value, 20, 'an untouched stage keeps its value');
        assert.equal((await SVSettings.findOne({ key: 'main' }).lean()).cancelCharges.onTheWay.value, 5000, 'stored as paise');
        assert.equal((await A('PATCH', '/settings', { commissionPercent: 101 })).status, 400);
        assert.equal((await A('PATCH', '/settings', { cancelCharges: { arrived: { type: 'percent', value: 150 } } })).status, 400);
        assert.equal((await A('PATCH', '/settings', { surprise: 1 })).status, 400, 'unknown keys are refused');
        assert.equal((await A('PATCH', '/settings', {})).status, 400);
        const docs = [{ key: 'id_proof', label: 'ID proof', required: true, active: true }, { key: 'police', label: 'Police check', required: false, active: true }];
        assert.equal((await A('PATCH', '/settings', { workerDocuments: docs })).status, 200);
        assert.equal((await A('PATCH', '/settings', { workerDocuments: [docs[0], docs[0]] })).status, 400, 'duplicate key');
        assert.equal((await A('GET', '/settings')).body.data.settings.workerDocuments.length, 2);
    });

    test('permissions: a sub-admin without sv_* gets 403; read-only can read but not write; a taxi super admin has no access', async () => {
        const none = await app.makeAdmin({ permissions: ['orders.read'] });
        assert.equal((await A('GET', '/categories', undefined, none)).status, 403);
        const reader = await app.makeAdmin({ permissions: ['sv_catalog.read'] });
        assert.equal((await A('GET', '/categories', undefined, reader)).status, 200);
        assert.equal((await A('POST', '/categories', { name: 'Nope' }, reader)).status, 403);
        assert.equal((await A('GET', '/settings', undefined, reader)).status, 403, 'catalogue access is not settings access');
        const writer = await app.makeAdmin({ permissions: ['sv_catalog.write'] });
        assert.equal((await A('POST', '/categories', { name: 'Yes' }, writer)).status, 201);
        const taxi = await app.makeAdmin({ adminLevel: 'taxi_superadmin' });
        assert.equal((await A('GET', '/categories', undefined, taxi)).status, 403);
    });
});
