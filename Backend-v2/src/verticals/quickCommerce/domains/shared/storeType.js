import { ApiError } from '../../../../platform/errors/ApiError.js';

/**
 * What kind of shop a Quick Commerce store is. Types differ in what the store sells, not in what it must prove at onboarding. Pure, so the admin
 * panel, the partner sign-up and the order path all get the same answer.
 */
export const STORE_TYPES = Object.freeze(['grocery', 'kirana', 'supermarket', 'pet', 'electronics', 'stationery', 'general']);
export const DEFAULT_STORE_TYPE = 'grocery';

/** Store types that sell food items, so the food-only documents (FSSAI) are asked of them. Same list as the partner app's sign-up. */
export const FOOD_STORE_TYPES = Object.freeze(['grocery', 'kirana', 'supermarket']);
export const sellsFood = (type) => FOOD_STORE_TYPES.includes(String(type || DEFAULT_STORE_TYPE));

export const STORE_TYPE_LABELS = Object.freeze({
    grocery: 'Grocery', kirana: 'Kirana', supermarket: 'Supermarket', pet: 'Pet Supplies', electronics: 'Electronics',
    stationery: 'Stationery', general: 'General Store',
});

/** undefined when nothing was sent, so a partial update leaves it alone. */
export const normalizeStoreTypeInput = (value) => {
    if (value === undefined) return undefined;
    const raw = String(value ?? '').trim().toLowerCase();
    if (!raw) return DEFAULT_STORE_TYPE;
    if (!STORE_TYPES.includes(raw)) throw ApiError.badRequest(`Store type must be one of: ${STORE_TYPES.join(', ')}`);
    return raw;
};
