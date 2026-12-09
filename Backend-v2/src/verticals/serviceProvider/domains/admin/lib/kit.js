import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';

/**
 * Small helpers every services-admin route uses (a verticals folder never imports another vertical, so this is
 * the services copy of the same rules the Food and Quick Commerce admin use):
 *   - input is validated with zod; a failure is a 400 naming the first problem;
 *   - a query or body value is only used as a string / number / ObjectId after checking, never spliced into a
 *     Mongo filter as an object (`?status[$ne]=x` and `{"$gt": ""}` injections);
 *   - page size is bounded; search text is regex-escaped.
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

/** A query value as a trimmed string (arrays, objects and everything else count as "not given"). */
export const qs = (query, key, max = 120) => {
    const v = query?.[key];
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

export const pageOf = (query, { def = 20, max = 100 } = {}) => {
    const n = (k, fb) => { const v = Number.parseInt(qs(query, k, 12), 10); return Number.isFinite(v) ? v : fb; };
    const page = Math.min(Math.max(n('page', 1), 1), 1_000_000);
    const limit = Math.min(Math.max(n('limit', def), 1), max);
    return { page, limit, skip: (page - 1) * limit };
};

export const metaOf = (total, page, limit) => ({ total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const searchRe = (text) => (text ? new RegExp(escapeRegex(text.slice(0, 80)), 'i') : null);

export const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

/** A path/body id as an ObjectId, or a 400. Only 24-hex strings pass. */
export const oid = (v, label = 'id') => {
    if (!isId(v)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(v);
};

/**
 * An amount typed in rupees: a number or a plain decimal string with at most two decimals. Arrays, objects, exponents
 * ('1e3'), NaN and Infinity are refused. Stored as integer paise by the caller via `toPaise`.
 */
export const rupees = z.union([z.number(), z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, 'Enter an amount with at most two decimals')])
    .transform((v) => Number(v))
    .refine((n) => Number.isFinite(n) && n >= 0 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Enter an amount with at most two decimals');

export const toPaise = (r) => Math.round((r + Number.EPSILON) * 100);

export const normalised = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
