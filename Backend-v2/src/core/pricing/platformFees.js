import { logger } from '../../platform/logger/logger.js';
import { settings as defaultSettings } from '../settings/resolver.js';

/**
 * The platform fee on an order and the GST on it, set once in Master > Platform Fee & GST.
 *
 * Food and quick commerce each kept their own platform fee, so the two could disagree without
 * anyone deciding they should. When Master has a value (for every service, or for one) it is
 * what that service's checkout charges; unset keeps the service's own, so nothing changes until
 * an admin saves one. A zone's own value beats the service's.
 *
 * Taxi's platform fee is a different thing (a percentage or flat amount on each vehicle's price
 * row) and stays with taxi.
 */

const FEE_KEY = 'fees.platformFee';
const GST_KEY = 'fees.platformFeeGstRate';

/** A usable non-negative number, else null ("not set"). Null, '' and negatives are not values. */
const num = (v) => {
    const n = Number(v);
    return v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(n) && n >= 0 ? n : null;
};

/** Master's values for one service; null where not set. Fails open to "not set". */
export async function resolveMasterFees(vertical, zoneId, settings = defaultSettings) {
    try {
        const rows = await settings.getMany([FEE_KEY, GST_KEY], {
            vertical: vertical || undefined,
            zoneId: zoneId ? String(zoneId) : undefined,
        });
        const pick = (key) => (rows[key] && !rows[key].isDefault ? num(rows[key].value) : null);
        return { platformFee: pick(FEE_KEY), platformFeeGstRate: pick(GST_KEY) };
    } catch (err) {
        logger.warn(`platformFees: Master read failed for ${vertical}, using the service's own: ${err.message}`);
        return { platformFee: null, platformFeeGstRate: null };
    }
}

/**
 * A service's fee settings with Master's values in place. Returns the same object shape the
 * checkout already reads, so a call site changes only where the settings come from.
 */
export async function withMasterFees(vertical, serviceSettings, { zoneId, settings } = {}) {
    const master = await resolveMasterFees(vertical, zoneId, settings);
    if (master.platformFee === null && master.platformFeeGstRate === null) return serviceSettings;
    const out = { ...(serviceSettings || {}) };
    if (master.platformFee !== null) out.platformFee = master.platformFee;
    if (master.platformFeeGstRate !== null) out.platformFeeGstRate = master.platformFeeGstRate;
    return out;
}
