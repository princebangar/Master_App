/**
 * Constants & Helpers for Food Admin/Subadmin Permission Hierarchy
 */

export const ADMIN_LEVELS = {
  PLATFORM_SUPERADMIN: 'platform_superadmin',
  FOOD_SUPERADMIN: 'food_superadmin',
  TAXI_SUPERADMIN: 'taxi_superadmin',
  SUBADMIN: 'subadmin'
};

export const ADMIN_MODULES = {
  FOOD: 'food',
  TAXI: 'taxi',
  QUICK_COMMERCE: 'quickCommerce'
};

export const FOOD_PERMISSION_RESOURCES = [
  // Core Access
  'dashboard',
  'subadmins',
  'pos',
  
  // Operations
  'orders',
  'restaurants',
  'foods',
  'categories',
  'zones',
  'delivery',
  'customers',
  'support',
  'dining',
  
  // Finance & Reports
  'wallet',
  'payments',
  'reports',
  'promotions',
  'referrals',
  
  // Settings
  'fee_settings',
  'settings',
  'cms'
];

/**
 * The Taxi admin resources (server: core/identity/permissions.js TAXI_RESOURCES), each `<key>.read` or `<key>.write`.
 * Kept apart from the Food resources: the Admin Accounts form shows them as their own group with a View / Manage level.
 */
export const TAXI_PERMISSION_RESOURCES = [
  { key: 'taxi_dashboard', label: 'Dashboard', hint: 'Taxi dashboard and live numbers' },
  { key: 'taxi_rides', label: 'Trips & live map', hint: 'Trip requests, ongoing rides, live map, cancel / reassign' },
  { key: 'taxi_drivers', label: 'Drivers', hint: 'Join requests, approval, documents, ratings' },
  { key: 'taxi_users', label: 'Passengers', hint: 'Passenger list, status, wallet history' },
  { key: 'taxi_fleet', label: 'Owners & fleet', hint: 'Not available yet' },
  { key: 'taxi_pricing', label: 'Fares, vehicles & zones', hint: 'Vehicle types, fare rules, surge, zones, service locations' },
  { key: 'taxi_finance', label: 'Finance', hint: 'Earnings, driver wallets, withdrawals, refunds, wallet and tip settings' },
  { key: 'taxi_support', label: 'Support & chat', hint: 'Support tickets and chat' },
  { key: 'taxi_safety', label: 'SOS & safety', hint: 'Live SOS alerts and safety settings' },
  { key: 'taxi_promotions', label: 'Promo codes & referrals', hint: 'Promo codes, referral settings' },
  { key: 'taxi_reports', label: 'Reports', hint: 'Report downloads' },
  { key: 'taxi_settings', label: 'Settings', hint: 'General, ride, map and Firebase settings' },
  { key: 'taxi_cms', label: 'Content & notifications', hint: 'Landing pages, onboarding screens, languages, broadcast' },
];

export const isTaxiResource = (resource) => String(resource || '').startsWith('taxi_');

/** `{ taxi_rides: 'read' | 'write' }` from a permission list such as ['taxi_rides.read', 'taxi_pricing.write']. */
export function taxiLevelsFrom(permissions = []) {
  const out = {};
  for (const p of Array.isArray(permissions) ? permissions : []) {
    const { resource, action } = parsePermissionKey(String(p));
    if (!isTaxiResource(resource)) continue;
    if (action === 'write') out[resource] = 'write';
    else if (action === 'read' && out[resource] !== 'write') out[resource] = 'read';
  }
  return out;
}

/** The permission strings for chosen levels (write also carries read, like the Food form does). */
export const taxiPermissionsFrom = (levels = {}) =>
  Object.entries(levels).flatMap(([r, lvl]) =>
    lvl === 'write' ? [`${r}.write`, `${r}.read`] : lvl === 'read' ? [`${r}.read`] : [],
  );

/**
 * What the signed-in admin may hand out for one Taxi resource: 'write', 'read' or 'none'. A platform super admin may give
 * everything; a sub-admin only what they hold themselves; a Food super admin nothing (Taxi is not theirs).
 */
