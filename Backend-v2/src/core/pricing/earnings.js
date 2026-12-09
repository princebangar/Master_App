import { logger } from '../../platform/logger/logger.js';
import { settings as defaultSettings } from '../settings/resolver.js';
import { normalizeFormula } from './delivery.js';

/**
 * What a rider is paid, read from Master > Delivery earnings under the one precedence the
 * platform uses (zone > vertical > global), with the module's own rows as the fallback.
 *
 * THE RULE THAT MAKES IT SAFE: an ADMINISTERED value (a table somebody saved, at any level)
 * wins. When nobody has saved one, the module keeps reading its own rows exactly as before.
 * So the day this ships nothing changes; from then on Master is the control, and every answer
 * says which level it came from.
 *
 * A settings read that fails must never be the reason an order cannot be priced: every function
 * here falls back instead of throwing.
 */

const SLAB_KEY = 'earnings.distanceSlabs';
const INCENTIVE_KEY = 'earnings.incentive';
const FORMULA_KEY = 'earnings.formula';

const num = (v, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
};

/** The module's own rows, in the shape the engine stores. */
export const fromLegacyRows = (rows) =>
    (Array.isArray(rows) ? rows : []).map((r) => ({
        distanceRuleId: r?._id ? String(r._id) : null,
        name: String(r?.name || '').trim(),
        minDistance: num(r?.minDistance, 0),
        maxDistance: r?.maxDistance == null ? null : num(r.maxDistance, null),
        userDeliveryFee: num(r?.userDeliveryFee, 0),
        commissionPerKm: num(r?.commissionPerKm, 0),
        basePayout: num(r?.basePayout, 0),
    }));

const scopeOf = ({ vertical, zoneId }) => ({ vertical: vertical || undefined, zoneId: zoneId ? String(zoneId) : undefined });

/**
 * The earning table for a vertical.
 * @param {Function} [loadLegacy] async () => the module's own rows, used when nothing is set in Master
 * @returns {Promise<{slabs: Array, source: string, level: string|null}>}
 */
export async function resolveEarningSlabs({ vertical, zoneId, loadLegacy, settings = defaultSettings } = {}) {
    let row = null;
    try {
        row = await settings.get(SLAB_KEY, scopeOf({ vertical, zoneId }));
    } catch (err) {
        logger.warn(`earnings: settings read failed, using the module's own table: ${err.message}`);
    }
    if (row && !row.isDefault && Array.isArray(row.value) && row.value.length) {
        return { slabs: row.value, source: row.source, level: row.level };
    }

    let legacy = [];
    if (typeof loadLegacy === 'function') {
        try {
            legacy = fromLegacyRows(await loadLegacy());
        } catch (err) {
            logger.error(`earnings: could not read the module's own table: ${err.message}`);
        }
    }
    return {
        slabs: legacy,
        source: legacy.length ? 'Module table (not yet set in Master)' : 'No table configured',
        level: legacy.length ? 'legacy' : null,
    };
}

/**
 * The incentive rule for a vertical. No rule anywhere is "no incentive" (not an error, and not a
 * free payout).
 */
export async function resolveIncentive({ vertical, zoneId, legacy = null, settings = defaultSettings } = {}) {
    let row = null;
    try {
        row = await settings.get(INCENTIVE_KEY, scopeOf({ vertical, zoneId }));
    } catch (err) {
        logger.warn(`earnings: incentive read failed, using the module's own rule: ${err.message}`);
    }
    const shape = (v, source, level) => ({
        isEnabled: v?.isEnabled === true,
        minOrderAmount: Math.max(0, num(v?.minOrderAmount, 0)),
        incentivePercent: Math.min(100, Math.max(0, num(v?.incentivePercent, 0))),
        source,
        level,
    });
    if (row && !row.isDefault && row.value && typeof row.value === 'object') return shape(row.value, row.source, row.level);
    if (legacy && typeof legacy === 'object') return shape(legacy, 'Module rule (not yet set in Master)', 'legacy');
    return shape(null, 'No incentive configured', null);
}

/**
 * The delivery formula in force for a module (and zone), or null when none is saved at any
 * level, in which case the caller keeps its old table.
 */
export async function resolveDeliveryFormula({ vertical, zoneId, settings = defaultSettings } = {}) {
    try {
        const row = await settings.get(FORMULA_KEY, scopeOf({ vertical, zoneId }));
        if (!row || row.isDefault || !row.value) return null;
        return { formula: normalizeFormula(row.value), source: row.source, level: row.level };
    } catch (err) {
        logger.warn(`earnings: formula read failed, using the module's own table: ${err.message}`);
        return null;
    }
}
