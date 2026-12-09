import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAdminApp } from '../helpers/qcAdminHarness.js';
import { buildAdminRouter } from '../../src/verticals/quickCommerce/domains/admin/admin.routes.js';
import { RESOURCES } from '../../src/core/identity/permissions.js';

/** Every (method, path) an express router answers, recursing into mounted routers. */
const walk = (stack, prefix = '') => {
    const out = [];
    for (const layer of stack) {
        if (layer.route) {
            for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: prefix + p });
        } else if (layer.name === 'router' && layer.handle?.stack) {
            const src = layer.regexp.source;
            const seg = layer.regexp.fast_slash ? '' : src.replace('^\\/', '/').replace(/\\\/\?\(\?=\\\/\|\$\)$/i, '').replace(/\\\//g, '/');
            out.push(...walk(layer.handle.stack, prefix + (seg === '/' ? '' : seg)));
        }
    }
    return out;
};

// Routes open to any signed-in admin by design: they only return what the admin's own permissions allow, or only touch the admin's own account
// (the push-device routes only ever change the signed-in admin's own list of devices).
const SELF_FILTERED = new Set(['GET /sidebar-badges', 'GET /global-search', 'POST /fcm-tokens/save', 'DELETE /fcm-tokens/remove/:token', 'DELETE /fcm-tokens/remove']);
const FAKE_ID = '665f1f77bcf86cd799439011';
const concrete = (p) => p.replace(/:[A-Za-z]+/g, (m) => (m === ':key' ? 'terms' : m === ':module' ? 'qc' : m === ':kind' ? 'razorpay' : m === ':account' ? 'rider' : FAKE_ID));

describe('every QC admin route is behind admin sign-in and a permission (real app)', () => {
    let app; let routes;
    before(async () => {
        app = await startAdminApp();
        routes = walk(buildAdminRouter({ lifecycle: {} }).stack);
    }, { timeout: 180000 });
    after(async () => { await app?.stop(); });

    test('the route list is not empty and covers the areas', () => {
        assert.ok(routes.length > 100, `only ${routes.length} routes found`);
        for (const area of ['/orders', '/restaurants', '/zones', '/fcm-tokens']) assert.ok(routes.some((r) => r.path.startsWith(area)), `no route under ${area}`);
    });

    test('without a token every route answers 401', async () => {
        const bad = [];
        for (const r of routes) {
            const res = await app.call(r.method, `/qc/admin${concrete(r.path)}`, { body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 401) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('a sub-admin with no permissions gets 403 on every route, except the self-service ones', async () => {
        const { token } = await app.makeAdmin({ permissions: [] });
        const bad = [];
        for (const r of routes) {
            if (SELF_FILTERED.has(`${r.method} ${r.path}`)) continue;
            const res = await app.call(r.method, `/qc/admin${concrete(r.path)}`, { token, body: r.method === 'GET' ? undefined : {} });
            if (res.status !== 403) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('a read-only admin (read on everything) is refused on every state-changing route, except the self-service ones', async () => {
        const { token } = await app.makeAdmin({ permissions: RESOURCES.map((x) => `${x}.read`) });
        const bad = [];
        for (const r of routes.filter((x) => x.method !== 'GET' && !SELF_FILTERED.has(`${x.method} ${x.path}`))) {
            const res = await app.call(r.method, `/qc/admin${concrete(r.path)}`, { token, body: {} });
            if (res.status !== 403) bad.push(`${r.method} ${r.path} -> ${res.status}`);
        }
        assert.deepEqual(bad, []);
    });

    test('any admin can register and remove their own push device', async () => {
        const { token, admin } = await app.makeAdmin({ permissions: [] });
        assert.equal((await app.call('POST', '/qc/admin/fcm-tokens/save', { token, body: { token: 'device-one' } })).status, 200);
        assert.equal((await app.call('DELETE', '/qc/admin/fcm-tokens/remove/device-one', { token })).status, 200);
        assert.equal((await app.call('DELETE', '/qc/admin/fcm-tokens/remove', { token, body: { token: 'device-two' } })).status, 200);
        const { AdminAccount } = await import('../../src/core/identity/admin.model.js');
        assert.deepEqual((await AdminAccount.findById(admin._id).lean()).fcmTokens || [], []);
    });
});