export function taxiGrantLevel(profile, resource) {
  if (!profile) return 'none';
  const level = resolveAdminLevel(profile);
  if (level === ADMIN_LEVELS.PLATFORM_SUPERADMIN) return 'write';
  if (level !== ADMIN_LEVELS.SUBADMIN) return 'none';
  const levels = taxiLevelsFrom(profile.permissions);
  return levels[resource] || 'none';
}

/** The panels an account gets, worked out the way the server does (core/identity/permissions.js servicesAccessOf). */
export function servicesOfAccount(adminLevel, permissions = []) {
  if (adminLevel === ADMIN_LEVELS.PLATFORM_SUPERADMIN) return ['food', 'taxi'];
  if (adminLevel === ADMIN_LEVELS.FOOD_SUPERADMIN) return ['food'];
  if (adminLevel === ADMIN_LEVELS.TAXI_SUPERADMIN) return ['taxi'];
  const list = Array.isArray(permissions) ? permissions : [];
  const taxi = list.some((p) => isTaxiResource(parsePermissionKey(String(p)).resource));
  const food = list.length === 0 || list.some((p) => p === '*' || !isTaxiResource(parsePermissionKey(String(p)).resource));
  return [...(food ? ['food'] : []), ...(taxi ? ['taxi'] : [])];
}

export function buildPermissionKey(resource, action) {
  if (resource === '*' || action === '*') return '*';
  return `${resource}.${action}`;
}

export function parsePermissionKey(key) {
  if (key === '*') return { resource: '*', action: '*' };
  const parts = key.split('.');
  return { resource: parts[0] || '', action: parts[1] || '' };
}

export function expandLegacyPermissions(permissions = []) {
  if (!Array.isArray(permissions)) return [];
  const result = [];
  for (const p of permissions) {
    if (p === 'subadmins.manage') {
      result.push('subadmins.write', 'subadmins.read');
    } else {
      result.push(p);
    }
  }
  return [...new Set(result)];
}

export function resolveAdminLevel(profile) {
  if (!profile) return ADMIN_LEVELS.SUBADMIN;
  
  // If an explicit non-default adminLevel is set, use it.
  if (profile.adminLevel && profile.adminLevel !== ADMIN_LEVELS.SUBADMIN) {
    return profile.adminLevel;
  }

  // Fallback / legacy check
  if (profile.role === 'ADMIN') {
    if (profile.admin_type === 'superadmin') {
      if (profile.servicesAccess?.includes('food') && profile.servicesAccess?.length === 1) {
        return ADMIN_LEVELS.FOOD_SUPERADMIN;
      }
      return ADMIN_LEVELS.PLATFORM_SUPERADMIN;
    }
    
    // Legacy migration: If they have no parentAdminId, treat them as PLATFORM_SUPERADMIN.
    // Prior to the hierarchy feature, all admins were superadmins.
    if (!profile.parentAdminId) {
      return ADMIN_LEVELS.PLATFORM_SUPERADMIN;
    }
  }
  return ADMIN_LEVELS.SUBADMIN;
}

export function isPlatformSuperAdmin(profile) {
  return resolveAdminLevel(profile) === ADMIN_LEVELS.PLATFORM_SUPERADMIN;
}

export function isFoodSuperAdminLike(profile) {
  const level = resolveAdminLevel(profile);
  return level === ADMIN_LEVELS.PLATFORM_SUPERADMIN || 
         (level === ADMIN_LEVELS.FOOD_SUPERADMIN && profile.module === ADMIN_MODULES.FOOD);
}

export function hasFoodAdminPermission(profile, resource, action = '') {
  if (!profile) return false;
  if (isFoodSuperAdminLike(profile)) return true;

  const permissions = expandLegacyPermissions(profile.permissions || []);
  if (permissions.includes('*')) return true;

  if (!action) {
    return permissions.some(p => parsePermissionKey(p).resource === resource);
  }

  const keysToCheck = [buildPermissionKey(resource, action)];
  if (action === 'read') {
    keysToCheck.push(buildPermissionKey(resource, 'write'));
  }

  return keysToCheck.some(key => permissions.includes(key));
}

