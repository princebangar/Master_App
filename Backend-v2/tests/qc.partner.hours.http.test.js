import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from './helpers/qcAdminHarness.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { QCSeller } from '../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCZone } from '../src/verticals/quickCommerce/domains/admin/pricingConfig.models.js';
import { createPartnerStore } from '../src/verticals/quickCommerce/domains/partner/partnerStore.service.js';
import { Notification } from '../src/core/notifications/inbox.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const week = (over = {}, def = { isOpen: true, openingTime: '09:00', closingTime: '23:00' }) => Object.fromEntries(DAYS.map((d) => [d, over[d] || def]));
const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];

const setup = (label) => {
    const ctx = {};
    before(async () => { ctx.app = await startAdminApp(); await QCSeller.init(); }, { timeout: 180000 });
    after(async () => { await ctx.app?.stop(); });
    beforeEach(async () => {
        await ctx.app.db.clear();
        ctx.sa = await ctx.app.superAdmin();
        ctx.zone = await QCZone.create({ name: 'Indore', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        // a live, complete store
        ctx.live = await QCSeller.create({
            restaurantName: `${label} Mart`, ownerName: 'Ravi', ownerPhone: '9811111111', primaryContactNumber: '9811111111', status: 'approved', zoneId: ctx.zone._id,
            addressLine1: '5 Palasia', city: 'Indore', location: { type: 'Point', coordinates: [75.86, 22.72], latitude: 22.72, longitude: 75.86 },
            openingTime: '09:00', closingTime: '23:00', openDays: DAYS, estimatedDeliveryTimeMinutes: 20,
        });
        // a store that is still being set up (not live)
        ctx.draft = await QCSeller.create({ restaurantName: `${label} Draft`, ownerName: 'Ravi', ownerPhone: '9822222222', status: 'pending' });
    });
    return ctx;
};

describe('QC store hours review: service level (real replica set)', () => {
    const c = setup('Fresh');
    const admin = (method, path, body) => c.app.call(method, `/qc/admin${path}`, { token: c.sa.token, body });
    const inbox = async () => (await Notification.find({ recipientType: 'RESTAURANT', recipientId: c.live._id }).lean()).map((n) => n.title);

    test('the hours of a live store wait for the admin; the live hours keep applying; approving puts them on file', async () => {
        const store = createPartnerStore();
        const first = await store.saveTimings(c.live._id, { outletTimings: week({ Sunday: { isOpen: false } }) }, { review: true });
        assert.equal(first.review.status, 'pending');
        const live = await QCSeller.findById(c.live._id).lean();
        assert.equal(live.outletTimings?.Sunday, undefined, 'still on the old hours');
        assert.ok(live.openDays.includes('Sunday'));
        const got = await store.pendingTimings(c.live._id);
        assert.deepEqual([got.timings.Sunday.isOpen, got.review.status, got.review.fields], [false, 'pending', ['outletTimings']]);
        await assert.rejects(store.saveTimings(c.live._id, { outletTimings: week({ Monday: { isOpen: true, openingTime: '10:00', closingTime: '10:00' } }) }, { review: true }), /cannot be the same/);

        const q = (await admin('GET', '/restaurants/outlet-reviews')).body.data.reviews;
        assert.equal(q.length, 1);
        const f = q[0].review.fields.find((x) => x.key === 'outletTimings');
        assert.ok(f && f.label === 'Opening hours' && /Sun closed/.test(f.after), JSON.stringify(f));

        assert.equal((await admin('POST', `/restaurants/${c.live._id}/outlet-review/approve`, {})).status, 200);
        const now = await QCSeller.findById(c.live._id).lean();
        assert.deepEqual([now.outletTimings.Sunday.isOpen, now.outletTimings.Monday.openingTime, now.storeReview.status], [false, '09:00', 'approved']);
        assert.ok(!now.openDays.includes('Sunday'), 'the customer-facing open days follow the new hours');
        assert.equal((await store.pendingTimings(c.live._id)).timings, null);
        assert.deepEqual(await inbox(), ['Store changes approved']);
    });

    test('a turned-down hours change leaves the live hours alone and the owner sees why', async () => {
        const store = createPartnerStore();
        await store.saveTimings(c.live._id, { outletTimings: week({}, { isOpen: true, openingTime: '06:00', closingTime: '23:00' }) }, { review: true });
        assert.equal((await admin('POST', `/restaurants/${c.live._id}/outlet-review/reject`, { reason: 'Too early' })).status, 200);
        const r = await QCSeller.findById(c.live._id).lean();
        assert.equal(r.outletTimings, undefined);
        assert.equal(r.openingTime, '09:00');
        const p = await store.pendingTimings(c.live._id);
        assert.deepEqual([p.review.status, p.review.rejectionReason], ['rejected', 'Too early']);
    });

    test('hours of a store that is not live yet, and an admin save, apply at once', async () => {
        const store = createPartnerStore();
        const res = await store.saveTimings(c.draft._id, { outletTimings: week({}, { isOpen: true, openingTime: '08:00', closingTime: '20:00' }) }, { review: true });
        assert.equal(res.review, null);
        const row = await QCSeller.findById(c.draft._id).lean();
        assert.deepEqual([row.outletTimings.Monday.openingTime, row.openingTime, row.closingTime, row.openDays.length], ['08:00', '08:00', '20:00', 7]);
        const adminSave = await store.saveTimings(c.live._id, { outletTimings: week({ Sunday: { isOpen: false } }) });
        assert.equal(adminSave.review, null);
        assert.equal((await QCSeller.findById(c.live._id).lean()).outletTimings.Sunday.isOpen, false);
    });

    test('other waiting store changes keep waiting together with the hours', async () => {
        const store = createPartnerStore();
        await store.save(c.live._id, { description: 'Fresh fruit' }, [], { review: true });
        await store.saveTimings(c.live._id, { outletTimings: week({ Sunday: { isOpen: false } }) }, { review: true });
        const p = await store.pendingTimings(c.live._id);
        assert.deepEqual(p.review.fields.sort(), ['description', 'outletTimings']);
        const prev = await store.preview(c.live._id);
        assert.deepEqual(prev.keys.sort(), ['description', 'outletTimings']);
    });
});

// The same flow over HTTP. Un-skip once partner.routes.js serves GET and PUT /outlet-timings through storeDetails.pendingTimings / saveTimings.
describe('QC store hours review over HTTP', () => {
    const c = setup('Http');
    const mine = (method, path, body) => c.app.call(method, `/qc/restaurant${path}`, { token: signAccessToken({ userId: String(c.live._id), role: 'RESTAURANT' }), body });
    const admin = (method, path, body) => c.app.call(method, `/qc/admin${path}`, { token: c.sa.token, body });

    test('a live store hours change waits, then the admin approves it', async () => {
        const first = await mine('PUT', '/outlet-timings', { outletTimings: week({ Sunday: { isOpen: false } }) });
        assert.equal(first.status, 200, first.text);
        assert.equal(first.body.data.review.status, 'pending');
        assert.equal((await QCSeller.findById(c.live._id).lean()).outletTimings?.Sunday, undefined);
        const got = (await mine('GET', '/outlet-timings')).body.data;
        assert.deepEqual([got.outletTimings.Sunday.isOpen, got.review.status], [false, 'pending']);
        assert.equal((await mine('PUT', '/outlet-timings', { outletTimings: week({ Monday: { isOpen: true, openingTime: '10:00', closingTime: '10:00' } }) })).status, 400);
        assert.equal((await admin('POST', `/restaurants/${c.live._id}/outlet-review/approve`, {})).status, 200);
        assert.equal((await mine('GET', '/outlet-timings')).body.data.review, null);
    });
});
