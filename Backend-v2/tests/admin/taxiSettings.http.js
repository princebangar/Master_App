import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { AuditLog } from '../../src/core/audit/audit.js';
import { PlatformProfile } from '../../src/core/settings/platformProfile.model.js';
import { ThirdPartySetting } from '../../src/core/settings/thirdParty.model.js';
import { BusinessSetting, AppSetting, Country, AppLanguage, OnboardingScreen, UserPreference, LandingPageSetting } from '../../src/verticals/taxi/domains/settings/settings.models.js';
import { createSettingsService } from '../../src/verticals/taxi/domains/settings/settings.service.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG.split(',')[1], 'base64');
const SERVICE_ACCOUNT = { type: 'service_account', project_id: 'taxi-demo-1', private_key_id: 'abc', private_key: '-----BEGIN PRIVATE KEY-----\nMIIBVAIBADANBgkqhkiG9w0BAQEFAASCAT4wggE6\n-----END PRIVATE KEY-----\n', client_email: 'push@taxi-demo-1.iam.gserviceaccount.com', client_id: '1' };

const multipart = (fields, file) => {
    const boundary = '----taxiTest7d9';
    const parts = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    if (file) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.bytes, Buffer.from('\r\n'));
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return { raw: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
};

describe('taxi settings (real app, real replica set)', () => {
    let app; let owner; let sub;
    const T = (method, path, token, body, extra = {}) => app.call(method, `/taxi${path}`, { token, body, ...extra });
    const patchCat = (cat, settings, token = owner.token) => T('PATCH', `/admin/general-settings/${cat}`, token, { settings });
    const getCat = (cat, token = owner.token) => T('GET', `/admin/general-settings/${cat}`, token);
    const audits = (action) => AuditLog.countDocuments({ action });

    before(async () => { app = await startAdminApp(); }, { timeout: 180000 });
    after(async () => { await app?.stop(); });
    beforeEach(async () => {
        await app.db.clear();
        owner = await app.makeAdmin({ adminLevel: 'taxi_superadmin', role: 'Taxi Superadmin' });
    });

    // -------------------------------------------------------------------------------------------------- permissions
    describe('who may do what', () => {
        test('no token is 401; a food super admin is 403; a platform admin and a taxi super admin pass', async () => {
            assert.equal((await T('GET', '/admin/general-settings/general')).status, 401);
            assert.equal((await T('PATCH', '/admin/general-settings/general', undefined, { settings: { app_name: 'x' } })).status, 401);
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            assert.equal((await getCat('general', food.token)).status, 403);
            assert.equal((await patchCat('general', { app_name: 'x' }, food.token)).status, 403);
            const platform = await app.superAdmin();
            assert.equal((await getCat('general', platform.token)).status, 200);
            assert.equal((await getCat('general')).status, 200);
        });

        test('a customer or driver token never reaches the admin settings', async () => {
            const { signAccessToken } = await import('../../src/core/auth/token.js');
            for (const role of ['USER', 'DRIVER', 'DELIVERY_PARTNER']) {
                const token = signAccessToken({ userId: '665f1f77bcf86cd799439011', role });
                const r = await getCat('general', token);
                assert.ok([401, 403].includes(r.status), `${role} got ${r.status}`);
            }
        });

        test('a read-only sub-admin can read but not save; wallet and tip need taxi_finance, languages need taxi_cms', async () => {
            sub = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.read'] });
            assert.equal((await getCat('transport-ride', sub.token)).status, 200);
            assert.equal((await patchCat('transport-ride', { driver_search_radius: 9 }, sub.token)).status, 403);
            assert.equal((await getCat('wallet', sub.token)).status, 403, 'wallet is taxi_finance');
            assert.equal((await T('GET', '/admin/languages', sub.token)).status, 403, 'languages are taxi_cms');

            const writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.write'] });
            assert.equal((await patchCat('transport-ride', { driver_search_radius: 9 }, writer.token)).status, 200);
            assert.equal((await patchCat('tip', { enable_tips: '0' }, writer.token)).status, 403);

            const finance = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_finance.write'] });
            assert.equal((await patchCat('tip', { enable_tips: '0' }, finance.token)).status, 200);
            assert.equal((await patchCat('wallet', { minimum_amount_added_to_wallet: 200 }, finance.token)).status, 200);
            assert.equal((await patchCat('general', { app_name: 'Nope' }, finance.token)).status, 403);

            const cms = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_cms.write'] });
            assert.equal((await T('GET', '/admin/languages', cms.token)).status, 200);
            assert.equal((await T('PATCH', '/admin/landing-page/settings', cms.token, { hero_title: 'Hi' })).status, 200);
        });

        test('a food-only sub-admin (no taxi permission) is refused everywhere', async () => {
            const foodSub = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['orders.write', 'settings.write'] });
            for (const [m, p] of [['GET', '/admin/general-settings/general'], ['GET', '/admin/languages'], ['GET', '/admin/countries'], ['GET', '/admin/landing-page/settings'], ['GET', '/admin/integration-settings/map']]) {
                assert.equal((await T(m, p, foodSub.token)).status, 403, `${m} ${p}`);
            }
        });
    });

    // -------------------------------------------------------------------------------------------------- general-settings
    describe('general-settings categories', () => {
        test('a fresh install answers the defaults (5 km radius, smart batch dispatch of 3, cross-zone on)', async () => {
            const r = await getCat('transport-ride');
            assert.equal(r.status, 200);
            assert.equal(r.body.data.settings.driver_search_radius, '5');
            assert.equal(r.body.data.settings.driver_search_max_radius, '15');
            assert.equal(r.body.data.settings.driver_search_expand_seconds, '45');
            assert.equal(r.body.data.settings.driver_max_gps_accuracy, '100');
            assert.equal(r.body.data.settings.dispatch_eta_sort, '1');
            assert.equal(r.body.data.settings.dispatch_suggest_alternative, '1');
            assert.equal(r.body.data.settings.dispatch_alternative_after_seconds, '20');
            assert.equal(r.body.data.settings.dispatch_eta_candidates, '6');
            assert.equal(r.body.data.settings.trip_dispatch_type, '3');
            assert.equal(r.body.data.settings.dispatch_batch_size, '3');
            assert.equal(r.body.data.settings.dispatch_cross_zone, '1');
            assert.equal(r.body.data.settings.trip_accept_reject_duration_for_driver, '30');
            assert.equal((await getCat('bid-ride')).body.data.settings.bidding_low_percentage, '10');
            assert.equal((await getCat('wallet')).body.data.settings.minimum_amount_added_to_wallet, '500');
            assert.equal((await getCat('tip')).body.data.settings.min_tip_amount, '10');
        });

        test('every category saves and reads back, normalised to the strings the apps compare', async () => {
            const g = await patchCat('general', { app_name: 'Ride Co', contact_phone_1: '+91 98765 43210', footer_1: '© Ride Co', default_lat: 22.72, default_lng: '75.86' });
            assert.equal(g.status, 200, g.text);
            assert.deepEqual([g.body.data.settings.app_name, g.body.data.settings.default_lat, g.body.data.settings.default_lng], ['Ride Co', '22.72', '75.86']);

            const c = await patchCat('customize', { admin_theme_color: '#ABCDEF', show_ride_otp: false, enable_fixed_fare: 'true', theme_mode: 'dark', default_currency_code_for_mobile_app: 'usd', user_mobile_otp: 0 });
            assert.equal(c.status, 200, c.text);
            const cs = c.body.data.settings;
            assert.deepEqual([cs.admin_theme_color, cs.show_ride_otp, cs.enable_fixed_fare, cs.theme_mode, cs.default_currency_code_for_mobile_app, cs.user_mobile_otp], ['#abcdef', '0', '1', 'dark', 'USD', '0']);
            assert.equal(cs.enable_waze_navigation, '1', 'untouched keys keep their default');

            const t = await patchCat('transport-ride', { trip_dispatch_type: 2, driver_search_radius: 7.5, trip_accept_reject_duration_for_driver: '20', can_round_the_bill_values: false });
            assert.equal(t.status, 200, t.text);
            assert.deepEqual([t.body.data.settings.trip_dispatch_type, t.body.data.settings.driver_search_radius, t.body.data.settings.trip_accept_reject_duration_for_driver, t.body.data.settings.can_round_the_bill_values], ['2', '7.5', '20', '0']);

            const b = await patchCat('bid-ride', { bidding_high_percentage: 35, user_fare_increase_wait_minutes: 4 });
            assert.deepEqual([b.body.data.settings.bidding_high_percentage, b.body.data.settings.user_fare_increase_wait_minutes], ['35', '4']);

            const w = await patchCat('wallet', { minimum_amount_added_to_wallet: 250, enable_joining_bonus: '0', joining_bonus_for_user: 75 });
            assert.deepEqual([w.body.data.settings.minimum_amount_added_to_wallet, w.body.data.settings.enable_joining_bonus, w.body.data.settings.joining_bonus_for_user], ['250', '0', '75']);

            const tip = await patchCat('tip', { enable_tips: '1', min_tip_amount: 15 });
            assert.deepEqual([tip.body.data.settings.enable_tips, tip.body.data.settings.min_tip_amount], ['1', '15']);

            // A second read (a different request) sees the same, and saving one page does not disturb another.
            assert.equal((await getCat('transport-ride')).body.data.settings.driver_search_radius, '7.5');
            assert.equal((await getCat('general')).body.data.settings.app_name, 'Ride Co');
        });

        test('a bare body (no { settings } wrapper) is accepted like the old API; the old category name "customization" works', async () => {
            const r = await T('PATCH', '/admin/general-settings/tip', owner.token, { min_tip_amount: 30 });
            assert.equal(r.status, 200);
            assert.equal(r.body.data.settings.min_tip_amount, '30');
            assert.equal((await getCat('customization')).status, 200);
        });

        test('two saves of different keys do not overwrite each other', async () => {
            await Promise.all([patchCat('transport-ride', { driver_search_radius: 11 }), patchCat('transport-ride', { trip_accept_reject_duration_for_driver: 25 })]);
            const s = (await getCat('transport-ride')).body.data.settings;
            assert.deepEqual([s.driver_search_radius, s.trip_accept_reject_duration_for_driver], ['11', '25']);
        });

        test('bad values are a 400 naming the field, and nothing is saved', async () => {
            const bad = [
                ['transport-ride', { driver_search_radius: 0 }], ['transport-ride', { driver_search_radius: 'far' }], ['transport-ride', { driver_search_radius: 9999 }],
                ['transport-ride', { trip_dispatch_type: '4' }], ['transport-ride', { dispatch_alternative_after_seconds: 4 }], ['transport-ride', { dispatch_alternative_after_seconds: 301 }], ['transport-ride', { dispatch_suggest_alternative: 'maybe' }], ['transport-ride', { dispatch_eta_candidates: 0 }], ['transport-ride', { dispatch_eta_candidates: 11 }], ['transport-ride', { dispatch_eta_sort: 'maybe' }], ['transport-ride', { driver_max_gps_accuracy: -1 }], ['transport-ride', { driver_max_gps_accuracy: 5001 }], ['transport-ride', { driver_search_max_radius: 0 }], ['transport-ride', { driver_search_expand_seconds: -1 }], ['transport-ride', { driver_search_expand_seconds: 2.5 }], ['transport-ride', { dispatch_batch_size: 0 }], ['transport-ride', { dispatch_batch_size: 11 }], ['transport-ride', { dispatch_cross_zone: 'maybe' }], ['transport-ride', { trip_accept_reject_duration_for_driver: 2.5 }], ['transport-ride', { can_round_the_bill_values: 'maybe' }],
                ['customize', { admin_theme_color: 'red' }], ['customize', { theme_mode: 'neon' }], ['customize', { default_currency_code_for_mobile_app: 'RUPEES' }],
                ['general', { default_lat: 100 }], ['general', { app_name: '' }], ['general', { contact_phone_1: 'call me' }],
                ['bid-ride', { bidding_low_percentage: -1 }], ['wallet', { joining_bonus_for_user: -5 }], ['tip', { min_tip_amount: '' }], ['tip', { enable_tips: { $gt: '' } }],
            ];
            for (const [cat, body] of bad) {
                const r = await patchCat(cat, body);
                assert.equal(r.status, 400, `${cat} ${JSON.stringify(body)} -> ${r.status} ${r.text}`);
            }
            assert.equal((await getCat('transport-ride')).body.data.settings.driver_search_radius, '5');
            assert.equal((await patchCat('tip', 'not an object')).status, 400);
            assert.equal((await T('PATCH', '/admin/general-settings/tip', owner.token, { settings: ['a'] })).status, 400);
        });

        test('an unknown category is a 404 (read and write); unknown keys are dropped and reported, never stored', async () => {
            assert.equal((await getCat('hacked')).status, 404);
            assert.equal((await patchCat('hacked', { a: 1 })).status, 404);
            assert.equal((await getCat('__proto__')).status, 404);
            const r = await patchCat('tip', { min_tip_amount: 20, evil_key: 'x', 'a.b': 1, $set: { x: 1 } });
            assert.equal(r.status, 200, r.text);
            assert.ok(r.body.data.ignoredKeys.includes('evil_key'));
            assert.equal(r.body.data.settings.evil_key, undefined);
            const doc = await AppSetting.findOne({ scope: 'default' }).lean();
            assert.deepEqual(Object.keys(doc.tip_setting).sort(), ['min_tip_amount']);
        });

        test('Master (Platform settings) brand wins over the Taxi copy on read', async () => {
            await patchCat('general', { app_name: 'Taxi Name' });
            await PlatformProfile.create({ _id: 'platform', brand: { name: 'Master Name', logoUrl: 'https://cdn.example/logo.png' }, business: { currencySymbol: '$', currencyCode: 'USD' } });
            const g = (await getCat('general')).body.data.settings;
            assert.equal(g.app_name, 'Master Name');
            assert.equal(g.logo, 'https://cdn.example/logo.png');
            assert.equal((await getCat('customize')).body.data.settings.currency_symbol, '$');
        });

        test('an inline logo is stored as a file and the setting holds its URL; bad images are refused', async () => {
            const r = await patchCat('customize', { logos: { landing: PNG, taxi: 'https://cdn.example/t.png' }, favicons: { admin: '/favicon.ico' } });
            assert.equal(r.status, 200, r.text);
            const logos = r.body.data.settings.logos;
            assert.match(logos.landing, /\/api\/v1\/files\/public\/taxi-brand\/[a-f0-9]{32}\.webp$/);
            assert.equal(logos.taxi, 'https://cdn.example/t.png');
            const file = await fetch(logos.landing.startsWith('/') ? `${app.origin}${logos.landing}` : logos.landing);
            assert.equal(file.status, 200);
            const stored = Buffer.from(await file.arrayBuffer());
            assert.equal(stored.slice(0, 4).toString('latin1'), 'RIFF', 'stored as WebP, not the uploaded PNG bytes');
            assert.equal(stored.slice(8, 12).toString('latin1'), 'WEBP');

            const g = await patchCat('general', { logo: PNG });
            assert.equal(g.status, 200, g.text);
            assert.match(g.body.data.settings.logo, /taxi-brand/);

            assert.equal((await patchCat('general', { logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).status, 400);
            assert.equal((await patchCat('general', { logo: 'javascript:alert(1)' })).status, 400);
            const fakePng = `data:image/png;base64,${Buffer.from('this is not an image at all, just text').toString('base64')}`;
            assert.equal((await patchCat('general', { logo: fakePng })).status, 400, 'content is checked, not the label');
            assert.equal((await patchCat('customize', { logos: { 'bad key!': 'https://x.y/a.png' } })).status, 400);
        });

        test('every save writes an audit row naming what changed', async () => {
            await patchCat('transport-ride', { driver_search_radius: 12 });
            await patchCat('wallet', { minimum_amount_added_to_wallet: 300 });
            assert.equal(await audits('taxi.settings.transport-ride_update'), 1);
            assert.equal(await audits('taxi.settings.wallet_update'), 1);
            const row = await AuditLog.findOne({ action: 'taxi.settings.transport-ride_update' }).lean();
            assert.deepEqual(row.meta.fields, ['driver_search_radius']);
            assert.equal(row.before.driver_search_radius, '5');
            assert.equal(row.after.driver_search_radius, '12');
            assert.equal(String(row.actorId), String(owner.admin._id));
        });
    });

    // -------------------------------------------------------------------------------------------------- typed readers
    describe('the values the rest of the backend reads', () => {
        test('typed readers return numbers, the saved values, and safe fallbacks for missing or damaged ones', async () => {
            const svc = createSettingsService();
            const d = await svc.transportRide();
            assert.equal(d.searchRadiusKm, 5);
            assert.equal(d.dispatchMode, 'batch');
            assert.equal(d.batchSize, 3);
            assert.equal(d.crossZone, true);
            assert.equal(d.maxRadiusKm, 15);
            assert.equal(d.expandSeconds, 45);
            assert.equal(d.maxGpsAccuracyM, 100);
            assert.equal(d.etaSort, true);
            assert.equal(d.suggestAlternative, true);
            assert.equal(d.alternativeAfterSeconds, 20);
            assert.equal(d.etaCandidates, 6);
            assert.equal(d.driverAcceptSeconds, 30); // default raised from 12 to 30 s on 26 Nov (settings.defaults.js)
            assert.equal(d.roundBill, true);

            await patchCat('transport-ride', { trip_dispatch_type: '2', driver_search_radius: 7.5, trip_accept_reject_duration_for_driver: 30 });
            const fresh = createSettingsService();
            const t = await fresh.transportRide();
            assert.deepEqual([t.dispatchMode, t.searchRadiusKm, t.driverAcceptSeconds], ['broadcast', 7.5, 30]);

            // A damaged document (set by hand, bypassing the panel) never becomes 0 km or "unlimited".
            await BusinessSetting.updateOne({ scope: 'default' }, { $set: { 'transport_ride.driver_search_radius': 'abc', 'transport_ride.trip_accept_reject_duration_for_driver': '-4' } });
            const broken = await createSettingsService().transportRide();
            assert.equal(broken.searchRadiusKm, 5);
            assert.equal(broken.driverAcceptSeconds, 5, 'clamped to the minimum, not negative');

            await patchCat('tip', { enable_tips: '0', min_tip_amount: 12 });
            assert.deepEqual({ ...(await createSettingsService().tip()) }, { enabled: false, minAmount: 12 });
            assert.equal((await createSettingsService().bidRide()).driverHighPercent, 20);
            assert.equal((await createSettingsService().wallet()).minTopup, 500);
        });

        test('the cache is dropped when this process saves', async () => {
            const svc = createSettingsService();
            assert.equal((await svc.transportRide()).searchRadiusKm, 5);
            await svc.writeCategory('transport-ride', { driver_search_radius: 8 });
            assert.equal((await svc.transportRide()).searchRadiusKm, 8);
        });
    });

    // -------------------------------------------------------------------------------------------------- credentials
    describe('credentials are write-only', () => {
        test('Firebase: the service account is stored, never sent back whole, and a redacted echo does not overwrite it', async () => {
            const save = await T('PATCH', '/admin/integration-settings/firebase', owner.token, { firebase_project_id: 'taxi-demo-1', firebase_api_key: 'AIzaWebKey', firebase_service_account: JSON.stringify(SERVICE_ACCOUNT), firebase_json_name: 'key.json' });
            assert.equal(save.status, 200, save.text);
            assert.ok(!save.text.includes('BEGIN PRIVATE KEY'), 'the private key must not be echoed');
            assert.equal(save.body.data.settings.hasServiceAccount, true);
            assert.deepEqual(JSON.parse(save.body.data.settings.firebase_service_account), { type: 'service_account', project_id: 'taxi-demo-1', client_email: SERVICE_ACCOUNT.client_email });

            const read = await T('GET', '/admin/integration-settings/firebase', owner.token);
            assert.ok(!read.text.includes('PRIVATE KEY') && !read.text.includes('MIIBVAIB'));
            // The account lives in the platform profile (the push transport reads it there), not in this panel's own collection.
            const storedKey = async () => JSON.parse((await PlatformProfile.findById('platform').select('+integrations.firebase.serviceAccount').lean()).integrations.firebase.serviceAccount).private_key;
            assert.ok((await storedKey()).includes('BEGIN PRIVATE KEY'));
            assert.equal((await ThirdPartySetting.findOne({ scope: 'default' }).lean()).firebase.firebase_service_account, undefined);

            // The panel re-saves what it was shown (the redacted copy): the real key must survive.
            const resave = await T('PATCH', '/admin/integration-settings/firebase', owner.token, { ...read.body.data.settings, firebase_project_id: 'taxi-demo-2' });
            assert.equal(resave.status, 200, resave.text);
            const after = await ThirdPartySetting.findOne({ scope: 'default' }).lean();
            assert.ok((await storedKey()).includes('BEGIN PRIVATE KEY'));
            assert.equal(after.firebase.firebase_project_id, 'taxi-demo-2');

            const gone = await T('PATCH', '/admin/integration-settings/firebase', owner.token, { remove_service_account: true });
            assert.equal(gone.body.data.settings.hasServiceAccount, false);
            assert.equal((await ThirdPartySetting.findOne({ scope: 'default' }).lean()).firebase.firebase_service_account, undefined);
            assert.equal((await PlatformProfile.findById('platform').select('+integrations.firebase.serviceAccount').lean()).integrations.firebase.serviceAccount, undefined);
        });

        test('Firebase: junk service accounts, bad links and non-owners are refused; the audit row holds field names only', async () => {
            const f = (body, token = owner.token) => T('PATCH', '/admin/integration-settings/firebase', token, body);
            assert.equal((await f({ firebase_service_account: 'not json' })).status, 400);
            assert.equal((await f({ firebase_service_account: JSON.stringify({ type: 'authorized_user', private_key: 'x' }) })).status, 400);
            assert.equal((await f({ firebase_database_url: 'javascript:alert(1)' })).status, 400);
            assert.equal((await f({})).status, 400);
            const writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.write'] });
            assert.equal((await f({ firebase_project_id: 'x' }, writer.token)).status, 403, 'credentials need a super admin');
            assert.equal((await T('GET', '/admin/integration-settings/firebase', writer.token)).status, 200);

            await f({ firebase_service_account: JSON.stringify(SERVICE_ACCOUNT) });
            const row = await AuditLog.findOne({ action: 'taxi.settings.firebase_update' }).lean();
            assert.ok(row.meta.fields.includes('firebase_service_account'));
            assert.ok(!JSON.stringify(row).includes('PRIVATE KEY'));
        });

        test('Maps: the server key is masked on read, a masked echo does not overwrite it, only owners can change it', async () => {
            const KEY = 'AIzaSyServerKey1234567890abcdef';
            const save = await T('PATCH', '/admin/integration-settings/map', owner.token, { google_map_key_for_web_apps: 'AIzaSyWebKey123', google_map_key_for_distance_matrix: KEY, map_type: 'roadmap' });
            assert.equal(save.status, 200, save.text);
            assert.ok(!save.text.includes(KEY), 'the server key must not be echoed');
            assert.equal(save.body.data.settings.hasServerKey, true);
            assert.equal(save.body.data.settings.google_map_key_for_web_apps, 'AIzaSyWebKey123');

            const read = await T('GET', '/admin/integration-settings/map', owner.token);
            assert.ok(!read.text.includes(KEY));
            assert.ok(read.body.data.settings.google_map_key_for_distance_matrix.includes('•'));
            await T('PATCH', '/admin/integration-settings/map', owner.token, read.body.data.settings); // the form re-saved as shown
            assert.equal((await ThirdPartySetting.findOne({ scope: 'default' }).lean()).map_apis.google_map_key_for_distance_matrix, KEY);

            const writer = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_settings.write'] });
            assert.equal((await T('PATCH', '/admin/integration-settings/map', writer.token, { map_type: 'satellite' })).status, 403);
            assert.equal((await T('PATCH', '/admin/integration-settings/map', owner.token, { map_type: '<script>' })).status, 400);
            const row = await AuditLog.findOne({ action: 'taxi.settings.map_update' }).lean();
            assert.ok(!JSON.stringify(row).includes(KEY));
        });
    });

    // -------------------------------------------------------------------------------------------------- public reads
    describe('public reads', () => {
        test('GET /common/settings needs no sign-in, serves defaults, follows saves, and publishes nothing else', async () => {
            const r = await T('GET', '/common/settings');
            assert.equal(r.status, 200);
            const d = r.body.data;
            assert.equal(d.transportRide.driver_search_radius, '5');
            assert.equal(d.tip.min_tip_amount, '10');
            assert.equal(d.wallet.minimum_amount_added_to_wallet, '500');
            assert.equal(d.bidRide.bidding_low_percentage, '10');
            assert.equal(d.customization.admin_theme_color, '#405189');
            assert.equal(d.paymentGateway, null);

            await patchCat('tip', { min_tip_amount: 99 });
            await patchCat('transport-ride', { driver_search_radius: 6 });
            // A stray or secret-looking value in an old document must not be published.
            await BusinessSetting.updateOne({ scope: 'default' }, { $set: { 'transport_ride.internal_note': 'secret', 'general.api_secret': 'shh' } });
            await ThirdPartySetting.create({ scope: 'default', firebase: { firebase_service_account: JSON.stringify(SERVICE_ACCOUNT) }, map_apis: { google_map_key_for_distance_matrix: 'SERVERKEY' } });
            const after = await T('GET', '/common/settings');
            assert.equal(after.body.data.tip.min_tip_amount, '99');
            assert.equal(after.body.data.transportRide.driver_search_radius, '6');
            assert.ok(!after.text.includes('secret') && !after.text.includes('shh') && !after.text.includes('PRIVATE KEY') && !after.text.includes('SERVERKEY'));
            assert.equal(after.body.data.transportRide.internal_note, undefined);
            assert.deepEqual(Object.keys(after.body.data).sort(), ['bidRide', 'country', 'customization', 'general', 'paymentGateway', 'tip', 'transportRide', 'wallet']);
        });
    });

    // -------------------------------------------------------------------------------------------------- onboarding
    describe('onboarding screens', () => {
        test('create, list (public sees active only, admin sees all), change, delete', async () => {
            const mk = (b, token = owner.token) => T('POST', '/on-boarding', token, b);
            const a = await mk({ audience: 'user', order: 2, title: 'Book fast', description: 'Pick a ride' });
            const b = await mk({ audience: 'user', order: 1, title: 'Pay easy', active: false });
            const c = await mk({ audience: 'driver', order: 1, title: 'Earn more' });
            assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.audience, 'user');
            assert.ok(c.body.data.id);

            const pub = await T('GET', '/on-boarding');
            assert.deepEqual(pub.body.data.results.map((s) => s.title), ['Book fast'], 'inactive hidden, driver slides not in the user list');
            assert.deepEqual(pub.body.results.map((s) => s.title), ['Book fast'], 'old top-level results kept');
            const adm = await T('GET', '/on-boarding', owner.token);
            assert.deepEqual(adm.body.data.results.map((s) => s.title), ['Pay easy', 'Book fast'], 'sorted by order, inactive included');
            assert.deepEqual((await T('GET', '/on-boarding-driver')).body.data.results.map((s) => s.title), ['Earn more']);
            assert.deepEqual((await T('GET', '/on-boarding-owner')).body.data.results, []);
            // A bad token on the public path is just the public view.
            assert.deepEqual((await T('GET', '/on-boarding', 'garbage')).body.data.results.map((s) => s.title), ['Book fast']);

            const up = await T('PATCH', `/on-boarding/${b.body.data.id}`, owner.token, { active: true, title: 'Pay easier' });
            assert.equal(up.status, 200, up.text);
            assert.equal((await T('GET', '/on-boarding')).body.data.results.length, 2);
            assert.equal((await T('DELETE', `/on-boarding/${a.body.data.id}`, owner.token)).status, 200);
            assert.equal(await OnboardingScreen.countDocuments({ audience: 'user' }), 1);
            assert.equal((await T('DELETE', `/on-boarding/${a.body.data.id}`, owner.token)).status, 404);
            assert.equal(await audits('taxi.onboarding.create'), 3);
            assert.equal(await audits('taxi.onboarding.delete'), 1);
        });

        test('validation, ids and permissions', async () => {
            const mk = (b, token = owner.token) => T('POST', '/on-boarding', token, b);
            assert.equal((await mk({ audience: 'user', title: '' })).status, 400);
            assert.equal((await mk({ audience: 'alien', title: 'x' })).status, 400);
            assert.equal((await mk({ audience: 'user', title: 'x', order: -1 })).status, 400);
            assert.equal((await mk({ audience: 'user', title: 'x'.repeat(200) })).status, 400);
            assert.equal((await mk({ audience: 'user', title: 'x' })).status, 201);
            assert.equal((await T('PATCH', '/on-boarding/not-an-id', owner.token, { title: 'x' })).status, 400);
            assert.equal((await T('PATCH', '/on-boarding/665f1f77bcf86cd799439011', owner.token, { title: 'x' })).status, 404);
            assert.equal((await T('PATCH', '/on-boarding/665f1f77bcf86cd799439011', owner.token, {})).status, 400);
            assert.equal((await mk({ audience: 'user', title: 'x' }, null)).status, 401);
            const ro = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_cms.read'] });
            assert.equal((await mk({ audience: 'user', title: 'y' }, ro.token)).status, 403);
            const food = await app.makeAdmin({ adminLevel: 'food_superadmin' });
            assert.equal((await mk({ audience: 'user', title: 'y' }, food.token)).status, 403);
        });
    });

    // -------------------------------------------------------------------------------------------------- masters
    describe('countries, languages, preferences', () => {
        test('countries: seeded, searchable, paged, filterable by active, switchable; the public list shows active ones only', async () => {
            const all = await T('GET', '/admin/countries?page=1&limit=2', owner.token);
            assert.equal(all.status, 200, all.text);
            assert.equal(all.body.data.results.length, 2);
            assert.equal(all.body.data.paginator.total, 4);
            assert.equal(all.body.data.paginator.last_page, 2);
            assert.equal(all.body.results.length, 2);

            const found = await T('GET', '/admin/countries?search=ind', owner.token);
            assert.deepEqual(found.body.data.results.map((c) => c.code), ['IN']);
            assert.equal((await T('GET', '/admin/countries?search[$ne]=x', owner.token)).status, 200, 'an object in a query value is not used as a filter');

            const india = await Country.findOne({ code: 'IN' });
            const off = await T('PATCH', `/admin/countries/${india._id}`, owner.token, { active: false });
            assert.equal(off.status, 200, off.text);
            assert.equal(off.body.data.active, false);
            assert.equal((await T('GET', '/admin/countries?active=1', owner.token)).body.data.results.length, 3);
            assert.equal((await T('GET', '/admin/countries', owner.token)).body.data.paginator.total, 4, 'the management list keeps inactive ones');
            const pub = await T('GET', '/countries');
            assert.equal(pub.status, 200);
            assert.ok(!pub.body.data.results.some((c) => c.code === 'IN'));
            assert.equal((await T('PATCH', `/admin/countries/${india._id}`, owner.token, { active: 'yes' })).status, 400);
            assert.equal((await T('PATCH', '/admin/countries/665f1f77bcf86cd799439011', owner.token, { active: true })).status, 404);
            assert.equal(await audits('taxi.country.status'), 1);
        });

        test('languages: seeded, create/duplicate, status, one default, the default cannot be switched off or deleted', async () => {
            const list = await T('GET', '/admin/languages', owner.token);
            assert.equal(list.status, 200);
            assert.deepEqual(list.body.data.results.map((l) => l.code), ['ar', 'en', 'hi']);
            assert.equal(list.body.paginator.data.length, 3, 'the page reads paginator.data');
            assert.equal(list.body.results.length, 3, 'or top-level results');

            const mk = (b) => T('POST', '/admin/languages', owner.token, b);
            const fr = await mk({ name: 'French', code: 'FR' });
            assert.equal(fr.status, 201, fr.text);
            assert.equal(fr.body.data.code, 'fr');
            assert.equal((await mk({ name: 'Francais', code: 'fr' })).status, 409);
            assert.equal((await mk({ name: 'Bad', code: 'x1!' })).status, 400);
            assert.equal((await mk({ name: '', code: 'de' })).status, 400);

            const en = await AppLanguage.findOne({ code: 'en' });
            const hi = await AppLanguage.findOne({ code: 'hi' });
            assert.equal((await T('PATCH', `/admin/languages/${en._id}/status`, owner.token, { active: 0 })).status, 409, 'default cannot be switched off');
            assert.equal((await T('DELETE', `/admin/languages/${en._id}`, owner.token)).status, 409);
            assert.equal((await T('PATCH', `/admin/languages/${hi._id}/status`, owner.token, { active: 0 })).status, 200);
            assert.equal((await T('PATCH', `/admin/languages/${hi._id}`, owner.token, { default_status: 1 })).status, 409, 'an inactive language cannot be the default');
            assert.equal((await T('PATCH', `/admin/languages/${hi._id}/status`, owner.token, { active: 1 })).status, 200);
            const makeDef = await T('PATCH', `/admin/languages/${hi._id}`, owner.token, { default_status: 1 });
            assert.equal(makeDef.status, 200, makeDef.text);
            assert.equal(await AppLanguage.countDocuments({ default_status: 1 }), 1);
            assert.equal((await AppLanguage.findOne({ code: 'hi' })).default_status, 1);
            assert.equal((await T('DELETE', `/admin/languages/${en._id}`, owner.token)).status, 200, 'no longer the default');
            assert.equal((await T('GET', `/admin/languages/${hi._id}`, owner.token)).body.data.code, 'hi');
            assert.equal((await T('GET', '/admin/languages/665f1f77bcf86cd799439011', owner.token)).status, 404);
            assert.equal((await T('PATCH', `/admin/languages/${hi._id}/status`, owner.token, { active: 'maybe' })).status, 400);
        });

        test('preferences: JSON and multipart create, duplicate name, status, rename, icon upload, delete', async () => {
            const mk = (b) => T('POST', '/admin/preferences', owner.token, b);
            const a = await mk({ name: 'Pet friendly' });
            assert.equal(a.status, 201, a.text);
            assert.equal(a.body.data.active, 1);
            assert.equal((await mk({ name: 'pet FRIENDLY' })).status, 409);
            assert.equal((await mk({ name: '' })).status, 400);
            assert.equal((await mk({ name: 'Bad icon', icon: 'javascript:1' })).status, 400);

            const form = multipart({ name: 'Child seat' }, { field: 'icon', name: 'i.png', type: 'image/png', bytes: PNG_BYTES });
            const b = await T('POST', '/admin/preferences', owner.token, undefined, form);
            assert.equal(b.status, 201, b.text);
            assert.match(b.body.data.icon, /\/files\/public\/taxi-preferences\/[a-f0-9]{32}\.webp$/);
            const notImage = multipart({ name: 'Fake' }, { field: 'icon', name: 'i.png', type: 'image/png', bytes: Buffer.from('definitely not a picture, only words') });
            assert.equal((await T('POST', '/admin/preferences', owner.token, undefined, notImage)).status, 400);

            const inline = await mk({ name: 'Wheelchair', icon: PNG });
            assert.match(inline.body.data.icon, /taxi-preferences/);

            assert.equal((await T('PATCH', `/admin/preferences/${a.body.data.id}/status`, owner.token, { active: 0 })).body.data.active, 0);
            assert.equal((await T('PATCH', `/admin/preferences/${a.body.data.id}`, owner.token, { name: 'Pets welcome' })).body.data.name, 'Pets welcome');
            assert.equal((await T('PATCH', `/admin/preferences/${a.body.data.id}`, owner.token, {})).status, 400);
            const list = await T('GET', '/admin/preferences', owner.token);
            assert.equal(list.body.data.results.length, 3);
            assert.equal(list.body.paginator.data.length, 3);
            assert.equal((await T('DELETE', `/admin/preferences/${a.body.data.id}`, owner.token)).status, 200);
            assert.equal((await T('DELETE', `/admin/preferences/${a.body.data.id}`, owner.token)).status, 404);
            assert.equal(await UserPreference.countDocuments(), 2);
            assert.equal(await audits('taxi.preference.create'), 3);
        });
    });

    // -------------------------------------------------------------------------------------------------- landing / CMS
    describe('landing site content', () => {
        test('defaults, save, cleaned HTML, public read, and refusals', async () => {
            const first = await T('GET', '/admin/landing-page/settings', owner.token);
            assert.equal(first.status, 200);
            assert.equal(first.body.data.contact_location.lat, 26.7271);
            assert.deepEqual(first.body.data.faqs, []);

            const save = await T('PATCH', '/admin/landing-page/settings', owner.token, {
                hero_title: 'Ride anywhere', contact_email: 'help@example.com', contact_phone: '+91 98765 43210',
                social_links: { facebook: 'https://facebook.com/ride' }, contact_location: { lat: '22.7', lng: 75.8 },
                faqs: [{ question: 'Q1?', answer: 'A1' }, { question: 'Q2?', answer: 'A2' }],
                pages: { about_us: '<h1>About</h1><p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:alert(2)">bad</a>', terms_conditions: '<p>T &amp; C</p>' },
                logo_url: PNG,
            });
            assert.equal(save.status, 200, save.text);
            const d = save.body.data;
            assert.equal(d.hero_title, 'Ride anywhere');
            assert.equal(d.social_links.facebook, 'https://facebook.com/ride');
            assert.equal(d.social_links.twitter, '');
            assert.deepEqual(d.contact_location, { lat: 22.7, lng: 75.8 });
            assert.deepEqual(d.faqs.map((f) => f.order), [0, 1]);
            assert.ok(d.pages.about_us.includes('<h1>About</h1>'));
            assert.ok(!/script|onclick|javascript:/i.test(d.pages.about_us), d.pages.about_us);
            assert.equal(d.pages.terms_conditions, '<p>T &amp; C</p>', 'ordinary HTML is kept as typed');
            assert.match(d.logo_url, /taxi-landing/);

            const pub = await T('GET', '/common/landing-page/settings');
            assert.equal(pub.status, 200);
            assert.equal(pub.body.data.hero_title, 'Ride anywhere');
            assert.equal(pub.body.data.pages.about_us, d.pages.about_us);

            for (const bad of [{ contact_email: 'nope' }, { contact_phone: 'abc' }, { social_links: { facebook: 'javascript:1' } }, { faqs: [{ question: ' ', answer: 'x' }] }, { contact_location: { lat: 99, lng: 0 } }, { video_url: 'ftp://x' }, {}]) {
                assert.equal((await T('PATCH', '/admin/landing-page/settings', owner.token, bad)).status, 400, JSON.stringify(bad));
            }
            assert.equal((await T('PATCH', '/admin/landing-page/settings', undefined, { hero_title: 'x' })).status, 401);
            assert.equal((await T('GET', '/admin/landing-page/settings', (await app.makeAdmin({ adminLevel: 'food_superadmin' })).token)).status, 403);
            assert.equal(await audits('taxi.landing.update'), 1);
            assert.equal(await LandingPageSetting.countDocuments(), 1);
        });

        test('header and footer colours are saved for real (the page was a mock-up) and reach the public read', async () => {
            const g = await T('GET', '/admin/landing-page/settings/header-footer', owner.token);
            assert.equal(g.status, 200);
            assert.equal(g.body.data.headerBg, '#ffffff');
            const p = await T('PATCH', '/admin/landing-page/settings/header-footer', owner.token, { headerBg: '#112233', footerText: '#FAFAFA' });
            assert.equal(p.status, 200, p.text);
            assert.deepEqual([p.body.data.headerBg, p.body.data.footerText, p.body.data.footerBg], ['#112233', '#fafafa', '#111827']);
            assert.equal((await T('GET', '/admin/landing-page/settings/header-footer', owner.token)).body.data.headerBg, '#112233');
            assert.equal((await T('GET', '/common/landing-page/settings')).body.data.header_footer.headerBg, '#112233');
            assert.equal((await T('PATCH', '/admin/landing-page/settings/header-footer', owner.token, { headerBg: 'blue' })).status, 400);
            assert.equal((await T('PATCH', '/admin/landing-page/settings/header-footer', owner.token, {})).status, 400);
            assert.equal(await audits('taxi.landing.header_footer_update'), 1);
        });
    });

    // -------------------------------------------------------------------------------------------------- upload
    describe('inline image upload', () => {
        test('POST /admin/upload-image stores an image and answers its URL; junk and non-writers are refused', async () => {
            const ok = await T('POST', '/admin/upload-image', owner.token, { image: PNG, folder: 'taxi-misc' });
            assert.equal(ok.status, 201, ok.text);
            assert.match(ok.body.data.url, /\/files\/public\/taxi-misc\/[a-f0-9]{32}\.webp$/);
            assert.equal((await T('POST', '/admin/upload-image', owner.token, { image: 'http://x/y.png' })).status, 400);
            assert.equal((await T('POST', '/admin/upload-image', owner.token, { image: 'data:image/png;base64,AAAA' })).status, 400);
            assert.equal((await T('POST', '/admin/upload-image', undefined, { image: PNG })).status, 401);
            const ro = await app.makeAdmin({ adminLevel: 'subadmin', permissions: ['taxi_cms.read'] });
            assert.equal((await T('POST', '/admin/upload-image', ro.token, { image: PNG })).status, 403);
            const folder = await T('POST', '/admin/upload-image', owner.token, { image: PNG, folder: '../../etc' });
            assert.equal(folder.status, 201);
            assert.match(folder.body.data.url, /\/files\/public\/taxi\//, 'an unsafe folder name falls back to the default');
        });
    });
});