export const canReadFood = (profile, resource) => hasFoodAdminPermission(profile, resource, 'read');
export const canWriteFood = (profile, resource) => hasFoodAdminPermission(profile, resource, 'write');

export function getCreatableAdminTypes(profile) {
  if (!profile) return [];
  const level = resolveAdminLevel(profile);
  if (level === ADMIN_LEVELS.PLATFORM_SUPERADMIN) {
    return [
      { value: 'subadmin', label: 'Subadmin' },
      { value: 'food_superadmin', label: 'Food Superadmin' },
      { value: 'taxi_superadmin', label: 'Taxi Superadmin' }
    ];
  }
  if (level === ADMIN_LEVELS.FOOD_SUPERADMIN) {
    return [
      { value: 'subadmin', label: 'Subadmin' }
    ];
  }
  if (level === ADMIN_LEVELS.SUBADMIN && hasFoodAdminPermission(profile, 'subadmins', 'write')) {
    return [
      { value: 'subadmin', label: 'Subadmin' }
    ];
  }
  return [];
}

// Map specific frontend paths to their corresponding resource keys
export const PATH_RESOURCE_RULES = {
  '/admin/food': 'dashboard',
  '/admin/food/point-of-sale': 'pos',
  '/admin/food/status-monitor': 'dashboard',
  
  '/admin/food/food-approval': 'foods',
  '/admin/food/store-99': 'foods',
  '/admin/food/combos': 'foods',
  '/admin/food/foods': 'foods',
  '/admin/food/price-adjustment': 'foods',
  '/admin/food/addons': 'foods',
  '/admin/food/categories': 'categories',
  
  '/admin/food/zone-setup': 'zones',
  '/admin/food/restaurants': 'restaurants',
  '/admin/food/restaurants/joining-request': 'restaurants',
  '/admin/food/restaurants/sign-up-documents': 'restaurants',
  '/admin/food/outlets': 'restaurants',
  '/admin/food/restaurants/commission': 'restaurants',
  '/admin/food/restaurants/commission-schedules': 'restaurants',
  '/admin/food/restaurants/reviews': 'restaurants',
  '/admin/food/restaurants/complaints': 'restaurants',
  
  '/admin/food/orders/all': 'orders',
  '/admin/food/orders/scheduled': 'orders',
  '/admin/food/orders/pending': 'orders',
  '/admin/food/orders/accepted': 'orders',
  '/admin/food/orders/processing': 'orders',
  '/admin/food/orders/food-on-the-way': 'orders',
  '/admin/food/orders/delivered': 'orders',
  '/admin/food/orders/canceled': 'orders',
  '/admin/food/orders/restaurant-cancelled': 'orders',
  '/admin/food/orders/payment-failed': 'orders',
  '/admin/food/orders/refunded': 'orders',
  '/admin/food/orders/offline-payments': 'orders',
  '/admin/food/order-detect-delivery': 'delivery',
  '/admin/food/order-refunds/new': 'orders',
  
  '/admin/food/coupons': 'promotions',
  '/admin/food/referral-settings': 'referrals',
  
  '/admin/food/customers': 'customers',
  '/admin/food/support-tickets': 'support',
  
  '/admin/food/delivery-cash-limit': 'delivery',
  '/admin/food/fee-settings': 'fee_settings',
  '/admin/food/packaging-charges': 'fee_settings',
  '/admin/food/map-settings': 'settings',
  '/admin/food/cash-limit-settlement': 'delivery',
  '/admin/food/payment-monitor': 'payments',
  '/admin/food/delivery-withdrawal': 'wallet',
  '/admin/food/delivery-boy-wallet': 'wallet',
  '/admin/food/delivery-emergency-help': 'delivery',
  '/admin/food/delivery-partners/order-help': 'delivery',
  '/admin/food/delivery-support-tickets': 'support',
  '/admin/food/delivery-partners': 'delivery',
  '/admin/food/delivery-partners/add': 'delivery',
  '/admin/food/delivery-partners/join-request': 'delivery',
  '/admin/food/delivery-partners/reviews': 'delivery',
  '/admin/food/delivery-partners/bonus': 'delivery',
  '/admin/food/delivery-partners/earning-addons': 'delivery',
  '/admin/food/delivery-partners/earnings': 'delivery',
  
  '/admin/food/contact-messages': 'support',
  '/admin/food/safety-emergency-reports': 'support',
  
  '/admin/food/transaction-report': 'reports',
  '/admin/food/order-report/regular': 'reports',
  '/admin/food/tax-report': 'reports',
  '/admin/food/restaurant-report': 'reports',
  '/admin/food/customer-report/feedback-experience': 'reports',
  
  '/admin/food/restaurant-withdraws': 'wallet',
  
  '/admin/food/hero-banner-management': 'cms',
  '/admin/food/promotional-banner': 'cms',
  '/admin/food/banners': 'cms',
  
  '/admin/food/dining-management': 'dining',
  '/admin/food/dining-list': 'dining',
  
  '/admin/food/broadcast-notification': 'cms',
  '/admin/food/business-setup': 'settings',
  
  '/admin/food/pages-social-media/about': 'cms',
  '/admin/food/pages-social-media/terms': 'cms',
  '/admin/food/pages-social-media/privacy': 'cms',
  '/admin/food/pages-social-media/refund': 'cms',
  '/admin/food/pages-social-media/shipping': 'cms',
  '/admin/food/pages-social-media/cancellation': 'cms',
  '/admin/food/pages-social-media/help-support': 'cms',

  '/admin/food/management/admins': 'subadmins',
  '/admin/food/management/admins/create': 'subadmins'
};

