import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { ApiError } from '../../platform/errors/ApiError.js';
import { AdminAccount } from './admin.model.js';
import { can, isSuperLevel } from './permissions.js';

/**
 * Admin authorisation, on top of the token check (`auth.authenticate` + `requireRoles(ADMIN)`).
 *
 * A valid token only proves who the caller WAS. `loadAdmin` re-reads the account on every request, so an admin who
 * was deactivated, demoted or had their password changed loses access at once, not when the token expires.
 * `need(resource, action)` then checks the permission, and `zoneFilter` narrows a zone-limited sub-admin.
 */
export const loadAdmin = async (req, _res, next) => {
    try {
        const id = req.user?.userId;
        if (!id || !mongoose.Types.ObjectId.isValid(id)) throw ApiError.unauthorized('Invalid token');
        const a = await AdminAccount.findById(id).lean();
        if (!a) throw ApiError.unauthorized('Account not found');
        if (a.isActive === false) throw ApiError.forbidden('This admin account is deactivated');
        // The token was already verified by auth.authenticate; this only reads when it was issued. `<=`: JWT times are whole seconds, so a token
        // minted in the same second as the revocation is treated as old (a fresh login a second later is fine).
        const iat = Number(jwt.decode(String(req.headers.authorization || '').slice(7).trim())?.iat ?? 0);
        if (a.sessionsValidFrom && iat <= Math.floor(new Date(a.sessionsValidFrom).getTime() / 1000)) throw ApiError.unauthorized('Session expired. Please sign in again.');
        req.admin = {
            id: String(a._id), name: a.name, email: a.email,
            adminLevel: a.adminLevel, permissions: a.permissions || [],
            zoneIds: (a.foodZoneIds || []).map(String),
            isSuper: isSuperLevel(a.adminLevel),
        };
        next();
    } catch (err) { next(err); }
};

/** Route guard: `router.get('/x', need('orders'), handler)` or `need('orders', 'write')`. */
export const need = (resource, action = 'read') => (req, _res, next) => {
    if (!req.admin) return next(ApiError.unauthorized('Not authenticated'));
    return can(req.admin, resource, action) ? next() : next(ApiError.forbidden(`You do not have ${action} access to ${resource}`));
};

/** Only a platform/food super admin (account management, secrets). */
export const needSuper = (req, _res, next) => {
    if (!req.admin) return next(ApiError.unauthorized('Not authenticated'));
    return req.admin.isSuper ? next() : next(ApiError.forbidden('Only a super admin can do this'));
};

/** The zone ids a sub-admin is limited to, or null for "all zones". */
export const zoneScope = (req) => (req.admin?.isSuper || !req.admin?.zoneIds?.length ? null : req.admin.zoneIds.map((z) => new mongoose.Types.ObjectId(z)));

/** Is a record in `zoneId` visible to this admin? */
export const zoneAllowed = (req, zoneId) => {
    const scope = zoneScope(req);
    return !scope || (zoneId && scope.some((z) => String(z) === String(zoneId)));
};
