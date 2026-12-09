import { requireRoles, ROLES } from '../../../../core/auth/guards.js';
import { loadAdmin } from '../../../../core/identity/adminGuard.js';
import { can } from '../../../../core/identity/permissions.js';

/** Every admin route: a valid admin token, then the account re-read (deactivated or signed-out admins lose access at once). */
export const adminGuard = (auth) => [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin];

/**
 * For routes the apps read without signing in but the panel reads with its admin token (onboarding screens): sets
 * `req.admin` when a valid admin token is sent, and otherwise serves the public view. A bad or foreign token is not an
 * error here, it is just "public".
 */
export const maybeAdmin = (auth) => (req, res, next) => {
    if (!req.headers.authorization) return next();
    return auth.authenticate(req, res, (authErr) => {
        if (authErr || !['ADMIN', 'SUPER_ADMIN'].includes(String(req.user?.role || '').toUpperCase())) { req.user = undefined; return next(); }
        return loadAdmin(req, res, (adminErr) => { if (adminErr) req.admin = undefined; next(); });
    });
};

/** Does this request come from an admin who may read `resource`? (use after maybeAdmin) */
export const adminMay = (req, resource, action = 'read') => Boolean(req.admin && can(req.admin, resource, action));
