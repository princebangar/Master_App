import { ApiError } from '../../../../platform/errors/ApiError.js';
import { STORE_TYPES } from './storeType.js';

/**
 * Narrowing an admin list to one kind of store. The panel sends `storeType=quick` on every read (every Quick Commerce store: no narrowing); a
 * screen may ask for one type, e.g. `storeType=kirana`.
 *
 * An unknown value is REFUSED, not ignored: ignoring it would answer "every store" to a request for one type, which is the very leak this
 * exists to prevent, and it would look like the filter working.
 */

/** "quick": every Quick Commerce store (no narrowing). */
export const QUICK_SCOPE = 'quick';

export const normalizeStoreTypeFilter = (value) => {
    if (value === undefined || value === null) return null;
    const raw = String(value).trim().toLowerCase();
    if (!raw || raw === 'all' || raw === QUICK_SCOPE) return null;
    if (!STORE_TYPES.includes(raw)) throw ApiError.badRequest(`Unknown store type: ${String(value).slice(0, 40)}`);
    return raw;
};

/** The Mongo condition on a store's storeType for a scope, or null for none. */
export const storeTypeCondition = (value) => normalizeStoreTypeFilter(value);

/**
 * The stores of one type, for scoping lists that hang off a store (products, orders). Ids, not a sub-query. An EMPTY result means "no shops of
 * that type", which must narrow the list to nothing (callers must not read `[]` as "no filter"). null = no narrowing.
 */
export const sellerIdsOfStoreType = async (StoreModel, storeType) => {
    const condition = storeTypeCondition(storeType);
    if (!condition) return null;
    return (await StoreModel.find({ storeType: condition }).select('_id').lean()).map((r) => r._id);
};

/** Apply the scope to a Mongo filter keyed on a store reference. Mutates and returns `filter`; narrows to nothing when no store matches. */
export const applySellerScope = (filter, sellerIds, field = 'restaurantId') => {
    if (sellerIds === null) return filter;
    const inScope = new Set(sellerIds.map((id) => String(id)));
    const existing = filter[field];
    if (existing === undefined || existing === null) { filter[field] = { $in: sellerIds }; return filter; }
    // A specific store: kept only if it is in scope, otherwise nothing (never the wider list).
    if (typeof existing === 'string' || typeof existing?.toHexString === 'function') {
        filter[field] = inScope.has(String(existing)) ? existing : { $in: [] };
        return filter;
    }
    // Another filter already restricted the stores (the zone filter does): intersect rather than replace.
    if (Array.isArray(existing.$in)) { filter[field] = { $in: existing.$in.filter((id) => inScope.has(String(id))) }; return filter; }
    filter[field] = { $in: sellerIds };
    return filter;
};
