import mongoose from 'mongoose';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { verifyAccessToken } from './token.js';

export const ROLES = Object.freeze({
    USER: 'USER',
    RESTAURANT: 'RESTAURANT',
    DELIVERY_PARTNER: 'DELIVERY_PARTNER',
    DRIVER: 'DRIVER', // a taxi driver (own account, own collection); food riders stay DELIVERY_PARTNER
    WORKER: 'WORKER', // a home-services worker (own account, own collection)
    ADMIN: 'ADMIN',
    SUPER_ADMIN: 'SUPER_ADMIN',
    DEVELOPER: 'DEVELOPER', // the developer panel only (core/developer); no admin route accepts it
});

const ACCOUNT_TTL_MS = 15_000;

/**
 * Builds the authentication middleware.
 *
 * Verifying the token proves who the caller WAS when it was issued. Riders, stores and
 * customers are therefore re-checked against the database on every request, so an
 * account an admin has since rejected or deactivated loses access immediately instead of
 * when its refresh token expires.
 *
 * The lookups are injected (`resolvers`), so core/auth does not import any vertical:
 *
 *   resolvers.USER(id)             -> { isActive } | null
 *   resolvers.DELIVERY_PARTNER(id) -> { vertical, status } | null
 *   resolvers.DRIVER(id)           -> { vertical, status } | null
 *   resolvers.WORKER(id)           -> { vertical, status } | null
 *   resolvers.RESTAURANT(id)       -> { vertical, status } | null
 *
 * Answers are cached for 15 s per id, because these run on every rider location ping.
 *
 * Differences from the old middleware, both bug fixes:
 *   - it called next() inside a promise's .then(), so anything thrown downstream landed in
 *     the same .catch and was reported to the client as "Invalid user token". Here only
 *     the lookup is guarded; a downstream error reaches the error handler untouched.
 *   - a lookup that FAILS (database down) is a 503, not "your token is invalid", which
 *     would log every user out during a database blip.
 */
