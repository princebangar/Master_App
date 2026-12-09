import mongoSanitize from 'mongo-sanitize';
import xssClean from 'xss-clean';

/**
 * Request sanitising: NoSQL operator stripping for everything, plus two rules that
 * belong to specific modules and are declared by them (see defineModule `http`), not
 * hardcoded here:
 *
 *   stripNullPrefixes - paths under which explicit nulls are removed. Global stripping
 *     was wrong: other modules use null to mean "clear this field", and deleting it
 *     before the controller ran turned those saves into silent no-ops.
 *   xssExempt         - path patterns skipped by xss-clean, because their body is HTML
 *     by design (CMS pages). Escaping it showed visible tags and compounded on every
 *     re-save.
 */
const stripNullsDeep = (value) => {
    if (Array.isArray(value)) return value.map(stripNullsDeep);
    if (value && typeof value === 'object') {
        const next = {};
        for (const [k, v] of Object.entries(value)) {
            if (v === null) continue;
            next[k] = stripNullsDeep(v);
        }
        return next;
    }
    return value;
};

export const createSanitizer = ({ stripNullPrefixes = [], xssExempt = [] } = {}) => {
    const needsNullStrip = (p) => stripNullPrefixes.some((x) => p === x || p.startsWith(`${x}/`));
    const xss = xssClean();

    const nosql = (req, _res, next) => {
        req.body = mongoSanitize(req.body);
        req.query = mongoSanitize(req.query);
        req.params = mongoSanitize(req.params);
        if (needsNullStrip(req.path)) {
            req.body = stripNullsDeep(req.body);
            req.query = stripNullsDeep(req.query);
            req.params = stripNullsDeep(req.params);
        }
        next();
    };

    const xssGuard = (req, res, next) =>
        xssExempt.some((re) => re.test(req.path)) ? next() : xss(req, res, next);

    return [nosql, xssGuard];
};

export { stripNullsDeep };
