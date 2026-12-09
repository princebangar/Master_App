import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../../platform/errors/ApiError.js';

/**
 * Small helpers every admin route uses, so the rules live in one place:
 *   - input is validated with zod and a failure is a 400 naming the first problem;
 *   - a query-string or body value is only ever used as a STRING / NUMBER / ObjectId after checking, never spliced
 *     into a Mongo filter as an object (that is how `?status[$ne]=x` or `{"$gt": ""}` injections work);
 *   - page size is bounded;
 *   - search text is regex-escaped.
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

/** A query value as a trimmed string (arrays, objects and everything else are "not given"). */
export const qs = (query, key, max = 120) => {
    const v = query?.[key];
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

export const qBool = (query, key) => {
    const v = qs(query, key, 10).toLowerCase();
    if (['true', '1', 'yes'].includes(v)) return true;
    if (['false', '0', 'no'].includes(v)) return false;
    return undefined;
};

/** page / limit, bounded: page 1..1_000_000, limit 1..max (default `def`). Garbage falls back to the defaults. */
export const pageOf = (query, { def = 20, max = 100 } = {}) => {
    const n = (k, fb) => { const v = Number.parseInt(qs(query, k, 12), 10); return Number.isFinite(v) ? v : fb; };
    const page = Math.min(Math.max(n('page', 1), 1), 1_000_000);
    const limit = Math.min(Math.max(n('limit', def), 1), max);
    return { page, limit, skip: (page - 1) * limit };
};

export const metaOf = (total, page, limit) => ({ total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });

export const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const searchRe = (text) => (text ? new RegExp(escapeRegex(text.slice(0, 80)), 'i') : null);

export const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

/** A path/body id as an ObjectId, or a 400/404. Only 24-hex strings pass: no numbers, objects or short ids. */
export const oid = (v, label = 'id') => {
    if (!isId(v)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(v);
};

export const oidOrNull = (v) => (isId(v) ? new mongoose.Types.ObjectId(v) : null);

/** Whole-day date range from `startDate` / `endDate` (YYYY-MM-DD or ISO) query values; invalid dates are ignored. */
export const dateRange = (query, from = 'startDate', to = 'endDate') => {
    const out = {};
    const a = new Date(qs(query, from, 40));
    const b = new Date(qs(query, to, 40));
    if (!Number.isNaN(a.getTime())) out.$gte = a;
    if (!Number.isNaN(b.getTime())) { if (/^\d{4}-\d{2}-\d{2}$/.test(qs(query, to, 40))) b.setUTCHours(23, 59, 59, 999); out.$lte = b; }
    return Object.keys(out).length ? out : null;
};

/** Pick only the listed keys that are present. */
export const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));

/** Rupees (any number) to integer paise; refuses NaN, negative and absurd values. */
export const rupeesToPaise = (rupees, { max = 10_000_000 } = {}) => {
    const n = Number(rupees);
    if (!Number.isFinite(n) || n <= 0 || n > max) throw ApiError.badRequest('Enter a valid amount');
    const paise = Math.round((n + Number.EPSILON) * 100);
    if (!Number.isSafeInteger(paise) || paise <= 0) throw ApiError.badRequest('Enter a valid amount');
    return paise;
};

/**
 * An amount of money typed in rupees: a number or a plain decimal string with at most two decimals. Arrays, objects,
 * exponents ('1e3'), NaN and Infinity are refused (z.coerce.number would turn [100] into 100 and '1e3' into 1000).
 */
export const moneyInput = z.union([z.number(), z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, 'Enter an amount with at most two decimals')])
    .transform((v) => Number(v))
    .refine((n) => Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Enter an amount with at most two decimals');

/** One CSV cell. A value a spreadsheet would run as a formula (=, +, -, @, tab, CR) is defused with a leading quote. */
export const csvCell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

