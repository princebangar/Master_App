import { LandingSettings } from '../../../../core/content/cms.models.js';

/**
 * The 99 Store ("value shelf"): a shelf of dishes at a special price. The ADMIN decides the shelf (its name, banner, whether it is open) and the price
 * ceiling (never hardcoded: Rs 49, 79, 99 or anything); each RESTAURANT decides which of its dishes go on it and at what special price.
 *
 * A dish is on the shelf when `showIn99Store` is true (the restaurant's switch, or an admin's curation) and the admin has not excluded it. Its shelf
 * price is its own `store99Price`; a dish without one (curated by an admin before special prices existed) is on the shelf at its normal price while that
 * is within the ceiling. The ceiling is applied when READ, so a price that rises above it drops the dish off the shelf on its own.
 * An order line is charged the special price only when the customer asks for it from the shelf (`store99: true`), never otherwise.
 */
export const DEFAULT_STORE99 = Object.freeze({ maxPrice: 99, active: true, name: '99 Store', banner: '', description: '' });

export const readStore99 = async (Landing = LandingSettings) => {
    const d = await Landing.findById('landing').select('ninetyNineStoreMaxPrice ninetyNineStoreName ninetyNineStoreBanner ninetyNineStoreDescription ninetyNineStoreActive').lean();
    return {
        maxPrice: Number(d?.ninetyNineStoreMaxPrice) || DEFAULT_STORE99.maxPrice,
        active: d?.ninetyNineStoreActive !== false,
        name: d?.ninetyNineStoreName || DEFAULT_STORE99.name,
        banner: d?.ninetyNineStoreBanner || '',
        description: d?.ninetyNineStoreDescription || '',
    };
};

/** The price a dish is sold at on the shelf, or null when it is not on the shelf (switched off, excluded, sold by sizes, or over the ceiling). */
export const store99PriceOf = (dish, store) => {
    if (!store?.active || !dish || dish.showIn99Store !== true || dish.ninetyNineStoreExcluded === true) return null;
    if (dish.isCombo === true) return null;
    if (dish.variantsEnabled !== false && (dish.variants || []).length > 0) return null; // one price per dish: a dish sold by sizes is not on the shelf
    const normal = Number(dish.price);
    const special = dish.store99Price === null || dish.store99Price === undefined ? normal : Number(dish.store99Price);
    if (!Number.isFinite(special) || !(special > 0) || special > store.maxPrice) return null;
    if (Number.isFinite(normal) && normal > 0 && special > normal) return null; // a "special" price is never above the normal one
    return special;
};
