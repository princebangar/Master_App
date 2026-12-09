/**
 * Ad-blocker-safe path aliases.
 *
 * uBlock Origin and friends match words like "banner", "addon" and "promo" in a request
 * URL and abort the XHR, so the admin screen renders empty with no error. Clients call
 * the neutral alias; this rewrites it back to the real path before routing, so the real
 * routes and old client bundles both keep working.
 *
 * Differences from the old implementation, both bug fixes:
 *   - only the path is rewritten, never the query string (a search for "deals" used to be
 *     answered as a search for "offers");
 *   - an alias only matches a whole path segment, so "/my-deals-history" is not
 *     rewritten by the "/deals" rule.
 */
export const createPathAliases = (aliases) => {
    const rules = aliases.map(([alias, real]) => [alias.replace(/^\/+|\/+$/g, ''), real.replace(/^\/+|\/+$/g, '')]);

    const rewritePath = (path) => path.split('/').map((seg) => {
        for (const [alias, real] of rules) if (seg === alias) return real;
        return seg;
    }).join('/');

    const middleware = (req, _res, next) => {
        const q = req.url.indexOf('?');
        const path = q === -1 ? req.url : req.url.slice(0, q);
        const search = q === -1 ? '' : req.url.slice(q);
        req.url = rewritePath(path) + search;
        next();
    };
    middleware.rewritePath = rewritePath;
    return middleware;
};
