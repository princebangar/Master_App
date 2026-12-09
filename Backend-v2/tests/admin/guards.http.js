import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/adminHarness.js';
import { buildAdminRouter } from '../../src/verticals/food/domains/admin/admin.routes.js';
import { createPlatformSettingsRouter } from '../../src/verticals/food/domains/admin/settings.admin.routes.js';
import { RESOURCES } from '../../src/core/identity/permissions.js';

/** Every (method, path) an express router answers, recursing into mounted routers. */
const walk = (stack, prefix = '') => {
    const out = [];
    for (const layer of stack) {
        if (layer.route) {
            // A route may answer several paths at once (old and new names): each one is checked on its own.
            for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: prefix + p });
        } else if (layer.name === 'router' && layer.handle?.stack) {
            const src = layer.regexp.source;
            const seg = layer.regexp.fast_slash ? '' : src.replace('^\\/', '/').replace(/\\\/\?\(\?=\\\/\|\$\)$/i, '').replace(/\\\//g, '/');
            out.push(...walk(layer.handle.stack, prefix + (seg === '/' ? '' : seg)));
        }
    }
    return out;
};

// Routes that are open to any signed-in admin by design: they only ever return what the admin's own permissions allow.
// The push-device routes only ever touch the signed-in admin's own list of devices.
const SELF_FILTERED = new Set(['GET /sidebar-badges', 'GET /global-search', 'POST /fcm-tokens/save', 'DELETE /fcm-tokens/remove/:token', 'DELETE /fcm-tokens/remove']);
const FAKE_ID = '665f1f77bcf86cd799439011';
const concrete = (p) => p.replace(/:[A-Za-z]+/g, (m) => (m === ':key' ? 'terms' : m === ':module' ? 'food' : m === ':kind' ? 'razorpay' : m === ':account' ? 'rider' : FAKE_ID));

describe('every admin route is behind admin sign-in and a permission (real app)', () => {
    let app; let routes; let platformRoutes;
    before(async () => {
        app = await startAdminApp();
        routes = walk(buildAdminRouter({ lifecycle: {} }).stack);
        platformRoutes = walk(createPlatformSettingsRouter().stack, '/settings');
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    test('the route list is not empty and covers the areas', () => {
        assert.ok(routes.length > 150, `only ${routes.length} routes found`);
        for (const area of ['/orders', '/restaurants', '/delivery', '/customers', '/zones', '/deals', '/fee-settings', '/pages-social-media', '/notifications/broadcast', '/admin-management']) {
            assert.ok(routes.some((r) => r.path.startsWith(area)), `no route under ${area}`);
        }
    });

    test('without a token every route answers 401', async () => {
        const bad = [];
        for (const r of routes) {
            const res = await app.call(r.method, `/food/admin${concrete(r.path)}`, { body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 401) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        for (const r of platformRoutes) {
            const res = await app.call(r.method, `/platform${concrete(r.path)}`, { body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 401) bad.push(`PLATFORM ${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('a sub-admin with no permissions gets 403 on every route', async () => {
        const { token } = await app.makeAdmin({ permissions: [] });
        const bad = [];
        for (const r of routes) {
            if (SELF_FILTERED.has(`${r.method} ${r.path}`)) continue;
            const res = await app.call(r.method, `/food/admin${concrete(r.path)}`, { token, body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 403) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        for (const r of platformRoutes) {
            const res = await app.call(r.method, `/platform${concrete(r.path)}`, { token, body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 403) bad.push(`PLATFORM ${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('a read-only admin (read on everything) is refused on every state-changing route', async () => {
        const { token } = await app.makeAdmin({ permissions: RESOURCES.map((x) => `${x}.read`) });
        const bad = [];
        for (const r of routes.filter((x) => x.method !== 'GET' && !SELF_FILTERED.has(`${x.method} ${x.path}`))) {
            const res = await app.call(r.method, `/food/admin${concrete(r.path)}`, { token, body: {} });
            if (res.status !== 403) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        for (const r of platformRoutes.filter((x) => x.method !== 'GET')) {
            const res = await app.call(r.method, `/platform${concrete(r.path)}`, { token, body: {} });
            if (res.status !== 403) bad.push(`PLATFORM ${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('a customer token is refused on admin routes', async () => {
        const { signAccessToken } = await import('../../src/core/auth/token.js');
        const { Customer } = await import('../../src/core/customers/customer.model.js');
        const u = await Customer.create({ phone: '9400000777', name: 'Cust' });
        const token = signAccessToken({ userId: String(u._id), role: 'USER' });
        for (const p of ['/food/admin/orders', '/food/admin/customers', '/food/admin/restaurants', '/platform/settings/profile']) {
            assert.equal((await app.call('GET', p, { token })).status, 403, p);
        }
    });
});
