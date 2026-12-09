import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/qcAdminHarness.js';
import { makeRestaurant } from '../helpers/qcFactories.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { PlatformProfile } from '../../src/core/settings/platformProfile.model.js';
import { credentials } from '../../src/core/settings/credentials.js';
import { mapSettings } from '../../src/core/settings/mapSettings.js';
import { ThirdPartySetting } from '../../src/core/settings/thirdParty.model.js';
import { Notification } from '../../src/core/notifications/inbox.js';
import { SupportTicket } from '../../src/core/support/tickets.js';
import { Customer } from '../../src/core/customers/customer.model.js';
import { ShowcaseItem, CmsPage } from '../../src/core/content/cms.models.js';
import { ContactMessage, SafetyReport, DiningCategory } from '../../src/verticals/quickCommerce/domains/admin/engage.models.js';
import { QCSeller } from '../../src/verticals/quickCommerce/domains/restaurants/restaurant.model.js';
import { QCDeliveryPartner } from '../../src/verticals/quickCommerce/domains/delivery/deliveryPartner.model.js';

const SECRET = 'sekret-value-ABCD1234';

describe('admin: CMS and landing, settings and secrets, notifications, support, dining (real app)', () => {
    let app; let sa; let mails;
    before(async () => { app = await startAdminApp(); await Notification.init(); await SupportTicket.init(); await DiningCategory.init(); await CmsPage.init(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => { await app.db.clear(); sa = await app.superAdmin(); credentials.invalidateCache(); mapSettings.invalidateCache(); });
    const call = (method, path, body, over = {}) => app.call(method, `/qc/admin${path}`, { token: over.as === null ? undefined : (over.as || sa).token, body });
    const root = (method, path, body, over = {}) => app.call(method, path, { token: over.as === null ? undefined : (over.as || sa).token, body });
    const audits = (action) => AuditLog.countDocuments({ action });

    describe('CMS pages', () => {
        test('saved HTML is cleaned of scripts and handlers, served publicly, and edits are audited', async () => {
            const dirty = '<h1>Terms</h1><script>alert(1)</script><img src=x onerror="steal()"><a href="javascript:alert(1)">go</a><p>Fine</p>';
            const put = await call('PUT', '/pages-social-media/terms', { title: 'Terms', content: dirty });
            assert.equal(put.status, 200, put.text);
            assert.ok(!/<script|onerror|javascript:/i.test(put.body.data.content), put.body.data.content);
            assert.ok(put.body.data.content.includes('<p>Fine</p>'));
            const pub = await root('GET', '/qc/pages/terms', undefined, { as: null });
            assert.equal(pub.status, 200);
            assert.ok(!/<script|onerror/i.test(pub.text));
            assert.equal((await root('GET', '/qc/pages/does_not_exist', undefined, { as: null })).status, 404);
            assert.equal((await root('GET', '/qc/pages/..%2Fetc', undefined, { as: null })).status, 404);
            assert.equal((await call('PUT', '/pages-social-media/Bad Key!', { content: 'x' })).status, 400);
            assert.equal(await audits('cms.page_update'), 1);
        });

        test('structured pages (about, help & support) keep their fields, with every string cleaned and depth bounded', async () => {
            const help = { title: 'Help', description: 'Ask us', contactEmail: 'a@b.co', categories: [{ title: 'Orders', faqs: [{ question: 'Where?', answer: 'Here <script>x()</script>ok' }] }] };
            const r = await call('PUT', '/pages-social-media/help-support', help);
            assert.equal(r.status, 200, r.text);
            const got = (await root('GET', '/qc/pages/help_support', undefined, { as: null })).body.data;
            assert.equal(got.categories[0].faqs[0].answer, 'Here ok');
            assert.equal(got.contactEmail, 'a@b.co');
            const deep = (n) => (n === 0 ? 'x' : { a: deep(n - 1) });
            assert.equal((await call('PUT', '/pages-social-media/about', { appName: 'X', nested: deep(20) })).status, 400);
            assert.equal((await call('PUT', '/pages-social-media/about', { appName: 'Super', features: [{ title: 'Fast' }], $where: '1' })).status, 200);
            assert.ok(!('$where' in ((await call('GET', '/pages-social-media/about')).body.data)));
        });

        test('only a cms writer can edit; a reader can only read', async () => {
            const reader = await app.makeAdmin({ permissions: ['cms.read'] });
            assert.equal((await call('GET', '/pages-social-media/terms', undefined, { as: reader })).status, 200);
            assert.equal((await call('PUT', '/pages-social-media/terms', { content: 'x' }, { as: reader })).status, 403);
        });
    });

    describe('landing page', () => {
        test('public settings need no sign-in; saving validates links and email and cleans HTML', async () => {
            assert.equal((await root('GET', '/common/landing-page/settings', undefined, { as: null })).status, 200);
            assert.equal((await root('PATCH', '/admin/landing-page/settings', { hero_title: 'x' }, { as: null })).status, 401);
            const bad = (body) => root('PATCH', '/admin/landing-page/settings', body);
            assert.equal((await bad({ video_url: 'javascript:alert(1)' })).status, 400);
            assert.equal((await bad({ contact_email: 'nope' })).status, 400);
            assert.equal((await bad({ contact_location: { lat: 500 } })).status, 400);
            assert.equal((await bad({ faqs: [{ question: '', answer: 'a' }] })).status, 400);
            assert.equal((await bad({})).status, 400);
            const ok = await bad({ hero_title: 'Order food', logo_url: 'https://cdn.example.com/l.png', social_links: { instagram: 'https://instagram.com/x' }, faqs: [{ question: 'Q1?', answer: 'A1' }], pages: { about_us: '<p>Hi</p><script>x()</script>' }, contact_location: { lat: 22.7, lng: 75.8 } });
            assert.equal(ok.status, 200, ok.text);
            const pub = (await root('GET', '/common/landing-page/settings', undefined, { as: null })).body.data;
            assert.equal(pub.hero_title, 'Order food');
            assert.equal(pub.faqs.length, 1);
            assert.equal(pub.pages.about_us, '<p>Hi</p>');
            assert.equal(pub.social_links.instagram, 'https://instagram.com/x');
            assert.ok(!('updatedBy' in pub));
            const reader = await app.makeAdmin({ permissions: ['cms.read'] });
            assert.equal((await root('PATCH', '/admin/landing-page/settings', { hero_title: 'hack' }, { as: reader })).status, 403);
            assert.equal(await audits('cms.landing_update'), 1);
        });

        test('banners: visitors see only live ones, the panel sees all; toggle, order, delete; bad links refused', async () => {
            const base = '/qc/showcase-items';
            const mk = (body) => root('POST', base, body);
            assert.equal((await mk({ title: 'No image' })).status, 400);
            assert.equal((await mk({ title: 'Bad', imageUrl: 'javascript:alert(1)' })).status, 400);
            assert.equal((await mk({ title: 'Bad link', imageUrl: 'https://x.test/a.png', ctaLink: 'javascript:1' })).status, 400);
            assert.equal((await mk({ title: 'Dates', imageUrl: 'https://x.test/a.png', startDate: '2030-02-01', endDate: '2030-01-01' })).status, 400);
            const live = await mk({ title: 'Live', imageUrl: 'https://x.test/live.png' });
            const off = await mk({ title: 'Off', imageUrl: 'https://x.test/off.png', isActive: false });
            const future = await mk({ title: 'Future', imageUrl: 'https://x.test/f.png', startDate: new Date(Date.now() + 86_400_000).toISOString() });
            assert.equal(live.status, 201);
            // the panel's multipart form sends the switch as text, and in-app links start with app:
            const textual = await mk({ title: 'Text flag', imageUrl: 'https://x.test/t.png', isActive: 'false', ctaLink: 'app:grocery' });
            assert.equal(textual.status, 201, textual.text);
            assert.equal(textual.body.data.item.isActive, false);
            assert.equal((await root('DELETE', `${base}/${textual.body.data.item.id}`)).status, 200);
            const visitor = await root('GET', base, undefined, { as: null });
            assert.deepEqual(visitor.body.data.banners.map((b) => b.title), ['Live']);
            const panel = await root('GET', base);
            assert.equal(panel.body.data.banners.length, 3);
            const id = off.body.data.item.id;
            assert.equal((await root('PATCH', `${base}/${id}/status`, { isActive: true })).status, 200);
            assert.equal((await root('GET', base, undefined, { as: null })).body.data.banners.length, 2);
            assert.equal((await root('PATCH', `${base}/${id}/status`, {}, { as: null })).status, 401);
            const fresh = await app.makeAdmin({ permissions: [] });
            assert.equal((await root('POST', base, { title: 'x', imageUrl: 'https://x.test/a.png' }, { as: fresh })).status, 403);
            assert.equal((await root('DELETE', `${base}/${future.body.data.item.id}`)).status, 200);
            assert.equal((await root('DELETE', `${base}/${future.body.data.item.id}`)).status, 404);
            assert.equal((await root('GET', `${base}/landing/categories`, undefined, { as: null })).status, 200);
            assert.equal((await root('POST', `${base}/landing/explore-more`, { label: 'Pizza', link: '/pizza', imageUrl: 'https://x.test/p.png' })).status, 201);
            assert.equal((await root('GET', `${base}/landing/explore-more`, undefined, { as: null })).body.data.items.length, 1);
            assert.equal((await root('POST', `${base}/home-promotion`, { title: 'Promo', imageUrl: 'https://x.test/h.png' })).status, 201);
            assert.equal((await root('GET', `${base}/home-promotion`, undefined, { as: null })).body.banners.length, 1);
            assert.equal(await ShowcaseItem.countDocuments(), 4);
        });

        test('landing sections the panel uses: under-250 and dining banners (several pictures at once), gourmet restaurants, the shelf price and the runtime env', async () => {
            const b = '/qc/showcase-items';
            for (const section of ['under-250', 'dining']) {
                const made = await root('POST', `${b}/${section}`, { title: `${section} one`, imageUrl: 'https://x.test/a.png', ctaText: '20% OFF' });
                assert.equal(made.status, 201, made.text);
                const list = await root('GET', `${b}/${section}`);
                assert.equal(list.body.data.banners.length, 1);
                assert.equal(list.body.data.banners[0].ctaText, '20% OFF');
                const id = made.body.data.item.id;
                assert.equal((await root('PATCH', `${b}/${section}/${id}/status`, {})).body.data.item.isActive, false);
                assert.equal((await root('PATCH', `${b}/${section}/${id}/order`, { order: 3 })).status, 200);
                // an item of another section cannot be reached through this one
                assert.equal((await root('DELETE', `${b}/${section === 'dining' ? 'under-250' : 'dining'}/${id}`)).status, 404);
                assert.equal((await root('DELETE', `${b}/${section}/${id}`)).status, 200);
            }
            assert.equal((await root('POST', `${b}/dining/multiple`, {})).status, 400); // no pictures
            // the guest list shows live items only
            await root('POST', `${b}/dining`, { title: 'Live', imageUrl: 'https://x.test/b.png' });
            await root('POST', `${b}/dining`, { title: 'Hidden', imageUrl: 'https://x.test/c.png', isActive: false });
            const guest = await root('GET', `${b}/dining/public`, undefined, { as: null });
            assert.deepEqual(guest.body.data.banners.map((x) => x.title), ['Live']);
            // gourmet: approved restaurants only, once each, with the restaurant's details
            const rest = await makeRestaurant({ restaurantName: 'Gourmet Hall', status: 'approved' });
            const pending = await makeRestaurant({ restaurantName: 'Not Yet', status: 'pending' });
            assert.equal((await root('POST', `${b}/gourmet`, { restaurantId: String(pending._id) })).status, 400);
            const add = await root('POST', `${b}/gourmet`, { restaurantId: String(rest._id) });
            assert.equal(add.status, 201, add.text);
            assert.equal((await root('POST', `${b}/gourmet`, { restaurantId: String(rest._id) })).status, 409);
            const g = (await root('GET', `${b}/gourmet`)).body.data.restaurants;
            assert.equal(g.length, 1); assert.equal(g[0].restaurant.name, 'Gourmet Hall');
            assert.equal((await root('PATCH', `${b}/gourmet/${g[0].id}/status`, {})).status, 200);
            assert.equal((await root('GET', `${b}/gourmet`, undefined, { as: null })).body.data.restaurants.length, 0);
            assert.equal((await root('DELETE', `${b}/gourmet/${g[0].id}`)).status, 200);
            // the value shelf ceiling: saved from the panel, read by the customer app without signing in
            assert.equal((await root('GET', '/qc/landing/settings/public', undefined, { as: null })).body.data.ninetyNineStoreMaxPrice, 99);
            assert.equal((await root('PATCH', '/admin/landing-page/settings', { ninetyNineStoreMaxPrice: 149 })).status, 200);
            assert.equal((await root('PATCH', '/admin/landing-page/settings', { ninetyNineStoreMaxPrice: 0 })).status, 400);
            assert.equal((await root('GET', '/qc/landing/settings/public', undefined, { as: null })).body.data.ninetyNineStoreMaxPrice, 149);
            // the browser-safe runtime env needs no sign-in and serves no secret
            const env = await root('GET', '/env/public', undefined, { as: null });
            assert.equal(env.status, 200);
            assert.ok('VITE_GOOGLE_MAPS_API_KEY' in env.body.data);
            assert.ok(!/secret|password|serverKey/i.test(env.text));
        });

        test('linking restaurants to a banner checks they exist; landing hero settings validate', async () => {
            const b = (await root('POST', '/qc/showcase-items', { title: 'B', imageUrl: 'https://x.test/a.png' })).body.data.item;
            const r = await makeRestaurant();
            assert.equal((await root('PATCH', `/qc/showcase-items/${b.id}/link-restaurants`, { restaurantIds: ['665f1f77bcf86cd799439011'] })).status, 400);
            assert.equal((await root('PATCH', `/qc/showcase-items/${b.id}/link-restaurants`, { restaurantIds: [String(r._id)] })).status, 200);
            assert.equal((await root('PATCH', '/qc/hero-banners/landing/settings', { recommendedRestaurantIds: ['665f1f77bcf86cd799439011'] })).status, 400);
            assert.equal((await root('PATCH', '/qc/hero-banners/landing/settings', { exploreMoreHeading: 'Explore', recommendedRestaurantIds: [String(r._id)] })).status, 200);
            assert.deepEqual((await root('GET', '/qc/hero-banners/landing/settings', undefined, { as: null })).body.data.settings.recommendedRestaurantIds, [String(r._id)]);
        });
    });

    describe('platform settings and secrets', () => {
        const patch = (body, over) => root('PATCH', '/platform/settings/profile', body, over);

        test('keys are stored but never returned in plain text, a masked re-save changes nothing, null clears', async () => {
            const r = await patch({ integrations: { razorpay: { keyId: 'rzp_test_abc12345', keySecret: SECRET, webhookSecret: 'whsec-0123456789' }, sms: { apiKey: 'smskey-XYZ-98765', senderId: 'QKDROP' }, email: { host: 'smtp.x.test', port: 587, user: 'u', pass: 'mailpass-5555' } } });
            assert.equal(r.status, 200, r.text);
            const all = r.text + (await root('GET', '/platform/settings/profile')).text;
            for (const s of [SECRET, 'whsec-0123456789', 'smskey-XYZ-98765', 'mailpass-5555']) assert.ok(!all.includes(s), `${s} leaked`);
            const got = (await root('GET', '/platform/settings/profile')).body.data;
            assert.equal(got.integrations.razorpay.keySecret, '••••••••1234');
            assert.equal(got.integrations.razorpay.inUse.mode, 'test');
            assert.equal(got.integrations.razorpay.inUse.source, 'master');
            assert.equal(got.integrations.razorpay.keyId, 'rzp_test_abc12345');
            const stored = await PlatformProfile.findById('platform').select('+integrations.razorpay.keySecret').lean();
            assert.equal(stored.integrations.razorpay.keySecret, SECRET);
            // saving the form back as the panel holds it (masked) keeps the real secret
            await patch({ integrations: { razorpay: { keyId: 'rzp_test_abc12345', keySecret: got.integrations.razorpay.keySecret, webhookSecret: got.integrations.razorpay.webhookSecret } } });
            assert.equal((await PlatformProfile.findById('platform').select('+integrations.razorpay.keySecret').lean()).integrations.razorpay.keySecret, SECRET);
            assert.equal((await credentials.razorpay()).keySecret, SECRET);
            // the audit entry says which fields changed, never what they held
            const logs = JSON.stringify(await AuditLog.find({ action: 'settings.profile_update' }).lean());
            for (const s of [SECRET, 'smskey-XYZ-98765', 'mailpass-5555']) assert.ok(!logs.includes(s));
            assert.ok(logs.includes('integrations.razorpay.keySecret'));
            await patch({ integrations: { sms: { apiKey: null } } });
            assert.equal((await root('GET', '/platform/settings/profile')).body.data.integrations.sms.hasApiKey, false);
        });

        test('a new Razorpay key id needs its secret, in the right format; only a super admin changes integrations', async () => {
            assert.equal((await patch({ integrations: { razorpay: { keyId: 'not-a-key' } } })).status, 400);
            assert.equal((await patch({ integrations: { razorpay: { keyId: 'rzp_live_abcdef123456' } } })).status, 400);
            assert.equal((await patch({ integrations: { razorpay: { keyId: 'rzp_live_abcdef123456', keySecret: SECRET } } })).status, 200);
            const sub = await app.makeAdmin({ permissions: ['settings.write'] });
            assert.equal((await patch({ integrations: { sms: { senderId: 'X' } } }, { as: sub })).status, 403);
            assert.equal((await patch({ brand: { name: 'Super Eats' } }, { as: sub })).status, 200); // plain settings are fine
            const reader = await app.makeAdmin({ permissions: ['settings.read'] });
            assert.equal((await root('GET', '/platform/settings/profile', undefined, { as: reader })).status, 200);
            assert.ok(!(await root('GET', '/platform/settings/profile', undefined, { as: reader })).text.includes(SECRET));
            assert.equal((await patch({ brand: { name: 'x' } }, { as: reader })).status, 403);
        });

        test('input is validated strictly: unknown keys, javascript: logos, junk emails; legal HTML is cleaned', async () => {
            assert.equal((await patch({ brand: { name: 'X', admin: true } })).status, 400);
            assert.equal((await patch({ brand: { logoUrl: 'javascript:alert(1)' } })).status, 400);
            assert.equal((await patch({ contact: { email: 'nope' } })).status, 400);
            assert.equal((await patch({ integrations: { razorpay: { keyId: { $ne: 1 } } } })).status, 400);
            const ok = await patch({ legal: { terms: '<p>T&C</p><script>evil()</script>' }, contact: { email: 'help@x.test', phone: '9999999999' } });
            assert.equal(ok.status, 200);
            assert.equal(ok.body.data.legal.terms, '<p>T&C</p>');
            assert.equal((await patch({})).body.message, 'Nothing changed');
        });

        test('format checks never call the provider and never echo secrets', async () => {
            const t = await root('POST', '/platform/settings/profile/test/razorpay', { keyId: 'rzp_test_abc12345', keySecret: SECRET });
            assert.equal(t.status, 200);
            assert.ok(!t.text.includes(SECRET));
            assert.equal((await root('POST', '/platform/settings/profile/test/razorpay', { keyId: 'bad', keySecret: SECRET })).status, 400);
            assert.equal((await root('POST', '/platform/settings/profile/test/nothing', {})).status, 404);
        });

        test('business settings: panel shape, public view has no secrets, validation', async () => {
            await patch({ integrations: { razorpay: { keyId: 'rzp_test_abc12345', keySecret: SECRET } } });
            const save = await call('PATCH', '/business-settings', { companyName: 'Super Eats', email: 'hi@super.test', phone: { countryCode: '+91', number: '9876543210' }, address: '1 MG Road', state: 'MP', pincode: '452001', region: 'India' });
            assert.equal(save.status, 200, save.text);
            const got = (await call('GET', '/business-settings')).body.data;
            assert.equal(got.companyName, 'Super Eats'); assert.equal(got.phone.number, '9876543210');
            const pub = await root('GET', '/qc/admin/business-settings/public', undefined, { as: null });
            assert.equal(pub.status, 200);
            assert.equal(pub.body.data.companyName, 'Super Eats');
            assert.ok(!pub.text.includes(SECRET) && !/keySecret|rzp_/.test(pub.text));
            assert.equal((await call('PATCH', '/business-settings', { email: 'bad' })).status, 400);
            assert.equal((await call('PATCH', '/business-settings', {})).status, 400);
            const form = '--B\r\nContent-Disposition: form-data; name="data"\r\n\r\n{"companyName":"Multipart Co"}\r\n--B--\r\n';
            const mp = await app.call('PATCH', '/qc/admin/business-settings', { token: sa.token, raw: form, headers: { 'content-type': 'multipart/form-data; boundary=B' } });
            assert.equal(mp.status, 200, mp.text);
            assert.equal(mp.body.data.companyName, 'Multipart Co');
        });

        test('map settings: the server key is masked and super-admin only; the browser key is shown', async () => {
            const sub = await app.makeAdmin({ permissions: ['settings.write'] });
            assert.equal((await call('PATCH', '/map-settings', { googleMapsApiKey: 'web-key' }, { as: sub })).status, 403);
            assert.equal((await call('PATCH', '/map-settings', { googleMapsApiKey: 'web-key-1234', googleMapsServerKey: 'server-secret-WXYZ9876' })).status, 200);
            const got = await call('GET', '/map-settings');
            assert.equal(got.body.data.googleMapsApiKey, 'web-key-1234');
            assert.ok(!got.text.includes('server-secret-WXYZ9876'));
            assert.equal(got.body.data.hasServerKey, true);
            assert.ok((await ThirdPartySetting.findOne({}).lean()).map_apis.google_map_key_for_distance_matrix === 'server-secret-WXYZ9876');
            // re-saving the masked value must not replace the real one
            await call('PATCH', '/map-settings', { googleMapsServerKey: got.body.data.googleMapsServerKey });
            assert.equal((await ThirdPartySetting.findOne({}).lean()).map_apis.google_map_key_for_distance_matrix, 'server-secret-WXYZ9876');
        });

        test('settings registry: unknown keys and out-of-range values are 400, a good value sticks and is audited', async () => {
            assert.equal((await root('PUT', '/platform/settings/nope.key', { level: 'global', value: 1 })).status, 400);
            assert.equal((await root('PUT', '/platform/settings/fees.platformFee', { level: 'global', value: -5 })).status, 400);
            assert.equal((await root('PUT', '/platform/settings/fees.platformFee', { level: 'galaxy', value: 5 })).status, 400);
            assert.equal((await root('PUT', '/platform/settings/fees.platformFee', { level: 'global', value: 7 })).status, 200);
            assert.equal((await root('GET', '/platform/settings/fees.platformFee/explain')).body.data.effective, 7);
            assert.ok((await root('GET', '/platform/settings/catalogue')).body.data.length > 5);
            assert.equal(await audits('settings.set'), 1);
        });

    });

    describe('notifications, support, dining', () => {
        test('broadcast: validated, written once per recipient to the inbox, retry-safe, and can be withdrawn', async () => {
            const c1 = await Customer.create({ phone: '9400000301', name: 'A' }); await Customer.create({ phone: '9400000302', name: 'B', isActive: false });
            const r = await makeRestaurant();
            assert.equal((await call('POST', '/notifications/broadcast', { title: 'x', message: 'hello', targetType: 'ALL' })).status, 400);
            assert.equal((await call('POST', '/notifications/broadcast', { title: 'Sale', message: 'Half price', targetType: 'EVERYONE' })).status, 400);
            assert.equal((await call('POST', '/notifications/broadcast', { title: 'Sale', message: 'Half price', targetType: 'CUSTOM', targets: [] })).status, 400);
            const sent = await call('POST', '/notifications/broadcast', { title: 'Sale', message: 'Half price', targetType: 'CUSTOMERS' });
            assert.equal(sent.status, 201, sent.text);
            assert.equal(sent.body.data.broadcast.recipientCount, 1); // the deactivated customer is skipped
            assert.equal(await Notification.countDocuments({ recipientType: 'USER', recipientId: c1._id }), 1);
            const custom = await call('POST', '/notifications/broadcast', { title: 'Hi', message: 'Just you', targetType: 'CUSTOM', targets: [{ ownerType: 'RESTAURANT', ownerId: String(r._id), label: 'R' }] });
            assert.equal(custom.status, 201);
            assert.equal(await Notification.countDocuments({ recipientType: 'RESTAURANT' }), 1);
            assert.equal((await call('GET', '/notifications/broadcast')).body.data.items.length, 2);
            const id = sent.body.data.broadcast.id;
            assert.equal((await call('DELETE', `/notifications/broadcast/${id}`)).status, 200);
            assert.equal((await call('DELETE', `/notifications/broadcast/${id}`)).status, 404);
            assert.equal((await Notification.findOne({ recipientId: c1._id })).dismissedAt !== null, true);
            assert.equal(await audits('notification.broadcast'), 2);
            const nope = await app.makeAdmin({ permissions: ['orders.write'] });
            assert.equal((await call('POST', '/notifications/broadcast', { title: 'Spam', message: 'to everyone', targetType: 'ALL' }, { as: nope })).status, 403);
        });

        test('support tickets: list by audience, answer once with a timestamp, bounded status values, stats', async () => {
            const u = await Customer.create({ phone: '9400000311', name: 'Cust' });
            const p = await QCDeliveryPartner.create({ phone: '9600000311', name: 'Rider', status: 'approved' });
            const mkT = (owner, type, over = {}) => SupportTicket.create({ ticketId: `T${Math.random().toString(36).slice(2, 8)}`, ownerType: type, ownerId: owner._id, subject: 'Help me', description: 'Something is wrong here', fingerprint: Math.random().toString(), slot: Math.random(), ...over });
            const t1 = await mkT(u, 'USER'); await mkT(p, 'DELIVERY_PARTNER');
            const users = await call('GET', '/support-tickets');
            assert.equal(users.body.data.tickets.length, 1);
            assert.equal(users.body.data.tickets[0].userName, 'Cust');
            assert.equal((await call('GET', '/delivery/support-tickets')).body.data.tickets.length, 1);
            assert.equal((await call('GET', '/delivery/support-tickets/stats')).body.data.stats.open, 1);
            // `source` splits customers from restaurants, and never lets a rider ticket into either list.
            await mkT({ _id: p._id }, 'RESTAURANT');
            assert.equal((await call('GET', '/support-tickets')).body.data.tickets.length, 2);
            assert.deepEqual((await call('GET', '/support-tickets?source=user')).body.data.tickets.map((t) => t.source), ['user']);
            assert.deepEqual((await call('GET', '/support-tickets?source=restaurant')).body.data.tickets.map((t) => t.source), ['restaurant']);
            assert.equal((await call('GET', '/support-tickets?source=delivery')).body.data.tickets.length, 2); // unknown value: no filter
            assert.deepEqual((await call('GET', '/delivery/support-tickets?source=user')).body.data.tickets.map((t) => t.source), ['delivery']); // a query value cannot widen the rider list
            assert.equal((await call('PATCH', `/support-tickets/${t1._id}`, { status: 'bogus' })).status, 400);
            assert.equal((await call('PATCH', `/support-tickets/${t1._id}`, { adminResponse: 'x' })).status, 400);
            const done = await call('PATCH', `/support-tickets/${t1._id}`, { adminResponse: 'We refunded the order.', status: 'resolved' });
            assert.equal(done.status, 200);
            assert.equal(done.body.data.ticket.status, 'resolved');
            assert.ok(done.body.data.ticket.respondedAt);
            const progress = await call('PATCH', `/support-tickets/${t1._id}`, { status: 'in_progress' });
            assert.equal(progress.body.data.ticket.status, 'in_progress');
            const wrongSide = await call('PATCH', `/delivery/support-tickets/${t1._id}`, { status: 'closed' });
            assert.equal(wrongSide.status, 404); // a customer ticket is not a rider ticket
        });

        test('contact messages and safety reports: list, filter, triage, delete', async () => {
            await ContactMessage.create({ name: 'Z', message: 'Great app', rating: 5 }); await ContactMessage.create({ name: 'Y', message: 'Meh', rating: 2 });
            assert.equal((await call('GET', '/contact-messages?rating=5')).body.data.reviews.length, 1);
            assert.equal((await call('GET', '/contact-messages?rating[$gt]=1')).body.data.reviews.length, 2);
            const s = await SafetyReport.create({ reporterType: 'USER', reporterId: (await Customer.create({ phone: '9400000321' }))._id, description: 'unsafe' });
            assert.equal((await call('PUT', `/safety-emergency-reports/${s._id}/status`, { status: 'weird' })).status, 400);
            assert.equal((await call('PUT', `/safety-emergency-reports/${s._id}/status`, { status: 'resolved' })).body.data.changed, true);
            assert.equal((await call('PUT', `/safety-emergency-reports/${s._id}/status`, { status: 'resolved' })).body.data.changed, false);
            assert.equal((await call('PUT', `/safety-emergency-reports/${s._id}/priority`, { priority: 'critical' })).status, 200);
            assert.equal((await call('DELETE', `/safety-emergency-reports/${s._id}`)).status, 200);
        });

        test('safety reports come most urgent first with the reporter named; contact messages filter by status and count', async () => {
            const who = await Customer.create({ phone: '9400000331', name: 'Aman Kuril' });
            const rider = await QCDeliveryPartner.create({ phone: '9600000331', name: 'Salim', status: 'approved' });
            const mk = (over) => SafetyReport.create({ reporterType: 'USER', reporterId: who._id, description: 'help', ...over });
            await mk({ description: 'old and low', priority: 'low' });
            await mk({ description: 'medium one', priority: 'medium' });
            await mk({ description: 'fixed already', priority: 'critical', status: 'resolved' });
            await mk({ description: 'rider is in danger', priority: 'critical', reporterType: 'DELIVERY_PARTNER', reporterId: rider._id });
            await mk({ description: 'high one', priority: 'high', orderRef: 'ORD-77' });
            const list = (await call('GET', '/safety-emergency-reports')).body.data;
            assert.deepEqual(list.reports.map((r) => r.description), ['rider is in danger', 'high one', 'medium one', 'old and low', 'fixed already']);
            assert.equal(list.reports[0].reporterName, 'Salim'); // named from the reporter's own record
            assert.equal(list.reports[1].reporterName, 'Aman Kuril');
            assert.deepEqual(list.stats, { open: 4, inProgress: 0, resolved: 1, criticalOpen: 1 });
            assert.equal((await call('GET', '/safety-emergency-reports?search=ORD-77')).body.data.reports.length, 1);
            assert.equal((await call('GET', '/safety-emergency-reports?priority=critical&status=open')).body.data.reports.length, 1);

            const a = await ContactMessage.create({ name: 'A', message: 'hello', status: 'new' });
            await ContactMessage.create({ name: 'B', message: 'seen', status: 'read' });
            await ContactMessage.create({ name: 'C', message: 'done', status: 'resolved' });
            const fresh = (await call('GET', '/contact-messages?status=new')).body.data;
            assert.deepEqual(fresh.reviews.map((m) => m.name), ['A']);
            assert.deepEqual(fresh.stats, { new: 1, read: 1, resolved: 1 }); // counts cover the whole inbox, not the filter
            assert.equal((await call('GET', '/contact-messages?status[$ne]=new')).body.data.reviews.length, 3); // query objects are ignored
            assert.equal((await call('PATCH', `/contact-messages/${a._id}`, { status: 'read' })).status, 200);
            assert.equal((await call('GET', '/contact-messages')).body.data.stats.new, 0);
        });

        test('dining: unique categories, restaurants can only use real categories, the main one must be among them', async () => {
            const a = (await call('POST', '/dining/categories', { name: 'Fine dining' })).body.data.category;
            assert.equal((await call('POST', '/dining/categories', { name: '  fine  DINING ' })).status, 409);
            const b = (await call('POST', '/dining/categories', { name: 'Cafe' })).body.data.category;
            const r = await makeRestaurant();
            const url = `/dining/restaurants/${r._id}`;
            assert.equal((await call('PATCH', url, { categoryIds: ['665f1f77bcf86cd799439011'] })).status, 400);
            assert.equal((await call('PATCH', url, { categoryIds: [a.id], primaryCategoryId: b.id })).status, 400);
            assert.equal((await call('PATCH', url, { isEnabled: true, maxGuests: 0 })).status, 400);
            assert.equal((await call('PATCH', url, { isEnabled: true, maxGuests: 8, categoryIds: [a.id, b.id], primaryCategoryId: a.id })).status, 200);
            const list = await call('GET', '/dining/restaurants');
            assert.deepEqual(list.body.data.restaurants[0].categoryIds.sort(), [a.id, b.id].sort());
            assert.equal((await call('DELETE', `/dining/categories/${a.id}`)).status, 200);
            const after = (await QCSeller.findById(r._id).lean()).diningSettings;
            assert.deepEqual(after.categoryIds.map(String), [b.id]);
            assert.equal(after.primaryCategoryId, null);
        });

        test('one-document settings (referral, rider help, restaurant withdrawal minimum) validate and merge', async () => {
            assert.equal((await call('PUT', '/restaurant-withdrawal-setting', { minimumAmount: -1 })).status, 400);
            assert.equal((await call('PUT', '/restaurant-withdrawal-setting', { minimumAmount: 500 })).status, 200);
            assert.equal((await call('GET', '/restaurant-withdrawal-setting')).body.data.setting.minimumAmount, 500);
            assert.equal((await call('PUT', '/referral-settings', { referrerReward: 'lots' })).status, 400);
            assert.equal((await call('PUT', '/referral-settings', { isEnabled: true, referrerReward: 50 })).status, 200);
            // The panel's own fields are what is stored and read back (they used to be dropped silently).
            assert.equal((await call('PUT', '/referral-settings', { referralRewardUser: 40, referralLimitUser: 3, referralRewardDelivery: 100, referralLimitDelivery: 2 })).status, 200);
            assert.deepEqual((await call('GET', '/referral-settings')).body.data.referralSettings, { referralRewardUser: 40, referralRewardDelivery: 100, referralLimitUser: 3, referralLimitDelivery: 2, referralRewardRestaurant: 0, referralLimitRestaurant: 0 });
            assert.equal((await call('PUT', '/referral-settings', { referralLimitUser: -1 })).status, 400);
            assert.equal((await call('PUT', '/referral-settings', {})).status, 400);
            assert.equal((await call('PUT', '/delivery-emergency-help', { medicalEmergency: '108' })).status, 200);
            assert.equal((await call('GET', '/delivery-emergency-help')).body.data.emergencyHelp.medicalEmergency, '108');
        });
    });
});
