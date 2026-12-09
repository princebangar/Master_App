import { settings as defaultSettings } from '../settings/resolver.js';
import { BULK_KEY, BULK_DEFAULTS, normalizeBulkSetting } from './bulkSetting.js';

/**
 * The bulk setting that applies to one order: store override > zone > vertical > global. Anything unset, unreadable or invalid
 * means "bulk is off", so a broken setting can never block a normal order.
 */
export const resolveBulkSetting = async ({ settings = defaultSettings, vertical, zoneId, restaurantId } = {}) => {
    try {
        const r = await settings.get(BULK_KEY, {
            vertical,
            zoneId: zoneId ? String(zoneId) : undefined,
            partnerId: restaurantId ? String(restaurantId) : undefined,
        });
        if (!r?.value || typeof r.value !== 'object') return { ...BULK_DEFAULTS, allowedVehicleTypes: [] };
        return normalizeBulkSetting(r.value);
    } catch {
        return { ...BULK_DEFAULTS, allowedVehicleTypes: [] };
    }
};
