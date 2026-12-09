/**
 * Admin permissions. A permission is `<resource>.<read|write>` (write implies read) or `*` for everything.
 * The resource names are the ones the admin panel already uses to hide its menu entries.
 */
export const FOOD_RESOURCES = Object.freeze([
    'dashboard', 'subadmins', 'pos', 'orders', 'restaurants', 'foods', 'categories', 'zones', 'delivery', 'customers',
    'support', 'dining', 'wallet', 'reports', 'promotions', 'referrals', 'fee_settings', 'settings', 'cms', 'payments',
]);

/** Taxi admin resources, all prefixed `taxi_` so a food admin never matches one and a taxi admin never matches a food one. */
export const TAXI_RESOURCES = Object.freeze([
    'taxi_dashboard', 'taxi_rides', 'taxi_drivers', 'taxi_users', 'taxi_fleet', 'taxi_pricing', 'taxi_finance',
    'taxi_support', 'taxi_safety', 'taxi_promotions', 'taxi_reports', 'taxi_settings', 'taxi_cms',
]);

/** Home-services admin resources, all prefixed `sv_`. Platform and food super admins reach them like quick commerce; a taxi super admin does not. */
export const SV_RESOURCES = Object.freeze(['sv_catalog', 'sv_zones', 'sv_workers', 'sv_bookings', 'sv_finance', 'sv_settings', 'sv_customers', 'sv_reports', 'sv_support']);

export const RESOURCES = Object.freeze([...FOOD_RESOURCES, ...TAXI_RESOURCES, ...SV_RESOURCES]);

export const ADMIN_LEVELS = Object.freeze({ PLATFORM: 'platform_superadmin', FOOD: 'food_superadmin', TAXI: 'taxi_superadmin', SUB: 'subadmin' });

const isTaxiResource = (resource) => String(resource).startsWith('taxi_');

/**
 * Platform and food super admins run the platform / food side; a taxi super admin runs taxi only. "Super" in the
 * account-management and secrets sense (`needSuper`, zone scope) stays platform + food: a taxi super admin must not
 * reach food account management or food payment settings.
 */
export const isSuperLevel = (level) => level === ADMIN_LEVELS.PLATFORM || level === ADMIN_LEVELS.FOOD;

const SERVICES = Object.freeze(['food', 'taxi', 'quickCommerce', 'serviceProvider']);

/** The panels (services) the sidebar may show this admin, from their level and permissions. Taxi is only for taxi admins. */
export const servicesAccessOf = (admin) => {
    if (!admin) return [];
    if (admin.adminLevel === ADMIN_LEVELS.PLATFORM) return [...SERVICES];
    if (admin.adminLevel === ADMIN_LEVELS.FOOD) return SERVICES.filter((s) => s !== 'taxi');
    if (admin.adminLevel === ADMIN_LEVELS.TAXI) return ['taxi'];
    const perms = Array.isArray(admin.permissions) ? admin.permissions : [];
    const taxi = perms.some((p) => String(p).startsWith('taxi_'));
    const services = perms.some((p) => String(p).startsWith('sv_'));
    const food = perms.length === 0 || perms.some((p) => p === '*' || !(String(p).startsWith('taxi_') || String(p).startsWith('sv_')));
    return [...(food ? ['food'] : []), ...(taxi ? ['taxi'] : []), ...(services ? ['serviceProvider'] : [])];
};

const VALID = new Set(['*', ...RESOURCES.flatMap((r) => [`${r}.read`, `${r}.write`])]);

/** Unknown, duplicate or malformed entries are dropped; `*` is only kept when `allowAll` (super admins). */
export const normalizePermissions = (list, { allowAll = false } = {}) => {
    const out = new Set();
    for (const p of Array.isArray(list) ? list : []) {
        const key = typeof p === 'string' ? p.trim() : '';
        if (!VALID.has(key)) continue;
        if (key === '*' && !allowAll) continue;
        out.add(key);
    }
    return [...out];
};

/** Does this admin (a plain object with adminLevel + permissions) have `<resource>.<action>`? */
export const can = (admin, resource, action = 'read') => {
    if (!admin) return false;
    if (admin.adminLevel === ADMIN_LEVELS.PLATFORM) return true;
    if (admin.adminLevel === ADMIN_LEVELS.FOOD) return !isTaxiResource(resource);
    if (admin.adminLevel === ADMIN_LEVELS.TAXI) return isTaxiResource(resource);
    const perms = Array.isArray(admin.permissions) ? admin.permissions : [];
    if (perms.includes('*')) return !isTaxiResource(resource); // `*` is the food wildcard; taxi permissions are always listed
    if (perms.includes(`${resource}.write`)) return true;
    return action === 'read' && perms.includes(`${resource}.read`);
};
