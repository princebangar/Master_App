import { logger } from '../../platform/logger/logger.js';
import { settings as defaultSettings } from '../settings/resolver.js';

/**
 * The platform ceiling on what a promo code may give away (Master > Promotions).
 *
 * TWO PROPERTIES THIS MUST HAVE, and the reason the arithmetic is not just Math.min:
 *
 * It only ever TIGHTENS. A code allowing fewer uses than the ceiling keeps its own number, so
 * raising the ceiling can never quietly make a live promo more generous than its author meant.
 *
 * And ZERO MEANS UNLIMITED in the coupon systems (`usageLimit: 0`, `perUserLimit: null`). A plain
 * Math.min reads unlimited as the smallest possible limit and caps every promo at nothing.
 * `tighten` is where that is handled, once.
 */

const PER_USER_KEY = 'promo.maxUsesPerUser';
const TOTAL_KEY = 'promo.maxUsesTotal';

/** A promo's own limit, where 0, null, undefined and garbage all mean "no limit". */
export const ownLimit = (v) => {
    const n = Number(v);
    return typeof v !== 'boolean' && Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The limit actually in force: the promo's own, the ceiling, or the smaller. null = still unlimited.
 */
export function tighten(own, ceiling) {
    const mine = ownLimit(own);
    const cap = ownLimit(ceiling);
    if (cap === null) return mine; // no ceiling: the code's own word stands
    if (mine === null) return cap; // an unlimited code: the ceiling becomes its limit
    return Math.min(mine, cap);
}

/** The ceilings for a module. Fails open (no ceiling) so a settings blip never changes who gets a discount. */
export async function resolvePromoCeiling({ vertical, settings = defaultSettings } = {}) {
    let rows;
    try {
        rows = await settings.getMany([PER_USER_KEY, TOTAL_KEY], { vertical: vertical || undefined });
    } catch (err) {
        logger.warn(`promoLimits: ceiling read failed, applying none: ${err.message}`);
        return { perUser: null, total: null, perUserLevel: null, totalLevel: null };
    }
    const perUserRow = rows[PER_USER_KEY];
    const totalRow = rows[TOTAL_KEY];
    return {
        perUser: perUserRow && !perUserRow.isDefault ? ownLimit(perUserRow.value) : null,
        total: totalRow && !totalRow.isDefault ? ownLimit(totalRow.value) : null,
        perUserLevel: perUserRow && !perUserRow.isDefault ? perUserRow.level : null,
        totalLevel: totalRow && !totalRow.isDefault ? totalRow.level : null,
    };
}

/** Both limits for one promo, already tightened: what redemption should ask for. */
export async function effectivePromoLimits({ vertical, ownPerUser, ownTotal, settings } = {}) {
    const ceiling = await resolvePromoCeiling({ vertical, settings });
    return { perUser: tighten(ownPerUser, ceiling.perUser), total: tighten(ownTotal, ceiling.total), ceiling };
}