export function getRouteResource(pathname) {
  const cleanPath = pathname.replace(/\/edit\/[^/]+/, '').replace(/\/view\/[^/]+/, '');
  
  // Exact match
  if (PATH_RESOURCE_RULES[cleanPath]) {
    return PATH_RESOURCE_RULES[cleanPath];
  }
  
  // Prefix match
  for (const [route, resource] of Object.entries(PATH_RESOURCE_RULES)) {
    if (cleanPath.startsWith(route)) {
      return resource;
    }
  }
  return null;
}

export function filterFoodSidebarMenu(menu = [], profile) {
  if (!profile) return [];
  if (isFoodSuperAdminLike(profile)) return menu;

  return menu
    .map(item => {
      if (item.type === 'section') {
        const filteredItems = item.items.filter(subItem => {
          const resource = subItem.resource || getRouteResource(subItem.path);
          if (!resource) return true; // Keep items without resource limits
          return canReadFood(profile, resource);
        });

        if (filteredItems.length === 0) return null;
        return { ...item, items: filteredItems };
      }

      const resource = item.resource || getRouteResource(item.path);
      if (!resource) return item;
      return canReadFood(profile, resource) ? item : null;
    })
    .filter(Boolean);
}

export const parentCanAssignRead = (parentProfile, resource) => {
  return isFoodSuperAdminLike(parentProfile) || hasFoodAdminPermission(parentProfile, resource, 'read');
};

export const parentCanAssignWrite = (parentProfile, resource) => {
  return isFoodSuperAdminLike(parentProfile) || hasFoodAdminPermission(parentProfile, resource, 'write');
};

export function normalizeFoodAdminProfile(profile) {
  if (!profile) return null;
  return {
    id: profile._id || profile.id,
    name: profile.name || '',
    email: profile.email || '',
    role: profile.role || 'ADMIN',
    adminLevel: resolveAdminLevel(profile),
    module: profile.module || 'food',
    permissions: profile.permissions || [],
    food_zone_ids: profile.food_zone_ids || [],
    servicesAccess: profile.servicesAccess || []
  };
}
