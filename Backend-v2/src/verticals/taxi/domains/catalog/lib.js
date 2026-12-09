import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles } from '../../../../core/auth/guards.js';
import { loadAdmin } from '../../../../core/identity/adminGuard.js';
import { can } from '../../../../core/identity/permissions.js';

/**
 * Small helpers the taxi catalog routes share: validated input, bounded paging, and the guards.
 * (Taxi keeps its own copy: verticals never import each other, so these are not borrowed from food.)
 */

export const ok = (res, data = null, message = 'OK', status = 200, extra = {}) =>
    res.status(status).json({ success: true, message, data, ...extra });

export const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) {
        const issue = r.error.issues[0];
        const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
        throw ApiError.badRequest(`${where}${issue.message}`, { details: r.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    return r.data;
};

export const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

/** A path/body id as an ObjectId, or a 400. Only 24-hex strings pass. */
export const oid = (v, label = 'id') => {
    if (!isId(v)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(v);
};

/** A query value as a trimmed string (arrays, objects and everything else are "not given"). */
export const qs = (query, key, max = 120) => {
    const v = query?.[key];
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

/** page / limit, bounded: page 1..1_000_000, limit 1..100 (default 100: the panel's dropdowns want whole lists). */
export const pageOf = (query, { def = 100, max = 100 } = {}) => {
    const n = (k, fb) => { const v = Number.parseInt(qs(query, k, 12), 10); return Number.isFinite(v) ? v : fb; };
    const page = Math.min(Math.max(n('page', 1), 1), 1_000_000);
    const limit = Math.min(Math.max(n('limit', def), 1), max);
    return { page, limit, skip: (page - 1) * limit };
};

/** The paginator block the panel pages read (Laravel-style keys, kept from the old API). */
export const paginatorOf = (total, page, limit, extra = {}) => ({
    total, current_page: page, per_page: limit, last_page: Math.max(1, Math.ceil(total / limit)),
    from: total ? (page - 1) * limit + 1 : 0, to: Math.min(total, page * limit), ...extra,
});

/** Mongo's `_id` as `id` too, because the pages read either. */
export const withId = (doc) => (doc ? { ...doc, id: String(doc._id) } : doc);

/** A flag the panel sends as true/false, 1/0 or "1"/"0". */
export const flag = z.union([z.boolean(), z.number(), z.string()]).transform((v) => v === true || v === 1 || v === '1' || v === 'true');
export const money = z.coerce.number().finite().min(0).max(10_000_000);
export const percent = z.coerce.number().finite().min(0).max(100);
export const objectId = z.string().trim().refine(isId, 'Invalid id');
export const idList = z.array(objectId).max(500);
/** An optional id the panel may send as "" or null to mean "none". */
export const idOrNone = z.union([objectId, z.literal(''), z.null()]).transform((v) => (v ? v : null));

// -------------------------------------------------------------------------------------------------- guards

/** Admin token + a live admin account. Chain `needAny(...)` after it. */
export const adminChain = (auth) => [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin];

/** The admin must have `action` on at least one of `resources` (taxi_pricing for writes; readers of rides may read lists). */
export const needAny = (resources, action = 'read') => (req, _res, next) => {
    if (!req.admin) return next(ApiError.unauthorized('Not authenticated'));
    const list = [].concat(resources);
    return list.some((r) => can(req.admin, r, action)) ? next() : next(ApiError.forbidden(`You do not have ${action} access to ${list[0]}`));
};

/**
 * Guard for a read that the apps make too. Sets `req.audience`:
 *   'admin'   an admin who may read `resources`: full records
 *   'user'    a customer or driver token: the safe, active-only projection
 *   'public'  no token (only when `allowPublic`): the same safe projection
 * Any other token (restaurant, food rider) is a 403, and a bad token is a 401 even on a public path.
 */
export const readGuard = (auth, resources, { allowPublic = false } = {}) => (req, res, next) => {
    if (!req.headers.authorization) {
        if (!allowPublic) return next(ApiError.unauthorized('Authentication token missing'));
        req.audience = 'public';
        return next();
    }
    return auth.authenticate(req, res, (err) => {
        if (err) return next(err);
        const role = String(req.user.role).toUpperCase();
        if (role === ROLES.USER || role === ROLES.DRIVER) { req.audience = 'user'; return next(); }
        if (role === ROLES.ADMIN || role === ROLES.SUPER_ADMIN) {
            return loadAdmin(req, res, (e) => {
                if (e) return next(e);
                return needAny(resources, 'read')(req, res, (e2) => {
                    if (e2) return next(e2);
                    req.audience = 'admin';
                    return next();
                });
            });
        }
        return next(ApiError.forbidden('Forbidden: insufficient permissions'));
    });
};

/** Public projection helpers: an active record, in either of the old spellings of "active". */
export const isLive = (d) => d?.active !== false && Number(d?.status ?? 1) !== 0 && String(d?.status ?? 'active') !== 'inactive';
