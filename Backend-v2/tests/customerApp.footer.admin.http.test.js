import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/adminHarness.js';

/** The home page footer, saved through the admin panel's own endpoint (the same one the Customer app tab calls) and read back by the app. */
describe('home page footer: admin saves, the app reads (real app)', () => {
    let app; let sa;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });
    const save = (customerApp) => app.call('PATCH', '/platform/settings/profile', { token: sa.token, body: { customerApp } });
    const footer = async () => (await app.call('GET', '/app-config')).body.data.footer;

    test('the words the admin saves reach the app; emptying a field goes back to the built-in words', async () => {
        const r = await save({ footerBrand: 'Acme', footerFoodTagline: 'Hot food, fast.', footerDailyneedsTagline: 'Everything for home.' });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(await footer(), { enabled: true, brand: 'Acme', food: 'Hot food, fast.', dailyneeds: 'Everything for home.', rides: 'Safe rides, wherever you are going.' });
        assert.equal((await save({ footerBrand: '', footerFoodTagline: '' })).status, 200);
        const f = await footer();
        assert.equal(f.brand, 'aodo'); assert.equal(f.food, 'Great food, delivered to your door.'); assert.equal(f.dailyneeds, 'Everything for home.');
    });

    test('the admin can switch the footer off and on again', async () => {
        assert.equal((await save({ footerEnabled: false })).status, 200);
        assert.equal((await footer()).enabled, false);
        assert.equal((await save({ footerEnabled: true })).status, 200);
        assert.equal((await footer()).enabled, true);
    });

    test('too-long words are refused, not cut', async () => {
        assert.equal((await save({ footerBrand: 'x'.repeat(25) })).status, 400);
        assert.equal((await save({ footerFoodTagline: 'x'.repeat(81) })).status, 400);
    });
});

describe('rides tiles: admin switches them, the app reads (real app)', () => {
    let app; let sa;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });
    const save = (customerApp) => app.call('PATCH', '/platform/settings/profile', { token: sa.token, body: { customerApp } });
    const tiles = async () => (await app.call('GET', '/app-config')).body.data.rideServices;

    test('all on at first; switching one off reaches the app; the other three stay on; back on again', async () => {
        assert.deepEqual(await tiles(), { bikeTaxi: true, parcel: true, outstation: true, rental: true });
        const r = await save({ rideServices: { bikeTaxi: true, parcel: false, outstation: true, rental: true } });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(await tiles(), { bikeTaxi: true, parcel: false, outstation: true, rental: true });
        assert.equal((await save({ rideServices: { parcel: true } })).status, 200);
        assert.deepEqual(await tiles(), { bikeTaxi: true, parcel: true, outstation: true, rental: true });
    });

    test('an unknown tile or a non-boolean is refused', async () => {
        assert.equal((await save({ rideServices: { hotel: true } })).status, 400);
        assert.equal((await save({ rideServices: { rental: 'yes' } })).status, 400);
    });
});

describe('grocery list screen words: admin saves, the app reads (real app)', () => {
    let app; let sa;
    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); });
    const grocery = async () => (await app.call('GET', '/app-config')).body.data.grocery;

    test('built-in words until set; saved words come back; empty goes back to built-in; too long is refused', async () => {
        assert.deepEqual(await grocery(), { searchHint: 'Search for products...', listHeading: 'Popular Products' });
        const save = (customerApp) => app.call('PATCH', '/platform/settings/profile', { token: sa.token, body: { customerApp } });
        assert.equal((await save({ grocerySearchHint: 'Search atta, milk...', groceryListHeading: 'Bestsellers' })).status, 200);
        assert.deepEqual(await grocery(), { searchHint: 'Search atta, milk...', listHeading: 'Bestsellers' });
        assert.equal((await save({ groceryListHeading: '' })).status, 200);
        assert.equal((await grocery()).listHeading, 'Popular Products');
        assert.equal((await save({ grocerySearchHint: 'x'.repeat(41) })).status, 400);
    });
});
