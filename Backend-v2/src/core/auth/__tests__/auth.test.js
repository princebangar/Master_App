import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { parseEnv } from '../../../platform/config/env.js';
import { signAccessToken, verifyAccessToken, signRefreshToken, verifyRefreshToken } from '../token.js';
import { createAuth, requireRoles, requireVerticalRider, ROLES } from '../guards.js';

const config = parseEnv({ JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40) });
const ID = '64b7f0f2a1b2c3d4e5f60718';

// Runs a middleware on the SAME request object it is given, so a test can read what the
// middleware attached (req.user) afterwards. Resolves with the error passed to next(), or
// null when next() was called clean.
const run = async (mw, req) => {
    req.headers ??= {};
    let result;
    await mw(req, {}, (err) => { result = err ?? null; });
    return result;
};
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const tokenFor = (payload) => signAccessToken(payload, config);

describe('tokens', () => {
    test('an access token round-trips with its payload', () => {
        const d = verifyAccessToken(tokenFor({ userId: ID, role: 'USER' }), config);
        assert.equal(d.userId, ID);
        assert.equal(d.role, 'USER');
    });

    test('a refresh token is not accepted as an access token, and vice versa', () => {
        assert.throws(() => verifyAccessToken(signRefreshToken({ userId: ID }, config), config));
        assert.throws(() => verifyRefreshToken(tokenFor({ userId: ID }), config));
        assert.equal(verifyRefreshToken(signRefreshToken({ userId: ID }, config), config).userId, ID);
    });

    test('a tampered token is rejected', () => {
        const t = tokenFor({ userId: ID, role: 'USER' });
        const [h, p, s] = t.split('.');
        const forged = Buffer.from(JSON.stringify({ userId: ID, role: 'ADMIN' })).toString('base64url');
        assert.throws(() => verifyAccessToken(`${h}.${forged}.${s}`, config));
        assert.ok(p);
    });

    test('an unsigned `alg: none` token is rejected', () => {
        const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ userId: ID, role: 'ADMIN' })}.`;
        assert.throws(() => verifyAccessToken(none, config));
    });

    test('a token signed with another algorithm is rejected', () => {
        const hs512 = jwt.sign({ userId: ID, role: 'USER' }, config.auth.accessSecret, { algorithm: 'HS512' });
        assert.throws(() => verifyAccessToken(hs512, config));
    });

    test('an expired token is rejected', () => {
        const expired = jwt.sign({ userId: ID, role: 'USER' }, config.auth.accessSecret, { algorithm: 'HS256', expiresIn: -10 });
        assert.throws(() => verifyAccessToken(expired, config), /expired/);
    });

    test('a token signed with a different secret is rejected', () => {
        const other = jwt.sign({ userId: ID }, 'x'.repeat(40), { algorithm: 'HS256' });
        assert.throws(() => verifyAccessToken(other, config));
    });
});

describe('config: JWT secrets', () => {
    test('production refuses to boot without them, or with weak ones', () => {
        const prod = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://x/y' };
        assert.throws(() => parseEnv(prod), /JWT_ACCESS_SECRET is required/);
        assert.throws(() => parseEnv({ ...prod, JWT_ACCESS_SECRET: 'short', JWT_REFRESH_SECRET: 'b'.repeat(40) }), /at least 32/);
        assert.doesNotThrow(() => parseEnv({ ...prod, JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) }));
    });
    test('the old JWT_SECRET name still works', () => {
        assert.equal(parseEnv({ JWT_SECRET: 'legacy-secret' }).auth.accessSecret, 'legacy-secret');
    });
    test('outside production a fixed dev secret keeps tokens valid across restarts', () => {
        assert.equal(parseEnv({}).auth.accessSecret, parseEnv({}).auth.accessSecret);
    });
});

describe('authenticate: the token', () => {
    const { authenticate } = createAuth({ config });

    test('no header, or a non-Bearer header, is 401', async () => {
        assert.equal((await run(authenticate, {})).statusCode, 401);
        assert.equal((await run(authenticate, { headers: { authorization: 'Basic abc' } })).statusCode, 401);
        assert.equal((await run(authenticate, bearer(''))).statusCode, 401);
    });

    test('garbage, tampered or expired is 401 "Invalid or expired token"', async () => {
        const err = await run(authenticate, bearer('not.a.jwt'));
        assert.equal(err.statusCode, 401);
        assert.equal(err.message, 'Invalid or expired token');
    });

    test('a token with no role is 401', async () => {
        assert.equal((await run(authenticate, bearer(tokenFor({ userId: ID })))).statusCode, 401);
    });

    test('the id is read from `userId` or `sub`, and the role is upper-cased', async () => {
        const req = bearer(tokenFor({ sub: ID, role: 'admin' }));
        assert.equal(await run(authenticate, req), null);
        assert.deepEqual(req.user, { userId: ID, role: 'ADMIN' });
    });

    test('an admin passes on the token alone (no account lookup)', async () => {
        assert.equal(await run(authenticate, bearer(tokenFor({ userId: 'anything', role: 'SUPER_ADMIN' }))), null);
    });

    test('a customer/rider/store token with a malformed id is 401', async () => {
        for (const role of ['USER', 'DELIVERY_PARTNER', 'RESTAURANT']) {
            assert.equal((await run(authenticate, bearer(tokenFor({ userId: 'not-an-id', role })))).statusCode, 401, role);
        }
    });
});

describe('authenticate: accounts are re-checked on every request', () => {
    const mk = (resolvers) => createAuth({ config, resolvers });
    const as = (role) => bearer(tokenFor({ userId: ID, role }));

    test('a deactivated customer is logged out, a missing one is 401', async () => {
        const off = mk({ USER: async () => ({ isActive: false }) });
        assert.equal((await run(off.authenticate, as('USER'))).message, 'User account is deactivated');
        const gone = mk({ USER: async () => null });
        assert.equal((await run(gone.authenticate, as('USER'))).message, 'User account not found');
        const ok = mk({ USER: async () => ({ isActive: true }) });
        assert.equal(await run(ok.authenticate, as('USER')), null);
    });

    test('a customer with isActive missing is treated as active (older documents)', async () => {
        const a = mk({ USER: async () => ({}) });
        assert.equal(await run(a.authenticate, as('USER')), null);
    });

    test('a rider must be approved: pending, rejected and deactivated each get their own message', async () => {
        const msg = async (status) => (await run(mk({ DELIVERY_PARTNER: async () => ({ status, vertical: 'food' }) }).authenticate, as('DELIVERY_PARTNER')));
        assert.match((await msg('pending')).message, /not approved yet/);
        assert.match((await msg('rejected')).message, /has been rejected/);
        assert.match((await msg('deactivated')).message, /has been deactivated/);
        assert.equal((await msg('pending')).statusCode, 403);
        assert.equal(await msg('approved'), null);
    });

    test('an approved rider gets the vertical and status on req.user', async () => {
        const req = as('DELIVERY_PARTNER');
        await run(mk({ DELIVERY_PARTNER: async () => ({ status: 'approved', vertical: 'quickCommerce' }) }).authenticate, req);
        assert.equal(req.user.vertical, 'quickCommerce');
        assert.equal(req.user.accountStatus, 'approved');
    });

    test('a store that is rejected or still pending review is 403 (only an approved one gets in)', async () => {
        const s = (status) => run(mk({ RESTAURANT: async () => ({ status, vertical: 'food' }) }).authenticate, as('RESTAURANT'));
        assert.equal((await s('rejected')).statusCode, 403);
        const pending = await s('pending');
        assert.equal(pending.statusCode, 403);
        assert.match(pending.message, /still under review/);
        assert.equal(await s('approved'), null);
    });

    test('an account that no longer exists is 401', async () => {
        assert.equal((await run(mk({ RESTAURANT: async () => null }).authenticate, as('RESTAURANT'))).statusCode, 401);
    });

    test('a lookup that FAILS is 503, not "invalid token" (a DB blip must not log everyone out)', async () => {
        const down = mk({ USER: async () => { throw new Error('connection refused'); } });
        const err = await run(down.authenticate, as('USER'));
        assert.equal(err.statusCode, 503);
        assert.doesNotMatch(err.message, /invalid/i);
    });

    test('no resolver registered for a role: the token alone is trusted', async () => {
        assert.equal(await run(mk({}).authenticate, as('USER')), null);
    });

    test('answers are cached for 15s, then looked up again', async () => {
        let t = 1_000_000;
        let calls = 0;
        const a = createAuth({ config, now: () => t, resolvers: { USER: async () => { calls += 1; return { isActive: true }; } } });
        await run(a.authenticate, as('USER'));
        await run(a.authenticate, as('USER'));
        assert.equal(calls, 1);
        t += 14_999;
        await run(a.authenticate, as('USER'));
        assert.equal(calls, 1);
        t += 2;
        await run(a.authenticate, as('USER'));
        assert.equal(calls, 2);
    });

    test('invalidate() makes a rejection take effect immediately instead of after the cache expires', async () => {
        let active = true;
        const a = createAuth({ config, resolvers: { USER: async () => ({ isActive: active }) } });
        assert.equal(await run(a.authenticate, as('USER')), null);
        active = false;
        assert.equal(await run(a.authenticate, as('USER')), null, 'still cached');
        a.invalidate('USER', ID);
        assert.equal((await run(a.authenticate, as('USER'))).statusCode, 401);
    });

    test('an error thrown DOWNSTREAM is not reported as an invalid token', async () => {
        const a = mk({ USER: async () => ({ isActive: true }) });
        const req = { ...as('USER') };
        let nextCalls = 0;
        // The old middleware called next() inside .then(); a throw in it hit the same
        // .catch and answered 401. Here next() runs outside any try/catch of ours.
        await assert.rejects(async () => {
            await a.authenticate(req, {}, () => { nextCalls += 1; throw new Error('route exploded'); });
        }, /route exploded/);
        assert.equal(nextCalls, 1, 'next called exactly once, never a second time with a 401');
    });
});

describe('requireRoles', () => {
    const check = (userRole, ...allowed) => run(requireRoles(...allowed), { user: userRole ? { role: userRole } : undefined });

    test('lets a listed role through, refuses others with 403', async () => {
        assert.equal(await check('USER', 'USER', 'RESTAURANT'), null);
        assert.equal((await check('DELIVERY_PARTNER', 'USER')).statusCode, 403);
    });
    test('no authenticated user is 401, not 403', async () => {
        assert.equal((await check(undefined, 'USER')).statusCode, 401);
    });
    test('a SUPER_ADMIN satisfies ADMIN but not other roles', async () => {
        assert.equal(await check('SUPER_ADMIN', 'ADMIN'), null);
        assert.equal((await check('SUPER_ADMIN', 'USER')).statusCode, 403);
        assert.equal((await check('ADMIN', 'SUPER_ADMIN')).statusCode, 403);
    });
    test('role names are case-insensitive on both sides', async () => {
        assert.equal(await check('user', 'USER'), null);
        assert.equal(await check('USER', 'user'), null);
    });
});

describe('requireVerticalRider', () => {
    const check = (user, vertical) => run(requireVerticalRider(vertical), { user });
    test('only a rider, and only for their own vertical', async () => {
        assert.equal(await check({ role: ROLES.DELIVERY_PARTNER, vertical: 'food' }, 'food'), null);
        assert.equal((await check({ role: ROLES.DELIVERY_PARTNER, vertical: 'quickCommerce' }, 'food')).statusCode, 403);
        assert.equal((await check({ role: ROLES.USER }, 'food')).statusCode, 403);
        assert.equal((await check(undefined, 'food')).statusCode, 403);
    });
    test('a rider with no vertical recorded is let through', async () => {
        assert.equal(await check({ role: ROLES.DELIVERY_PARTNER }, 'food'), null);
    });
});
