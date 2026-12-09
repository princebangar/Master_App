import { readFileSync } from 'node:fs';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config } from '../../platform/config/env.js';
import { healthCheck } from '../../platform/health/health.js';
import { requireRoles, ROLES } from '../auth/guards.js';
import { sessions } from '../auth/sessions.js';
import { verifyRefreshToken } from '../auth/token.js';
import { AdminAccount } from '../identity/admin.model.js';
import { checkAdminCredentials, markSignedIn, GENERIC_LOGIN_ERROR } from '../identity/adminLogin.js';
import { recordAudit } from '../audit/audit.js';
import { getFeatureFlags, setFeatureFlags } from '../settings/featureFlags.js';
import { createEnvRouter } from '../envSettings/routes.js';
import { createAppVaultRouter } from '../appVault/routes.js';
import { createImageStorageRouter } from '../files/imageStorage.routes.js';

/**
 * The developer panel (aodo.in/developer). Separate from the admin panel: its own sign-in and its own token role
 * (DEVELOPER), so an admin token is refused here and a developer token is refused on every admin route.
 *
 *   POST  /developer/auth/login          email + password of an admin account with isDeveloper
 *   POST  /developer/auth/refresh        refreshToken -> new access token
 *   POST  /developer/auth/logout         revokes the refresh token
 *   GET   /developer/me
 *   GET   /developer/overview            server health, version, uptime, module switches
 *   GET   /developer/feature-flags       { flags }
 *   PATCH /developer/feature-flags       partial save, e.g. { taxi: false }
 *   GET   /developer/accounts            who has developer access (read only)
 *   ...   /developer/env                 environment and keys (core/envSettings/routes.js)
 *   ...   /developer/apps                signing passwords and keys of the mobile apps (core/appVault/routes.js)
 *   ...   /developer/image-storage       local disk or Cloudinary for new pictures (core/files/imageStorage.routes.js)
 *
 * Access is granted only by `npm run admin:developer -- <email>`; no API can set it.
 */

const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const NO_ACCESS = 'This account does not have developer access';

const loginBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) }).strict();
const flagsBody = z.object({ food: z.boolean().optional(), taxi: z.boolean().optional(), qc: z.boolean().optional(), services: z.boolean().optional() }).strict();

const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (r.success) return r.data;
    const issue = r.error.issues[0];
    throw ApiError.badRequest(`${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`);
};
const ok = (res, data = null, message = 'OK') => res.status(200).json({ success: true, message, data });

const publicDeveloper = (a) => ({ id: String(a._id), name: a.name, email: a.email });

/** The account behind a developer token, if it may still use it. `issuedAt` is the token's `iat` (seconds). */
const activeDeveloper = async (id, issuedAt) => {
    const a = mongoose.Types.ObjectId.isValid(id) ? await AdminAccount.findById(id).lean() : null;
    if (!a) throw ApiError.unauthorized('Account not found');
    if (a.isActive === false) throw ApiError.forbidden('This account is deactivated');
    if (a.isDeveloper !== true) throw ApiError.forbidden(NO_ACCESS);
    // Same rule as loadAdmin: a password change or "sign out everywhere" ends tokens made up to that second.
    if (a.sessionsValidFrom && issuedAt <= Math.floor(new Date(a.sessionsValidFrom).getTime() / 1000)) throw ApiError.unauthorized('Session expired. Please sign in again.');
    return a;
};

/** Re-reads the account on every request, so removing developer access takes effect at once. */
const loadDeveloper = asyncHandler(async (req, _res, next) => {
    const token = String(req.headers.authorization || '').slice(7).trim();
    const a = await activeDeveloper(req.user?.userId, Number(jwt.decode(token)?.iat ?? 0));
    req.developer = a;
    req.admin = { id: String(a._id), name: a.name }; // the actor recordAudit writes down
    next();
});

export const createDeveloperMounts = ({ auth, limiters = {} }) => {
    const authLimit = limiters.authRateLimiter || ((_q, _r, n) => n());
    const refreshTokenOf = (req) => (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '');

    const signIn = express.Router();
    signIn.post('/login', authLimit, asyncHandler(async (req, res) => {
        const { email, password } = parse(loginBody, req.body);
        const account = await checkAdminCredentials(email, password);
        // The same answer as a wrong password: this page does not confirm which admin passwords are right.
        if (account.isDeveloper !== true || account.isActive === false) throw ApiError.unauthorized(GENERIC_LOGIN_ERROR);
        await markSignedIn(account);
        const pair = await sessions.issue({ userId: String(account._id), role: ROLES.DEVELOPER });
        req.admin = { id: String(account._id), name: account.name };
        await recordAudit(req, 'developer.login', { entity: 'admin', entityId: account._id });
        return ok(res, { ...pair, user: publicDeveloper(account) }, 'Login successful');
    }));
    signIn.post('/refresh', authLimit, asyncHandler(async (req, res) => {
        const token = refreshTokenOf(req);
        const pair = await sessions.refresh(token, {
            check: async ({ userId, role }) => {
                if (role !== ROLES.DEVELOPER) throw ApiError.unauthorized('Invalid or expired refresh token');
                await activeDeveloper(userId, Number(verifyRefreshToken(token, config).iat ?? 0));
            },
        });
        return ok(res, { accessToken: pair.accessToken, refreshToken: pair.refreshToken }, 'Token refreshed');
    }));
    signIn.post('/logout', asyncHandler(async (req, res) => {
        await sessions.revoke(refreshTokenOf(req));
        return ok(res, null, 'Logged out');
    }));

    const panel = express.Router();
    panel.get('/me', (req, res) => ok(res, { user: publicDeveloper(req.developer) }));

    panel.get('/overview', asyncHandler(async (_req, res) => {
        const [health, flags] = await Promise.all([healthCheck(), getFeatureFlags()]);
        return ok(res, {
            health,
            server: {
                version,
                environment: config.nodeEnv,
                node: process.version,
                uptimeSeconds: Math.floor(process.uptime()),
                memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
                time: new Date().toISOString(),
            },
            flags,
        });
    }));

    panel.get('/feature-flags', asyncHandler(async (_req, res) => ok(res, { flags: await getFeatureFlags() })));
    panel.patch('/feature-flags', asyncHandler(async (req, res) => {
        const patch = parse(flagsBody, req.body);
        const before = await getFeatureFlags();
        const flags = await setFeatureFlags(patch, { by: req.admin.id });
        await recordAudit(req, 'platform.feature_flags', { entity: 'feature_flags', entityId: 'flags', before, after: flags });
        return ok(res, { flags }, 'Feature flags saved');
    }));

    panel.get('/accounts', asyncHandler(async (_req, res) => {
        const rows = await AdminAccount.find({ isDeveloper: true }).sort({ createdAt: 1 }).limit(200).lean();
        return ok(res, {
            accounts: rows.map((a) => ({ ...publicDeveloper(a), adminLevel: a.adminLevel, isActive: a.isActive !== false, lastLoginAt: a.lastLoginAt || null })),
        });
    }));

    panel.use('/env', createEnvRouter());
    panel.use('/apps', createAppVaultRouter());
    panel.use('/image-storage', createImageStorageRouter());

    return [
        { path: '/v1/developer/auth', handlers: [signIn] },
        { path: '/v1/developer', handlers: [auth.authenticate, requireRoles(ROLES.DEVELOPER), loadDeveloper, panel] },
    ];
};
