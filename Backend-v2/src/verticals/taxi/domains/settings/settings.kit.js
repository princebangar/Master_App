import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * Small helpers for the Taxi settings routes (a copy of the few ideas the Food admin kit uses; verticals never import
 * each other):
 *   - input is validated with zod and a failure is a 400 naming the first problem;
 *   - a query or body value is only ever used as a string, number or ObjectId after checking, never spliced into a
 *     Mongo filter as an object (`?search[$ne]=x`);
 *   - page size is bounded; search text is regex-escaped.
 */
export const ok = (res, data = null, message = 'OK', status = 200, extra = {}) => res.status(status).json({ success: true, message, data, ...extra });

export const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) {
        const issue = r.error.issues[0];
        const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
        throw ApiError.badRequest(`${where}${issue.message}`, { details: r.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    return r.data;
};

export const qs = (query, key, max = 120) => {
    const v = query?.[key];
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

export const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
export const oid = (v, label = 'id') => {
    if (!isId(v)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(v);
};

export const pageOf = (query, { def = 20, max = 100 } = {}) => {
    const n = (k, fb) => { const v = Number.parseInt(qs(query, k, 12), 10); return Number.isFinite(v) ? v : fb; };
    const page = Math.min(Math.max(n('page', 1), 1), 1_000_000);
    const limit = Math.min(Math.max(n('limit', def), 1), max);
    return { page, limit, skip: (page - 1) * limit };
};

/** The paginator shape the Taxi panel reads (`paginator.current_page`, `last_page`, `total`). */
export const paginatorOf = (total, page, limit) => ({ total, current_page: page, per_page: limit, last_page: Math.max(1, Math.ceil(total / limit)) });

export const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const searchRe = (text) => (text ? new RegExp(escapeRegex(text.slice(0, 80)), 'i') : null);
