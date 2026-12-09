import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from '../../../../tests/helpers/testDb.js';
import { createSessions, AuthSession } from '../sessions.js';
import { verifyAccessToken, verifyRefreshToken } from '../token.js';
import { config } from '../../../platform/config/env.js';

let db;
let s;
const uid = () => String(new mongoose.Types.ObjectId());

before(async () => { db = await startTestDb(); await AuthSession.init(); });
after(() => db.stop());
beforeEach(async () => { await db.clear(); s = createSessions({ config }); });

describe('sessions', () => {
    test('issue gives a verifiable pair in the format the apps already use', async () => {
        const u = uid();
        const { accessToken, refreshToken } = await s.issue({ userId: u, role: 'restaurant' });
        assert.deepEqual({ userId: verifyAccessToken(accessToken, config).userId, role: verifyAccessToken(accessToken, config).role }, { userId: u, role: 'RESTAURANT' });
        assert.equal(verifyRefreshToken(refreshToken, config).userId, u);
        const row = await AuthSession.findOne().lean();
        assert.notEqual(row.tokenHash, refreshToken); // only a hash is stored
    });

    test('refresh gives a new access token and keeps the SAME refresh token (the apps keep only the access token)', async () => {
        const u = uid();
        const { refreshToken } = await s.issue({ userId: u, role: 'DELIVERY_PARTNER' });
        const a = await s.refresh(refreshToken);
        const b = await s.refresh(refreshToken);
        assert.equal(a.refreshToken, refreshToken);
        assert.equal(verifyAccessToken(a.accessToken, config).userId, u);
        assert.ok(b.accessToken);
    });

    test('after logout, or an admin revoking everything, the refresh token stops working; other accounts are unaffected', async () => {
        const u = uid();
        const a = await s.issue({ userId: u, role: 'RESTAURANT' });
        const other = await s.issue({ userId: uid(), role: 'RESTAURANT' });
        await s.revokeAll(u, 'RESTAURANT');
        await assert.rejects(s.refresh(a.refreshToken), (e) => e.statusCode === 401);
        await s.refresh(other.refreshToken);
    });

    test('logout revokes; garbage, an access token and a forged token are all 401', async () => {
        const { accessToken, refreshToken } = await s.issue({ userId: uid(), role: 'RESTAURANT' });
        assert.equal(await s.revoke(refreshToken), true);
        assert.equal(await s.revoke(refreshToken), false);
        await assert.rejects(s.refresh(refreshToken), (e) => e.statusCode === 401);
        await assert.rejects(s.refresh(accessToken), (e) => e.statusCode === 401);
        await assert.rejects(s.refresh('not.a.token'), (e) => e.statusCode === 401);
        await assert.rejects(s.refresh(undefined), (e) => e.statusCode === 401);
        assert.equal(await s.revoke({ $ne: 1 }), false);
    });

    test('a veto from the account check (since rejected) blocks the new pair', async () => {
        const { refreshToken } = await s.issue({ userId: uid(), role: 'RESTAURANT' });
        await assert.rejects(s.refresh(refreshToken, { check: async () => { const e = new Error('no'); e.statusCode = 403; throw e; } }), (e) => e.statusCode === 403);
    });
});
