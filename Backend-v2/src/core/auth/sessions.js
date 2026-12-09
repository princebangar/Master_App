import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from './token.js';

/**
 * Login sessions: an access token (short) plus a refresh token (long) that can be revoked.
 *
 * Refresh tokens are stored only as a SHA-256 hash, one row per login. Logout (or an admin deactivating the account) revokes
 * it; a refresh gives a new access token while the row is live. See refresh() for why the refresh token is not rotated.
 * The wire format of both tokens is the one the shipped apps already use (see token.js).
 */
const sessionSchema = new mongoose.Schema(
    {
        tokenHash: { type: String, required: true, unique: true },
        userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        role: { type: String, required: true },
        revokedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
    },
    { collection: 'auth_sessions', timestamps: true },
);
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AuthSession = mongoose.models.AuthSession || mongoose.model('AuthSession', sessionSchema);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const expiryOf = (token) => {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return new Date(exp * 1000);
};

export const createSessions = ({ config = defaultConfig, Model = AuthSession, now = Date.now } = {}) => {
    const issue = async ({ userId, role }) => {
        const payload = { userId: String(userId), role: String(role).toUpperCase() };
        // jti makes two tokens issued in the same second different, so each has its own row.
        const refreshToken = signRefreshToken({ ...payload, jti: crypto.randomUUID() }, config);
        await Model.create({ tokenHash: sha(refreshToken), userId: payload.userId, role: payload.role, expiresAt: expiryOf(refreshToken) });
        return { accessToken: signAccessToken(payload, config), refreshToken };
    };

    /**
     * A new ACCESS token for a refresh token that is still good. The refresh token itself is not replaced: the shipped
     * apps keep only the access token from this answer and go on using the refresh token they logged in with, so rotating
     * it would sign every user out on their second refresh. `check(who)` may veto (the account has since been rejected or
     * deactivated), which is how an admin's decision takes effect without waiting for the token to run out.
     */
    const refresh = async (refreshToken, { check } = {}) => {
        let decoded;
        try {
            decoded = verifyRefreshToken(String(refreshToken || ''), config);
        } catch {
            throw ApiError.unauthorized('Invalid or expired refresh token');
        }
        const session = await Model.findOne({ tokenHash: sha(refreshToken), revokedAt: null }).lean();
        if (!session) throw ApiError.unauthorized('Invalid or expired refresh token');
        const who = { userId: String(decoded.userId || decoded.sub), role: String(decoded.role).toUpperCase() };
        if (check) await check(who);
        return { ...who, accessToken: signAccessToken(who, config), refreshToken };
    };

    const revoke = async (refreshToken) => {
        if (!refreshToken || typeof refreshToken !== 'string') return false;
        const r = await Model.updateOne({ tokenHash: sha(refreshToken), revokedAt: null }, { $set: { revokedAt: new Date(now()) } });
        return r.modifiedCount > 0;
    };

    const revokeAll = (userId, role) =>
        Model.updateMany({ userId, role: String(role).toUpperCase(), revokedAt: null }, { $set: { revokedAt: new Date(now()) } });

    return { issue, refresh, revoke, revokeAll };
};

export const sessions = createSessions();
