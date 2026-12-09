import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';
import { SVCategory, SVService, SVZone } from '../src/verticals/serviceProvider/domains/catalog/catalog.models.js';

const box = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const INDORE = { lat: 22.72, lng: 75.86 };
const DELHI = { lat: 28.6, lng: 77.2 };
const MUMBAI = { lat: 19.07, lng: 72.87 };

describe('services catalogue for customers: browse by place, no sign-in (real app, real replica set)', () => {
    let app; let indore; let delhi; let ac; let plumbing; let gas; let tap; let wash; let fan;
    before(async () => {
        app = await startAdminApp();
        await Promise.all([SVZone.init(), SVCategory.init(), SVService.init()]);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    const svc = (categoryId, name, over = {}) => SVService.create({ categoryId, name, pricePaise: 100000, durationMinutes: 60, ...over }).then((d) => d.toObject());
    const seed = async () => {
        indore = (await SVZone.create({ name: 'Indore', coordinates: box(22.6, 22.85, 75.7, 76.0) })).toObject();
        delhi = (await SVZone.create({ name: 'Delhi', coordinates: box(28.4, 28.9, 76.8, 77.5) })).toObject();
        ac = (await SVCategory.create({ name: 'AC Repair', sortOrder: 1 })).toObject();
        plumbing = (await SVCategory.create({ name: 'Plumbing', sortOrder: 2 })).toObject();
        gas = await svc(ac._id, 'AC Gas Refill', { pricePaise: 149900, zoneIds: [indore._id] });
        tap = await svc(plumbing._id, 'Tap Repair', { pricePaise: 29900 }); // no zones: offered in every zone
        wash = await svc(ac._id, 'AC Wash', { zoneIds: [delhi._id] });
        fan = await svc(plumbing._id, 'Fan Fix', { zoneIds: [indore._id, delhi._id] });
    };
    beforeEach(async () => { await app.db.clear(); await seed(); });

    const GET = (path = '', q = {}) => app.call('GET', `/services/catalog${path}${Object.keys(q).length ? `?${new URLSearchParams(q)}` : ''}`);
    const names = (r) => r.body.data.services.map((s) => s.name).sort();

    test('needs no token; a point in Indore sees the Indore services and the everywhere ones, not Delhi\'s', async () => {
        const r = await GET('', INDORE);
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.data.serviceable, true); assert.equal(r.body.data.located, true); assert.equal(r.body.data.zone.name, 'Indore');
        assert.deepEqual(names(r), ['AC Gas Refill', 'Fan Fix', 'Tap Repair']);
        const s = r.body.data.services.find((x) => x.name === 'AC Gas Refill');
        assert.equal(s.price, 1499); assert.equal(s.categoryName, 'AC Repair'); assert.equal(s.durationMinutes, 60);
        assert.equal(s.pricePaise, undefined, 'the server keeps paise to itself');
        assert.equal(s.zoneIds, undefined);
    });

    test('Delhi sees Delhi\'s services; a point in no zone is not served; a Delhi user never sees an Indore-only service', async () => {
        assert.deepEqual(names(await GET('', DELHI)), ['AC Wash', 'Fan Fix', 'Tap Repair']);
        const none = await GET('', MUMBAI);
        assert.equal(none.status, 200);
        assert.equal(none.body.data.serviceable, false); assert.deepEqual(none.body.data.services, []); assert.deepEqual(none.body.data.categories, []);
        assert.match(none.body.data.message, /not offer/i);
        const detail = await GET(`/services/${gas._id}`, DELHI);
        assert.equal(detail.status, 200); assert.equal(detail.body.data.serviceable, false, 'known service, but not offered in Delhi');
        assert.equal((await GET(`/services/${gas._id}`, INDORE)).body.data.serviceable, true);
        assert.equal((await GET(`/services/${tap._id}`, DELHI)).body.data.serviceable, true, 'an everywhere service is offered in every zone');
    });

    test('without a point the whole active catalogue shows; with no zones set up everything is offered', async () => {
        const all = await GET();
        assert.equal(all.body.data.located, false); assert.equal(all.body.data.serviceable, true);
        assert.equal(all.body.data.services.length, 4);
        await SVZone.updateMany({}, { $set: { status: 'inactive' } });
        const r = await GET('', MUMBAI);
        assert.equal(r.body.data.serviceable, true, 'no active zone at all: offered everywhere');
        assert.equal(r.body.data.services.length, 4);
    });

    test('switched-off and removed services and categories never show; a category with nothing to book here is not listed', async () => {
        await SVService.updateOne({ _id: tap._id }, { $set: { status: 'inactive' } });
        await SVService.updateOne({ _id: fan._id }, { $set: { deletedAt: new Date() } });
        const r = await GET('', INDORE);
        assert.deepEqual(names(r), ['AC Gas Refill']);
        assert.deepEqual(r.body.data.categories.map((c) => c.name), ['AC Repair'], 'Plumbing has nothing left in Indore');
        await SVCategory.updateOne({ _id: ac._id }, { $set: { status: 'inactive' } });
        const none = await GET('', INDORE);
        assert.deepEqual(none.body.data.services, [], 'a switched-off category hides its services');
        assert.equal((await GET(`/services/${gas._id}`)).status, 404);
        assert.equal((await GET(`/services/${tap._id}`)).status, 404, 'a switched-off service has no page');
    });

    test('categories come in the admin\'s order with their counts; search and category filter narrow the services only', async () => {
        const r = await GET('', INDORE);
        assert.deepEqual(r.body.data.categories.map((c) => [c.name, c.serviceCount]), [['AC Repair', 1], ['Plumbing', 2]]);
        const q = await GET('', { ...INDORE, search: 'tap' });
        assert.deepEqual(names(q), ['Tap Repair']);
        assert.equal(q.body.data.categories.length, 2, 'the category chips stay');
        const c = await GET('', { ...INDORE, categoryId: String(plumbing._id) });
        assert.deepEqual(names(c), ['Fan Fix', 'Tap Repair']);
        assert.equal((await GET('', { ...INDORE, search: '.*' })).body.data.services.length, 0, 'search text is not a pattern');
    });

    test('bad input: a lone lat, a non-number, out of range, an array; a bad service id', async () => {
        assert.equal((await GET('', { lat: '22.7' })).status, 400);
        assert.equal((await GET('', { lat: 'abc', lng: '75' })).status, 400);
        assert.equal((await GET('', { lat: '95', lng: '75' })).status, 400);
        assert.equal((await app.call('GET', '/services/catalog?lat=1&lat=2&lng=3')).status, 400);
        assert.equal((await GET('/services/not-an-id')).status, 400);
        assert.equal((await GET(`/services/${'0'.repeat(24)}`)).status, 404);
        assert.equal((await app.call('GET', '/services/catalog?categoryId[$ne]=x')).status, 200, 'an object in the query is ignored');
    });
});
