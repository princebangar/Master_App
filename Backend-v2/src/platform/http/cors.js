/**
 * Decides whether a browser Origin may call the API. Credentials are enabled, so a
 * wildcard-style rule is a real exposure: any page the rule matches can act as the
 * signed-in user.
 *
 * Allowed: exact entries from CORS_ALLOWED_ORIGINS, hosts ending in one of
 * CORS_ALLOWED_HOST_SUFFIXES, and localhost / 127.0.0.1 outside production.
 * No Origin header (mobile apps, curl, server-to-server) is always allowed; CORS
 * protects browsers only.
 *
 * The old rule allowed every *.vercel.app host with credentials, which lets anyone's
 * Vercel deployment call the API as the logged-in user. List the specific deployment
 * in CORS_ALLOWED_ORIGINS instead.
 */
export const createOriginCheck = ({ origins = [], hostSuffixes = [], isProd = false } = {}) => {
    const exact = new Set(origins);
    const suffixes = hostSuffixes.map((s) => s.toLowerCase());

    return (origin) => {
        if (!origin) return true;
        if (exact.has(origin)) return true;
        let host;
        try {
            host = new URL(origin).hostname.toLowerCase();
        } catch {
            return false;
        }
        if (!isProd && (host === 'localhost' || host === '127.0.0.1')) return true;
        return suffixes.some((s) => {
            const bare = s.replace(/^\./, '');
            return host === bare || host.endsWith(`.${bare}`);
        });
    };
};
