import http from 'node:http';
import { startTestDb } from './testDb.js';
import { createApp } from '../../apps/api/app.js';
import { modules } from '../../src/registry.js';
import { createQuickCommerceModule } from '../../src/verticals/quickCommerce/quickCommerce.module.js';
import { createTaxiModule } from '../../src/verticals/taxi/taxi.module.js';
import { AdminAccount } from '../../src/core/identity/admin.model.js';
import { hashPassword } from '../../src/core/identity/password.js';
import { sessions } from '../../src/core/auth/sessions.js';
import { tokenRoleOf } from '../../src/core/identity/admin.model.js';
import { startRealtime } from '../../apps/api/realtime.js';
import { config } from '../../src/platform/config/env.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };

/**
 * A real app on a real (in-memory) replica set for the admin HTTP tests. `gateway` is the fake payment gateway,
 * `mailer` captures outgoing mail so a test can read the reset code, and `taxi` ({ engine, realtime }) replaces the taxi ride engine
 * and its realtime layer. `sockets: true` also attaches Socket.IO to the server (`rt` in the result; its close() closes the server).
 */
export const startAdminApp = async ({ gateway, mailer, taxi, sockets = false } = {}) => {
    const db = await startTestDb();
    // `taxi: { engine }` swaps in a ride engine built with a fake clock / distance resolver (see createRideEngine).
    const mods = modules.map((m) => (m.name === 'qc' ? createQuickCommerceModule({ gateway, admin: { auth: { mailer } } }) : m.name === 'taxi' && taxi ? createTaxiModule(taxi) : m));
    const app = createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false });
    const server = http.createServer(app);
    const rt = sockets ? await startRealtime({ server, config, auth: app.locals.auth, modules: mods, log: quiet, env: { SOCKET_CONNECTS_PER_MINUTE_PER_IP: '100000' } }) : null;
    await new Promise((r) => server.listen(0, r));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const call = async (method, path, { body, token, headers = {}, raw } = {}) => {
        const h = { 'content-type': 'application/json', ...headers };
        if (token) h.authorization = `Bearer ${token}`;
        const res = await fetch(`${origin}/api/v1${path}`, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        return { status: res.status, headers: res.headers, body: json, text };
    };

    let n = 0;
    /** Make an admin and return { admin, token } (an access token as the login route would issue it). */
    const makeAdmin = async (over = {}) => {
        n += 1;
        const admin = await AdminAccount.create({
            name: `Admin ${n}`, email: `admin${n}-${Date.now()}@example.com`, adminLevel: 'subadmin', permissions: [],
            passwordHash: await hashPassword('Passw0rd!x'), ...over,
        });
        const pair = await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) });
        return { admin, token: pair.accessToken, refreshToken: pair.refreshToken, password: 'Passw0rd!x' };
    };
    const superAdmin = (over = {}) => makeAdmin({ adminLevel: 'platform_superadmin', role: 'Superadmin', ...over });

    return {
        db, call, makeAdmin, superAdmin, origin, rt,
        stop: async () => { if (rt) await rt.close(); else await new Promise((r) => server.close(r)); await db.stop(); },
    };
};