export const createAuth = ({ config = defaultConfig, resolvers = {}, now = Date.now } = {}) => {
    const cache = new Map();

    const lookup = async (role, id) => {
        const resolve = resolvers[role];
        if (!resolve) return undefined; // no resolver registered: token alone is trusted
        const key = `${role}:${id}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < ACCOUNT_TTL_MS) return hit.value;
        const value = (await resolve(id)) ?? null;
        cache.set(key, { at: now(), value });
        return value;
    };

    const invalidate = (role, id) => cache.delete(`${role}:${id}`);

    /**
     * The per-request account check, shared with the realtime socket handshake so a socket can never be opened by an
     * account an HTTP call would refuse. Resolves to { vertical, status } (or {} when the role has no resolver / no
     * check), and throws the same ApiErrors that `authenticate` answers with.
     */
    const checkAccount = async (role, userId, { log } = {}) => {
        const needsAccountCheck = role === ROLES.USER || role === ROLES.DELIVERY_PARTNER || role === ROLES.RESTAURANT || role === ROLES.DRIVER || role === ROLES.WORKER;
        if (!needsAccountCheck) return {};

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            throw ApiError.unauthorized(role === ROLES.USER ? 'Invalid user token' : 'Invalid token');
        }

        let account;
        try {
            account = await lookup(role, userId);
        } catch (err) {
            log?.error();
            throw ApiError.unavailable('Could not verify your account right now. Please try again.');
        }
        if (account === undefined) return {};

        if (role === ROLES.USER) {
            if (!account) throw ApiError.unauthorized('User account not found');
            if (account.isActive === false) throw ApiError.unauthorized('User account is deactivated');
            return {};
        }
        if (!account) throw ApiError.unauthorized('Account not found');

        if (role === ROLES.DELIVERY_PARTNER) {
            if (account.status === 'deactivated') {
                throw ApiError.forbidden('Your delivery account has been deactivated. Please contact support.');
            }
            if (account.status !== 'approved') {
                throw ApiError.forbidden(account.status === 'rejected'
                    ? 'Your delivery account has been rejected. Please contact support.'
                    : 'Your delivery account is not approved yet.');
            }
        }
        // A driver may sign in while still being reviewed (onboarding, documents); only a closed or suspended account is refused
        // here. Routes that need an APPROVED driver say so with requireApprovedDriver.
        if (role === ROLES.DRIVER && (account.status === 'suspended' || account.status === 'deactivated')) {
            throw ApiError.forbidden(account.status === 'suspended'
                ? 'Your driver account is suspended. Please contact support.'
                : 'Your driver account has been deactivated. Please contact support.');
        }
        // A worker gets tokens only once approved; after that, a suspended or closed account is refused on the next request.
        if (role === ROLES.WORKER && account.status !== 'approved') {
            throw ApiError.forbidden(account.status === 'suspended'
                ? 'Your account is suspended. Please contact support.'
                : account.status === 'deactivated' ? 'Your account has been closed.' : 'Your registration is not approved yet.');
        }
        if (role === ROLES.RESTAURANT && account.status !== 'approved') {
            throw ApiError.forbidden(account.status === 'rejected'
                ? 'This account has been rejected. Please contact support.'
                : 'Your registration is still under review.');
        }
        return { vertical: account.vertical, status: account.status };
    };

    const authenticate = async (req, _res, next) => {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
        if (!token) return next(ApiError.unauthorized('Authentication token missing'));

        let decoded;
        try {
            decoded = verifyAccessToken(token, config);
        } catch {
            return next(ApiError.unauthorized('Invalid or expired token'));
        }

        const userId = String(decoded.userId || decoded.sub || '');
        const role = String(decoded.role || '').toUpperCase();
        req.user = { userId, role };

        if (!role) return next(ApiError.unauthorized('Invalid token'));

        let checked;
        try {
            checked = await checkAccount(role, userId, { log: req.log });
        } catch (err) {
            return next(err);
        }
        if (checked.status !== undefined || checked.vertical !== undefined) {
            req.user.vertical = checked.vertical;
            req.user.accountStatus = checked.status;
        }
        return next();
    };

    return { authenticate, checkAccount, invalidate, clearCache: () => cache.clear() };
};

/**
 * Allow only the listed roles. A SUPER_ADMIN IS an admin: tokens take their role from the
 * admin document, so promoting an account to super admin changed its role and locked it
 * out of every ADMIN-only route while the panel still rendered.
 */
export const requireRoles = (...allowed) => {
    const allowedSet = new Set(allowed.map((r) => String(r).toUpperCase()));
    return (req, _res, next) => {
        if (!req.user?.role) return next(ApiError.unauthorized('Not authenticated'));
        const role = String(req.user.role).toUpperCase();
        const ok = allowedSet.has(role) || (role === ROLES.SUPER_ADMIN && allowedSet.has(ROLES.ADMIN));
        return ok ? next() : next(ApiError.forbidden('Forbidden: insufficient permissions'));
    };
};

/** Taxi driver routes that need an approved driver (going online, taking rides, earnings). */
export const requireApprovedDriver = (req, _res, next) => {
    if (req.user?.role !== ROLES.DRIVER) return next(ApiError.forbidden('Forbidden: insufficient permissions'));
    if (req.user.accountStatus !== 'approved') return next(ApiError.forbidden('Your driver account is not approved yet.'));
    return next();
};

/** Food rider routes: an approved FOOD rider, not a quick-commerce one. */
export const requireVerticalRider = (vertical) => (req, _res, next) => {
    if (req.user?.role !== ROLES.DELIVERY_PARTNER) return next(ApiError.forbidden('Forbidden: insufficient permissions'));
    if (req.user.vertical && req.user.vertical !== vertical) {
        return next(ApiError.forbidden(`This rider account is not registered for ${vertical} delivery`));
    }
    return next();
};
