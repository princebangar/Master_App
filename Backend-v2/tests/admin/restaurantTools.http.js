import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { makeRestaurant } from '../helpers/foodFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { FoodRestaurant } from '../../src/verticals/food/domains/restaurants/restaurant.model.js';
import { FoodZone } from '../../src/verticals/food/domains/admin/pricingConfig.models.js';
import { FoodOutlet } from '../../src/verticals/food/domains/restaurants/outlet.model.js';
import { signAccessToken } from '../../src/core/auth/token.js';
import { FeedbackExperience } from '../../src/verticals/food/domains/admin/engage.models.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { FoodOrder } from '../../src/engines/commerce/orders/order.model.js';
import { verifyPassword } from '../../src/core/identity/password.js';
import { Notification } from '../../src/core/notifications/inbox.js';

const sq = (a, b, c, d) => [{ latitude: a, longitude: c }, { latitude: a, longitude: d }, { latitude: b, longitude: d }, { latitude: b, longitude: c }];
const PRIVATE_KEY = `private/documents/${'a'.repeat(32)}.jpg`;
const NEW_KEY = `private/documents/${'b'.repeat(32)}.jpg`;

describe('admin: restaurant documents review, bulk import/export, feedback report (real app, real replica set)', () => {
    let app; let sa; let zoneA; let zoneB;
    before(async () => { app = await startAdminApp(); await FoodRestaurant.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zoneA = await FoodZone.create({ name: 'Zone A', coordinates: sq(22.6, 22.8, 75.7, 75.9) });
        zoneB = await FoodZone.create({ name: 'Zone B', coordinates: sq(23.0, 23.2, 76.0, 76.2) });
    });
    const as = (a) => (method, path, body) => app.call(method, `/food/admin${path}`, { token: a.token, body });
    const audits = (action) => AuditLog.countDocuments({ action });

    // ------------------------------------------------------------------------------------------------ document reviews
    describe('document reviews', () => {
        const waiting = (over = {}) => ({
            status: 'pending', submittedAt: new Date('2026-10-20T10:00:00Z'),
            changes: { fssaiNumber: '12345678901234', fssaiExpiry: new Date('2030-01-31'), gstRegistered: true, gstNumber: '22AAAAA0000A1Z5', panImage: NEW_KEY },
            ...over,
        });
        const withRequest = (over = {}, rv = waiting()) => makeRestaurant({ zoneId: zoneA._id, fssaiNumber: '99999999999999', panImage: PRIVATE_KEY, gstRegistered: false, documentReview: rv, ...over });

        test('the waiting list shows what is asked next to what is on file, with signed links, never storage keys', async () => {
            const r = await withRequest();
            await makeRestaurant({ zoneId: zoneA._id }); // no request: not listed
            const res = await as(sa)('GET', '/restaurants/document-reviews');
            assert.equal(res.status, 200, res.text);
            assert.equal(res.body.data.reviews.length, 1);
            const row = res.body.data.reviews[0];
            assert.equal(row.id, String(r._id));
            assert.equal(row.review.status, 'pending');
            assert.equal(row.review.changes.fssaiNumber, '12345678901234');
            assert.equal(row.review.previous.fssaiNumber, '99999999999999');
            assert.equal(row.review.changes.fssaiExpiry, '2030-01-31');
            assert.equal(row.review.changes.gstRegistered, true);
            assert.equal(row.review.previous.gstRegistered, false);
            assert.ok(row.review.changes.panImage.includes('/api/v1/files/private?key='), 'a signed link');
            assert.ok(!res.text.includes(NEW_KEY.replace(/\//g, '\\/')) || res.text.includes('sig='), 'no bare key');
            assert.equal(row.labels.fssaiNumber, 'FSSAI number');
            // the admin's restaurant view also hands out a link, not the key
            const detail = (await as(sa)('GET', `/restaurants/${r._id}`)).body.data.restaurant;
            assert.ok(detail.panImage.includes('/api/v1/files/private?key='));
        });

        test('approve puts the request on file once, keeps the outlet trading, remembers what it replaced', async () => {
            const r = await withRequest();
            const call = as(sa);
            const [a, b] = await Promise.all([call('POST', `/restaurants/${r._id}/document-review/approve`, {}), call('POST', `/restaurants/${r._id}/document-review/approve`, {})]);
            assert.deepEqual([a.status, b.status].sort(), [200, 409], `${a.text} ${b.text}`);
            const now = await FoodRestaurant.findById(r._id).lean();
            assert.equal(now.fssaiNumber, '12345678901234');
            assert.equal(now.gstNumber, '22AAAAA0000A1Z5');
            assert.equal(now.gstRegistered, true);
            assert.equal(now.panImage, NEW_KEY);
            assert.equal(new Date(now.fssaiExpiry).toISOString().slice(0, 10), '2030-01-31');
            assert.equal(now.status, 'approved'); // untouched
            assert.equal(now.documentReview.status, 'approved');
            assert.equal(now.documentReview.previous.fssaiNumber, '99999999999999');
            assert.equal(await audits('restaurant.document_approve'), 1);
            const told = await Notification.find({ recipientType: 'RESTAURANT', recipientId: r._id }).lean();
            assert.deepEqual(told.map((n) => n.title), ['Documents approved'], 'the owner is told, once');
            // the history keeps showing what was replaced
            const hist = (await call('GET', '/restaurants/document-reviews?status=approved')).body.data.reviews;
            assert.equal(hist.length, 1);
            assert.equal(hist[0].review.previous.fssaiNumber, '99999999999999');
            assert.equal((await call('GET', '/restaurants/document-reviews')).body.data.reviews.length, 0);
            const again = await call('POST', `/restaurants/${r._id}/document-review/approve`, {});
            assert.equal(again.status, 409); assert.equal(again.body.error?.code ?? again.body.code, 'NO_PENDING_REVIEW');
        });

        test('reject needs a reason, keeps what is on file, and shows the owner why', async () => {
            const r = await withRequest();
            const call = as(sa);
            assert.equal((await call('POST', `/restaurants/${r._id}/document-review/reject`, {})).status, 400);
            assert.equal((await call('POST', `/restaurants/${r._id}/document-review/reject`, { reason: 'ab' })).status, 400);
            assert.equal((await FoodRestaurant.findById(r._id).lean()).documentReview.status, 'pending');
            const res = await call('POST', `/restaurants/${r._id}/document-review/reject`, { reason: 'FSSAI photo is blurry' });
            assert.equal(res.status, 200, res.text);
            const now = await FoodRestaurant.findById(r._id).lean();
            assert.equal(now.fssaiNumber, '99999999999999'); // on file is unchanged
            assert.equal(now.panImage, PRIVATE_KEY);
            assert.equal(now.documentReview.status, 'rejected');
            assert.equal(now.documentReview.rejectionReason, 'FSSAI photo is blurry');
            assert.equal(await audits('restaurant.document_reject'), 1);
            const toldNo = await Notification.find({ recipientType: 'RESTAURANT', recipientId: r._id }).lean();
            assert.equal(toldNo.length, 1);
            assert.equal(toldNo[0].title, 'Documents not approved');
            assert.match(toldNo[0].message, /FSSAI photo is blurry/, 'the reason is in the message the owner reads');
            assert.equal((await call('POST', `/restaurants/${r._id}/document-review/reject`, { reason: 'second time' })).status, 409);
            assert.equal((await call('POST', `/restaurants/${r._id}/document-review/approve`, {})).status, 409); // a rejected request cannot be approved
            const hist = (await call('GET', '/restaurants/document-reviews?status=rejected')).body.data.reviews;
            assert.equal(hist[0].review.rejectionReason, 'FSSAI photo is blurry');
        });

        test('nothing waiting, an unknown id, a bad id, hostile status/ids, and a request with no fields', async () => {
            const plain = await makeRestaurant({ zoneId: zoneA._id });
            const call = as(sa);
            assert.equal((await call('POST', `/restaurants/${plain._id}/document-review/approve`, {})).status, 409);
            assert.equal((await call('POST', '/restaurants/665f1f77bcf86cd799439011/document-review/approve', {})).status, 404);
            assert.equal((await call('POST', '/restaurants/not-an-id/document-review/reject', { reason: 'abc' })).status, 400);
            assert.equal((await call('GET', '/restaurants/document-reviews?status[$ne]=x')).status, 200);
            assert.equal((await call('GET', '/restaurants/document-reviews?status=bogus')).status, 200); // falls back to waiting
            // fields outside the document list are never copied onto the restaurant
            const sneaky = await withRequest({}, waiting({ changes: { portalPassword: 'x', status: 'rejected', commissionPercent: 0 } }));
            assert.equal((await call('POST', `/restaurants/${sneaky._id}/document-review/approve`, {})).status, 400);
            const after = await FoodRestaurant.findById(sneaky._id).lean();
            assert.equal(after.status, 'approved'); assert.notEqual(after.commissionPercent, 0);
        });

        test('a zone-limited admin sees and decides only their zone; read-only cannot decide', async () => {
            const mine = await withRequest({ zoneId: zoneA._id });
            const theirs = await withRequest({ zoneId: zoneB._id }, waiting());
            const limited = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneA._id] });
            const call = as(limited);
            const list = (await call('GET', '/restaurants/document-reviews')).body.data.reviews;
            assert.deepEqual(list.map((x) => x.id), [String(mine._id)]);
            assert.equal((await call('POST', `/restaurants/${theirs._id}/document-review/approve`, {})).status, 404);
            assert.equal((await FoodRestaurant.findById(theirs._id).lean()).documentReview.status, 'pending');
            const reader = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await as(reader)('POST', `/restaurants/${mine._id}/document-review/approve`, {})).status, 403);
            assert.equal((await as(reader)('GET', '/restaurants/document-reviews')).status, 200);
        });

        test('saving a restaurant with the signed link it was shown keeps the private key', async () => {
            const r = await makeRestaurant({ zoneId: zoneA._id, panImage: PRIVATE_KEY });
            const link = (await as(sa)('GET', `/restaurants/${r._id}`)).body.data.restaurant.panImage;
            const res = await as(sa)('PATCH', `/restaurants/${r._id}`, { panImage: link, panNumber: 'ABCDE1234F' });
            assert.equal(res.status, 200, res.text);
            assert.equal((await FoodRestaurant.findById(r._id).lean()).panImage, PRIVATE_KEY);
        });
    });

    // ------------------------------------------------------------------------------------------------ export + import
    describe('bulk export and import', () => {
        const row = (over = {}) => ({
            restaurantName: 'Spice Garden', ownerName: 'Ravi Sharma', ownerPhone: '9876543210', ownerEmail: 'ravi@example.com', addressLine1: '12 MG Road', city: 'Indore',
            latitude: '22.7533', longitude: '75.8937', cuisines: 'North Indian; Chinese', pureVegRestaurant: 'yes', gstRegistered: 'no', fssaiNumber: '12345678901234', fssaiExpiry: '2030-12-31', ...over,
        });

        test('export is a CSV of the filtered restaurants, safe in a spreadsheet, with no bank details or secrets', async () => {
            await makeRestaurant({ restaurantName: '=HYPERLINK("http://evil")', zoneId: zoneA._id, accountNumber: '123456789012', ifscCode: 'SBIN0001', portalPassword: 'scrypt$secret', cuisines: ['Pizza', 'Pasta'], city: 'Indore, MP' });
            await makeRestaurant({ restaurantName: 'Waiting Place', status: 'pending', zoneId: zoneB._id });
            const call = as(sa);
            const all = await call('GET', '/restaurants/export');
            assert.equal(all.status, 200);
            assert.match(all.headers.get('content-type'), /text\/csv/);
            assert.match(all.headers.get('content-disposition'), /attachment/);
            const lines = all.text.replace(/^﻿/, '').split('\n');
            assert.equal(lines.length, 3);
            assert.ok(lines[0].startsWith('restaurantName,ownerName,ownerPhone'));
            assert.ok(all.text.includes("'=HYPERLINK"), 'a formula is defused');
            assert.ok(!all.text.includes('=HYPERLINK("http') || all.text.includes("'=HYPERLINK"), 'never a live formula');
            assert.ok(all.text.includes('"Indore, MP"'), 'commas are quoted');
            assert.ok(all.text.includes('Pizza; Pasta'));
            assert.ok(!/123456789012|SBIN0001|scrypt|portalPassword/.test(all.text));
            assert.equal((await call('GET', '/restaurants/export?status=pending')).text.replace(/^﻿/, '').split('\n').length, 2);
            assert.equal((await call('GET', `/restaurants/export?zoneId=${zoneA._id}`)).text.replace(/^﻿/, '').split('\n').length, 2);
            assert.equal((await call('GET', '/restaurants/export?status[$ne]=x&search[$gt]=')).status, 200);
            assert.equal(await audits('restaurant.export'), 4);
            // a zone-limited admin exports only their zone
            const limited = await app.makeAdmin({ permissions: ['restaurants.read'], foodZoneIds: [zoneA._id] });
            assert.equal((await as(limited)('GET', '/restaurants/export')).text.replace(/^﻿/, '').split('\n').length, 2);
            const none = await app.makeAdmin({ permissions: ['orders.read'] });
            assert.equal((await as(none)('GET', '/restaurants/export')).status, 403);
        });

        test('the template is the export header plus one example row', async () => {
            const t = await as(sa)('GET', '/restaurants/import-template');
            assert.equal(t.status, 200);
            const [head, example] = t.text.replace(/^﻿/, '').split('\n');
            const exp = (await as(sa)('GET', '/restaurants/export')).text.replace(/^﻿/, '').split('\n')[0];
            assert.ok(exp.startsWith(head), 'an export can be edited and imported again');
            assert.ok(example.startsWith('Spice Garden'));
        });

        test('a dry run checks every row and creates nothing', async () => {
            const res = await as(sa)('POST', '/restaurants/bulk-import', { dryRun: true, rows: [row(), row({ restaurantName: 'Other', ownerPhone: '9876543211', latitude: '' })] });
            assert.equal(res.status, 200, res.text);
            assert.equal(res.body.data.dryRun, true);
            assert.equal(res.body.data.created, 1); assert.equal(res.body.data.failed, 1);
            assert.equal(await FoodRestaurant.countDocuments({}), 0);
            assert.equal(await audits('restaurant.bulk_import'), 0);
        });

        test('import creates approved restaurants in the right zone; bad rows are reported by sheet line and the rest still go in', async () => {
            await makeRestaurant({ restaurantName: 'Already Here', ownerPhone: '9111111111', zoneId: zoneA._id });
            const rows = [
                row(), // line 2: zone found from the position
                row({ restaurantName: 'Named Zone', ownerPhone: '9876543211', zone: 'Zone B', latitude: '23.1', longitude: '76.1' }), // line 3: zone by name
                row({ restaurantName: 'No Position', ownerPhone: '9876543212', latitude: '', longitude: '' }), // line 4
                row({ restaurantName: 'Wrong Zone', ownerPhone: '9876543213', zone: 'Zone B' }), // line 5: position is in zone A
                row({ restaurantName: 'Ghost Zone', ownerPhone: '9876543214', zone: 'Nowhere' }), // line 6
                row({ restaurantName: 'Bad Phone', ownerPhone: 'abc' }), // line 7
                row({ restaurantName: 'spice   GARDEN', ownerPhone: '+91 98765-43210' }), // line 8: same shop as line 2
                row({ restaurantName: 'Already Here', ownerPhone: '9111111111' }), // line 9: already in the system
                row({ restaurantName: 'Weak Password', ownerPhone: '9876543215', password: 'short' }), // line 10
                row({ restaurantName: 'With Password', ownerPhone: '9876543216', password: 'Passw0rd!x' }), // line 11
                row({ restaurantName: 'Bad Flag', ownerPhone: '9876543217', pureVegRestaurant: 'maybe' }), // line 12
                row({ restaurantName: 'Bad Number', ownerPhone: '9876543218', latitude: 'north' }), // line 13
                row({ restaurantName: '', ownerPhone: '9876543219' }), // line 14: no name
                row({ restaurantName: 'Injection', ownerPhone: '9876543220', ownerName: { $gt: '' }, status: 'rejected', commissionPercent: 99 }), // line 15
            ];
            const res = await as(sa)('POST', '/restaurants/bulk-import', { rows });
            assert.equal(res.status, 200, res.text);
            const by = Object.fromEntries(res.body.data.results.map((x) => [x.row, x]));
            assert.equal(by[2].ok, true); assert.equal(by[3].ok, true);
            assert.equal(by[4].ok, false); assert.match(by[4].error, /latitude and longitude/);
            assert.equal(by[5].ok, false); assert.match(by[5].error, /outside/i);
            assert.equal(by[6].ok, false); assert.match(by[6].error, /Nowhere/);
            assert.equal(by[7].ok, false);
            assert.equal(by[8].ok, false); assert.match(by[8].error, /twice/);
            assert.equal(by[9].ok, false); assert.match(by[9].error, /already exists/);
            assert.equal(by[10].ok, false); assert.match(by[10].error, /8 characters/);
            assert.equal(by[11].ok, true);
            assert.equal(by[12].ok, false); assert.match(by[12].error, /yes or no/);
            assert.equal(by[13].ok, false);
            assert.equal(by[14].ok, false);
            assert.equal(by[15].ok, false, 'an object where text belongs is not accepted'); // ownerName is blank after the cell is ignored
            assert.equal(res.body.data.created, 3); assert.equal(res.body.data.failed, 11);
            const spice = await FoodRestaurant.findOne({ restaurantName: 'Spice Garden' }).lean();
            assert.equal(spice.status, 'approved');
            assert.equal(String(spice.zoneId), String(zoneA._id));
            assert.deepEqual(spice.cuisines, ['North Indian', 'Chinese']);
            assert.equal(spice.pureVegRestaurant, true);
            assert.equal(spice.location.coordinates[0], 75.8937);
            assert.equal(String((await FoodRestaurant.findOne({ restaurantName: 'Named Zone' }).lean()).zoneId), String(zoneB._id));
            const pw = await FoodRestaurant.findOne({ restaurantName: 'With Password' }).select('+portalPassword').lean();
            assert.ok(await verifyPassword('Passw0rd!x', pw.portalPassword));
            assert.equal(await FoodRestaurant.countDocuments({ restaurantName: /Weak|Ghost|Injection|Bad|No Position|Wrong/ }), 0);
            assert.equal(await audits('restaurant.create'), 3);
            assert.equal(await audits('restaurant.bulk_import'), 1);
            // running the same file again adds nothing: every good row now exists
            const again = await as(sa)('POST', '/restaurants/bulk-import', { rows: rows.slice(0, 2) });
            assert.equal(again.body.data.created, 0);
            assert.ok(again.body.data.results.every((x) => /already exists/.test(x.error)));
            assert.equal(await FoodRestaurant.countDocuments({ restaurantName: /Spice Garden|Named Zone/ }), 2);
        });

        test('size and shape limits, permission, and a zone-limited admin cannot import into another zone', async () => {
            const call = as(sa);
            assert.equal((await call('POST', '/restaurants/bulk-import', {})).status, 400);
            assert.equal((await call('POST', '/restaurants/bulk-import', { rows: [] })).status, 400);
            assert.equal((await call('POST', '/restaurants/bulk-import', { rows: 'x' })).status, 400);
            assert.equal((await call('POST', '/restaurants/bulk-import', { rows: Array.from({ length: 501 }, (_, i) => row({ ownerPhone: `98${String(i).padStart(8, '0')}` })) })).status, 400);
            const odd = await call('POST', '/restaurants/bulk-import', { rows: [null, 'text', [1], 5, row({ restaurantName: 'Fine One' })] });
            assert.equal(odd.status, 400); // rows must be objects
            const reader = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await as(reader)('POST', '/restaurants/bulk-import', { rows: [row()] })).status, 403);
            const limited = await app.makeAdmin({ permissions: ['restaurants.write'], foodZoneIds: [zoneB._id] });
            const res = await as(limited)('POST', '/restaurants/bulk-import', { rows: [row({ zone: 'Zone A' })] });
            assert.equal(res.status, 200);
            assert.equal(res.body.data.created, 0);
            assert.match(res.body.data.results[0].error, /outside your access/i);
            assert.equal(await FoodRestaurant.countDocuments({}), 0);
        });

        test('the Add form still works the same after the shared create path (portal password included)', async () => {
            const res = await as(sa)('POST', '/restaurants', { restaurantName: 'Form Place', ownerName: 'Owner', ownerPhone: '9822222222', password: 'Passw0rd!x', zoneId: String(zoneA._id), location: { latitude: 22.7, longitude: 75.8 } });
            assert.equal(res.status, 201, res.text);
            assert.ok(!/"portalPassword"|scrypt/.test(res.text));
            const doc = await FoodRestaurant.findById(res.body.data.restaurant.id).select('+portalPassword').lean();
            assert.ok(await verifyPassword('Passw0rd!x', doc.portalPassword));
            assert.ok(doc.portalPasswordSetAt);
            assert.equal((await as(sa)('POST', '/restaurants', { restaurantName: 'Weak', ownerName: 'O', ownerPhone: '9833333333', password: 'abc' })).status, 400);
            assert.equal((await as(sa)('POST', '/restaurants', { restaurantName: 'Form Place', ownerName: 'Owner', ownerPhone: '9822222222' })).status, 409);
        });
    });

    // ------------------------------------------------------------------------------------------------ restaurant tax report
    describe('restaurant tax report', () => {
        test('per restaurant: delivered orders, their amount and the restaurant tax (not the platform-fee GST); date filter and zone scope apply', async () => {
            const a = await makeRestaurant({ restaurantName: 'Tax Alpha', zoneId: zoneA._id });
            const b = await makeRestaurant({ restaurantName: 'Tax Beta', zoneId: zoneB._id });
            const order = (r, over = {}) => FoodOrder.create({
                userId: r._id, restaurantId: r._id, zoneId: r.zoneId, items: [{ itemId: 'i', name: 'x', price: 100, quantity: 1 }], deliveryAddress: { street: 's', city: 'c', state: 'st' },
                pricing: { subtotal: 100, total: 130, tax: 5, platformFeeGst: 2 }, payment: { method: 'cash', status: 'paid' }, orderStatus: 'delivered', ...over,
            });
            await order(a); await order(a, { pricing: { subtotal: 200, total: 250, tax: 10, platformFeeGst: 3 } });
            await order(a, { orderStatus: 'cancelled_by_user' }); // not counted
            await order(b);
            const all = (await as(sa)('GET', '/reports/tax')).body.data;
            const alpha = all.reports.find((x) => x.incomeSource === 'Tax Alpha');
            assert.equal(alpha.orders, 2); assert.equal(alpha.orderAmount, 380); assert.equal(alpha.restaurantTax, 15); assert.equal(alpha.tax, 20);
            assert.equal(all.stats.totalOrders, 3); assert.equal(all.stats.totalOrderAmount, 510); assert.equal(all.stats.totalRestaurantTax, 20);
            const future = (await as(sa)('GET', '/reports/tax?fromDate=2999-01-01')).body.data;
            assert.deepEqual([future.reports.length, future.stats.totalOrders], [0, 0]);
            assert.equal((await as(sa)('GET', '/reports/tax?fromDate=garbage&toDate=%7B%7D')).status, 200);
            const limited = await app.makeAdmin({ permissions: ['reports.read'], foodZoneIds: [zoneA._id] });
            const mine = (await as(limited)('GET', '/reports/tax')).body.data;
            assert.deepEqual(mine.reports.map((x) => x.incomeSource), ['Tax Alpha']);
        });
    });

    // ------------------------------------------------------------------------------------------------ feedback experience
    describe('feedback experience report', () => {
        const seed = async () => {
            const cust = await Customer.create({ name: 'Asha', phone: '9400000001', email: 'asha@example.com' });
            const shop = await makeRestaurant({ restaurantName: 'Spice Hub', ownerName: 'Ravi', ownerPhone: '9800011111' });
            await FeedbackExperience.create({ userId: cust._id, module: 'user', rating: 5, comment: 'Great app', createdAt: new Date('2026-10-01T10:00:00Z') });
            await FeedbackExperience.create({ userId: cust._id, module: 'user', rating: 1, comment: 'Crashes', createdAt: new Date('2026-10-10T10:00:00Z') });
            await FeedbackExperience.create({ userId: shop._id, restaurantId: shop._id, module: 'restaurant', rating: 3, comment: 'Okay', category: 'Payout & Settlement', createdAt: new Date('2026-10-20T10:00:00Z') });
            return { cust, shop };
        };

        test('list: the shape the report page reads, who sent it, and statistics on the 1-10 scale', async () => {
            const { shop } = await seed();
            const res = await as(sa)('GET', '/feedback-experiences?limit=1000');
            assert.equal(res.status, 200, res.text);
            const d = res.body.data;
            assert.equal(d.feedbacks.length, 3);
            assert.equal(d.feedbacks[0].module, 'restaurant'); // newest first
            const mine = d.feedbacks.find((x) => x.module === 'restaurant');
            assert.equal(mine.userName, 'Spice Hub'); assert.equal(mine.userPhone, '9800011111'); assert.equal(mine.category, 'Payout & Settlement');
            assert.equal(mine.restaurantId.restaurantName, 'Spice Hub'); assert.equal(String(mine.restaurantId._id), String(shop._id));
            const user = d.feedbacks.find((x) => x.rating === 5);
            assert.equal(user.category, ''); assert.equal(user.userName, 'Asha'); assert.equal(user.userEmail, 'asha@example.com'); assert.equal(user.restaurantId, null);
            assert.deepEqual(d.statistics, { totalFeedback: 3, averageRating: 6, minRating: 2, maxRating: 10 });
            assert.equal(d.pagination.total, 3);
        });

        test('filters: module, 1-10 rating, experience band, date range; hostile values are ignored', async () => {
            await seed();
            const call = as(sa);
            const n = async (q) => (await call('GET', `/feedback-experiences?${q}`)).body.data.feedbacks.length;
            assert.equal(await n('module=user'), 2);
            assert.equal(await n('module=restaurant'), 1);
            assert.equal(await n('module=bogus'), 3);
            assert.equal(await n('rating=10'), 1); // 10 on the page is 5 stars
            assert.equal(await n('rating=2'), 1);
            assert.equal(await n('experience=very_good'), 1);
            assert.equal(await n('experience=average'), 1);
            assert.equal(await n('experience=bogus'), 3);
            assert.equal(await n('startDate=2026-10-05&endDate=2026-10-15'), 1);
            assert.equal(await n('startDate=2026-10-20&endDate=2026-10-20'), 1); // the whole end day counts
            assert.equal(await n('startDate=garbage'), 3);
            assert.equal(await n('module[$ne]=user&rating[$gt]=1'), 3);
            const empty = (await call('GET', '/feedback-experiences?module=delivery')).body.data;
            assert.deepEqual(empty.statistics, { totalFeedback: 0, averageRating: 0, minRating: 0, maxRating: 0 });
            const paged = (await call('GET', '/feedback-experiences?limit=2&page=2')).body.data;
            assert.equal(paged.feedbacks.length, 1); assert.equal(paged.pagination.pages, 2);
            assert.equal((await call('GET', '/feedback-experiences?limit=-5&page=abc')).status, 200);
        });

        test('delete removes one entry with an audit row; unknown and bad ids; permissions', async () => {
            await seed();
            const call = as(sa);
            const one = (await call('GET', '/feedback-experiences')).body.data.feedbacks[0];
            assert.equal((await call('DELETE', `/feedback-experiences/${one.id}`)).status, 200);
            assert.equal(await FeedbackExperience.countDocuments({}), 2);
            assert.equal(await audits('support.feedback_delete'), 1);
            assert.equal((await call('DELETE', `/feedback-experiences/${one.id}`)).status, 404);
            assert.equal((await call('DELETE', '/feedback-experiences/nope')).status, 400);
            const reader = await app.makeAdmin({ permissions: ['support.read'] });
            assert.equal((await as(reader)('GET', '/feedback-experiences')).status, 200);
            assert.equal((await as(reader)('DELETE', `/feedback-experiences/${(await FeedbackExperience.findOne({}))._id}`)).status, 403);
            assert.equal(await FeedbackExperience.countDocuments({}), 2);
        });
    });
    // ------------------------------------------------------------------------------------------------ one document at a time (an application)
    describe('document checks of an application', () => {
        const applicant = (over = {}) => makeRestaurant({ status: 'pending', panNumber: 'ABCDE1234F', nameOnPan: 'Ravi', panImage: PRIVATE_KEY, fssaiNumber: '12345678901234', fssaiImage: PRIVATE_KEY, ...over });
        const check = (id, group, verdict, body) => as(sa)('POST', `/restaurants/${id}/document-checks/${group}/${verdict}`, body);
        const told = (id) => Notification.find({ recipientType: 'RESTAURANT', recipientId: id }).lean();

        test('the join request and the pending list show who referred the applicant; one without a referrer shows none', async () => {
            const friend = await makeRestaurant({ status: 'approved', restaurantName: 'Friend Kitchen', referralCode: 'FRIEND1' });
            const a = await applicant({ referredBy: friend._id });
            const b = await applicant({ ownerPhone: '9800099999' });
            const rows = (await as(sa)('GET', '/restaurants/pending')).body.data.restaurants;
            const ra = rows.find((x) => String(x._id) === String(a._id)); const rb = rows.find((x) => String(x._id) === String(b._id));
            assert.deepEqual([ra.referrer.name, ra.referrer.code], ['Friend Kitchen', 'FRIEND1']);
            assert.equal(rb.referrer, undefined);
        });

        test('turning one document down sends the application back with that document own reason; the others are untouched; the owner is told', async () => {
            const r = await applicant();
            assert.equal((await check(r._id, 'pan', 'reject', {})).status, 400, 'a reason is required');
            assert.equal((await check(r._id, 'pan', 'reject', { reason: 'ab' })).status, 400);
            assert.equal((await check(r._id, 'passport', 'reject', { reason: 'not a document' })).status, 400, 'unknown document');
            const res = await check(r._id, 'pan', 'reject', { reason: 'PAN photo is blurry' });
            assert.equal(res.status, 200, res.text);
            assert.deepEqual(res.body.data.documentChecks.pan, { label: 'PAN card', status: 'rejected', reason: 'PAN photo is blurry' });
            assert.equal(res.body.data.documentChecks.fssai.status, 'pending', 'the others were not decided');
            const doc = await FoodRestaurant.findById(r._id).lean();
            assert.deepEqual([doc.status, doc.rejectionReason], ['rejected', 'PAN card: PAN photo is blurry']);
            const n = await told(r._id);
            assert.deepEqual(n.map((x) => x.title), ['Documents not approved']);
            assert.match(n[0].message, /PAN card: PAN photo is blurry/);
            assert.equal(await audits('restaurant.document_check_reject'), 1);
        });

        test('the application cannot be approved while any document is turned down; accepting it again frees it; approval accepts every document', async () => {
            const r = await applicant();
            await check(r._id, 'fssai', 'approve');
            await check(r._id, 'pan', 'reject', { reason: 'PAN photo is blurry' });
            const blocked = await as(sa)('PATCH', `/restaurants/${r._id}/approve`);
            assert.equal(blocked.status, 409, blocked.text);
            assert.equal(blocked.body.code ?? blocked.body.error?.code, 'DOCUMENT_REJECTED');
            assert.match(blocked.body.message, /PAN card is marked not approved/);
            assert.equal((await FoodRestaurant.findById(r._id).lean()).status, 'rejected', 'still not approved');
            // the admin changes their mind about the only turned-down document: the application is back in the queue, ready to approve
            const back = await check(r._id, 'pan', 'approve');
            assert.equal(back.status, 200, back.text);
            const queue = await FoodRestaurant.findById(r._id).lean();
            assert.deepEqual([queue.status, queue.rejectionReason], ['pending', '']);
            const ok = await as(sa)('PATCH', `/restaurants/${r._id}/approve`);
            assert.equal(ok.status, 200, ok.text);
            const live = await FoodRestaurant.findById(r._id).lean();
            assert.equal(live.status, 'approved');
            assert.deepEqual(['pan', 'gst', 'fssai'].map((g) => live.documentChecks[g].status), ['approved', 'approved', 'approved']);
        });

        test('two turned-down documents are both named; a live restaurant has no checks (its changes are Document Reviews); an outsider is refused', async () => {
            const r = await applicant();
            await check(r._id, 'pan', 'reject', { reason: 'blurry' });
            await check(r._id, 'fssai', 'reject', { reason: 'expired' });
            assert.equal((await FoodRestaurant.findById(r._id).lean()).rejectionReason, 'PAN card: blurry; FSSAI licence: expired');
            assert.match((await as(sa)('PATCH', `/restaurants/${r._id}/approve`)).body.message, /PAN card and FSSAI licence are marked not approved/);
            const live = await makeRestaurant({ status: 'approved' });
            assert.equal((await check(live._id, 'pan', 'reject', { reason: 'blurry' })).status, 409);
            assert.equal((await check('665f1f77bcf86cd799439011', 'pan', 'approve')).status, 404);
            const reader = await app.makeAdmin({ permissions: ['restaurants.read'] });
            assert.equal((await as(reader)('POST', `/restaurants/${r._id}/document-checks/pan/approve`)).status, 403, 'read access cannot decide');
        });
    });
});

describe('admin: outlet change reviews (real app, real replica set)', () => {
    let app; let sa; let zone; let r; let owner;
    before(async () => { app = await startAdminApp(); await Promise.all([FoodRestaurant.init(), FoodOutlet.init()]); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        sa = await app.superAdmin();
        zone = await FoodZone.create({ name: 'Indore', coordinates: sq(22.6, 22.85, 75.7, 76.0) });
        r = await makeRestaurant({ restaurantName: 'Spice Garden', zoneId: zone._id });
        owner = signAccessToken({ userId: String(r._id), role: 'RESTAURANT' });
    });
    const admin = (method, path, body) => app.call(method, `/food/admin${path}`, { token: sa.token, body });
    const mine = (method, path, body) => app.call(method, `/food/restaurant${path}`, { token: owner, body });
    const LIVE = {
        name: 'Spice Garden Vijay Nagar', openingTime: '09:00', closingTime: '23:00', openDays: 'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday',
        addressLine1: '12 MG Road', city: 'Indore', latitude: 22.72, longitude: 75.86, isVeg: false, cuisines: 'North Indian', contactNumber: '9811112222', estimatedDeliveryTimeMinutes: 30,
    };

    test('a live outlet edit waits: the restaurant keeps trading on what is on file, the admin sees before and after, approving puts it on file', async () => {
        assert.equal((await mine('PUT', '/outlet', LIVE)).status, 200, 'first setup applies at once');
        const edit = await mine('PUT', '/outlet', { closingTime: '23:30', addressLine1: '99 New Road' });
        assert.equal(edit.status, 200, edit.text);
        assert.equal(edit.body.data.review.status, 'pending');
        assert.equal((await FoodRestaurant.findById(r._id).lean()).closingTime, '23:00', 'still live on the old hours');

        const list = await admin('GET', '/restaurants/outlet-reviews');
        assert.equal(list.status, 200, list.text);
        assert.equal(list.body.data.reviews.length, 1);
        const f = Object.fromEntries(list.body.data.reviews[0].review.fields.map((x) => [x.key, x]));
        assert.deepEqual([f.closingTime.before, f.closingTime.after], ['23:00', '23:30']);
        assert.deepEqual([f.addressLine1.before, f.addressLine1.after], ['12 MG Road', '99 New Road']);

        const ok = await admin('POST', `/restaurants/${r._id}/outlet-review/approve`, {});
        assert.equal(ok.status, 200, ok.text);
        const live = await FoodRestaurant.findById(r._id).lean();
        assert.deepEqual([live.closingTime, live.addressLine1, live.outletReview.status], ['23:30', '99 New Road', 'approved']);
        assert.equal((await FoodOutlet.findOne({ restaurantId: r._id }).lean()).closingTime, '23:30');
        assert.equal((await mine('GET', '/outlet')).body.data.review, null, 'nothing is waiting any more');
        assert.equal((await admin('GET', '/restaurants/outlet-reviews')).body.data.reviews.length, 0);
        assert.equal((await admin('POST', `/restaurants/${r._id}/outlet-review/approve`, {})).status, 409, 'a second approve finds nothing waiting');
    });

    test('several edits before the admin looks add up into one request; rejecting needs a reason, keeps what is on file and shows the owner why', async () => {
        await mine('PUT', '/outlet', LIVE);
        await mine('PUT', '/outlet', { closingTime: '23:30' });
        await mine('PUT', '/outlet', { description: 'Patio now open' });
        const rv = (await admin('GET', '/restaurants/outlet-reviews')).body.data.reviews;
        assert.equal(rv.length, 1);
        assert.deepEqual(rv[0].review.fields.map((x) => x.key).sort(), ['closingTime', 'description']);
        assert.equal((await admin('POST', `/restaurants/${r._id}/outlet-review/reject`, {})).status, 400);
        const no = await admin('POST', `/restaurants/${r._id}/outlet-review/reject`, { reason: 'Hours do not match the licence' });
        assert.equal(no.status, 200, no.text);
        assert.equal((await FoodRestaurant.findById(r._id).lean()).closingTime, '23:00');
        const seen = (await mine('GET', '/outlet')).body.data;
        assert.deepEqual([seen.review.status, seen.review.rejectionReason], ['rejected', 'Hours do not match the licence']);
        assert.equal(seen.outlet.closingTime, '23:00', 'the owner is back to what is live');
        const again = await mine('PUT', '/outlet', { closingTime: '23:15' });
        assert.equal(again.body.data.review.status, 'pending', 'a new edit goes to the admin again');
    });

    test('a rejected outlet that the owner fixes applies the edit directly and goes back to the admin as pending', async () => {
        const fresh = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Rau', outletName: 'Rau', ownerName: 'Ravi', ownerPhone: r.ownerPhone, status: 'rejected', rejectionReason: 'Pin is wrong' });
        const res = await app.call('PUT', `/food/restaurant/outlets/${fresh._id}/details`, { token: owner, body: LIVE });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.body.data.review, null);
        const row = await FoodRestaurant.findById(fresh._id).lean();
        assert.deepEqual([row.status, row.closingTime, row.rejectionReason], ['pending', '23:00', '']);
    });

    test('the opening hours of a live outlet wait for the admin like the rest of the outlet; the live hours keep applying; approving puts them on file', async () => {
        const week = (over = {}) => Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, over[d] || { isOpen: true, openingTime: '09:00', closingTime: '23:00' }]));
        assert.equal((await mine('PUT', '/outlet', LIVE)).status, 200, 'the outlet is set up and live');
        const first = await mine('PUT', '/outlet-timings', { outletTimings: week({ Sunday: { isOpen: false } }) });
        assert.equal(first.status, 200, first.text);
        assert.equal(first.body.data.review.status, 'pending');
        const live = await FoodRestaurant.findById(r._id).lean();
        assert.equal(live.outletTimings?.Sunday, undefined, 'still on the old hours');
        const got = (await mine('GET', '/outlet-timings')).body.data;
        assert.deepEqual([got.outletTimings.Sunday.isOpen, got.review.status], [false, 'pending'], 'the owner sees what they asked for');
        assert.equal((await mine('PUT', '/outlet-timings', { outletTimings: week({ Monday: { isOpen: true, openingTime: '10:00', closingTime: '10:00' } }) })).status, 400, 'bad hours are refused before anything waits');

        const q = (await admin('GET', '/restaurants/outlet-reviews')).body.data.reviews;
        assert.equal(q.length, 1);
        const f = q[0].review.fields.find((x) => x.key === 'outletTimings');
        assert.ok(f && /Sun closed/.test(f.after), JSON.stringify(f));

        assert.equal((await admin('POST', `/restaurants/${r._id}/outlet-review/approve`, {})).status, 200);
        const now = await FoodRestaurant.findById(r._id).lean();
        assert.deepEqual([now.outletTimings.Sunday.isOpen, now.outletTimings.Monday.openingTime, now.outletReview.status], [false, '09:00', 'approved']);
        assert.ok(!now.openDays.includes('Sunday'), 'the customer-facing open days follow the new hours');
        assert.equal((await mine('GET', '/outlet-timings')).body.data.review, null);
    });

    test('hours of an outlet that is not live yet apply at once', async () => {
        const week = Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => [d, { isOpen: true, openingTime: '08:00', closingTime: '20:00' }]));
        const res = await mine('PUT', '/outlet-timings', { outletTimings: week });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.body.data.review, null);
        assert.equal((await FoodRestaurant.findById(r._id).lean()).outletTimings.Monday.openingTime, '08:00');
    });

    test('an owner edits another of their outlets without switching; another owner outlet is refused', async () => {
        const rau = await FoodRestaurant.create({ restaurantName: 'Spice Garden - Rau', outletName: 'Rau', ownerName: 'Ravi', ownerPhone: r.ownerPhone, status: 'approved', zoneId: zone._id });
        const other = await makeRestaurant({ restaurantName: 'Somebody Else' });
        const path = (id) => `/food/restaurant/outlets/${id}/details`;
        assert.equal((await app.call('PUT', path(rau._id), { token: owner, body: LIVE })).status, 200);
        const edit = await app.call('PUT', path(rau._id), { token: owner, body: { closingTime: '22:00' } });
        assert.equal(edit.body.data.review.status, 'pending');
        assert.equal((await app.call('GET', path(rau._id), { token: owner })).body.data.outlet.closingTime, '22:00');
        assert.equal((await app.call('GET', path(other._id), { token: owner })).status, 403);
        assert.equal((await app.call('PUT', path(other._id), { token: owner, body: LIVE })).status, 403);
        assert.equal((await FoodRestaurant.findById(other._id).lean()).outletReview, undefined);
    });
});
