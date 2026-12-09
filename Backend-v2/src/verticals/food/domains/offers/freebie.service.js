import { FoodFreebieOffer } from './offers.models.js';
import { FoodAddon } from '../menu/addon.model.js';
import { FoodItem } from '../menu/food.model.js';
import { buildFreebieLine, describeNextFreebieTier, resolveFreebieTier } from './freebie.js';

/**
 * Resolve a restaurant's spend-threshold reward for an order. Kept out of the pricing service so the
 * order path, the cart preview and the menu nudge agree: a customer promised a freebie in the cart who
 * does not receive it on the order has been lied to twice by the same system.
 */

export const getFreebieOffer = async (restaurantId) => (restaurantId ? FoodFreebieOffer.findOne({ restaurantId }).lean() : null);

/**
 * Look up the item or add-on a tier gives away. Scoped to the restaurant and to sellable records: a
 * reward pointing at a withdrawn dish, another shop's item, or an unapproved add-on resolves to null and
 * the caller drops the freebie rather than failing the order.
 */
async function loadReward(restaurantId, tier) {
    if (!tier) return null;

    if (tier.rewardType === 'manual') {
        const name = String(tier.rewardName || '').trim();
        return name ? { _id: null, name } : null;
    }

    if (tier.rewardType === 'addon') {
        if (!tier.rewardAddonId) return null;
        const doc = await FoodAddon.findOne({ _id: tier.rewardAddonId, restaurantId, isDeleted: { $ne: true } }).lean();
        if (!doc) return null;
        // Published values only: `draft` is what admin has not approved yet.
        const name = doc.published?.name || '';
        return name ? { _id: doc._id, name } : null;
    }

    if (!tier.rewardItemId) return null;
    const doc = await FoodItem.findOne({ _id: tier.rewardItemId, restaurantId, isActive: { $ne: false }, isAvailable: { $ne: false } })
        .select('_id name').lean();
    return doc?.name ? { _id: doc._id, name: doc.name } : null;
}

/**
 * What this order earns, and what the next tier would take.
 *
 * `tier`/`nextTier` are always resolved (they drive the progress banner whether or not anything is
 * claimed); `line`, the actual free order line, is only built when `claimed` is true, so crossing the
 * threshold never adds anything to the order by itself.
 *
 * @returns {{ line: object|null, tier: object|null, nextTier: object|null }}
 */
export async function resolveFreebieForOrder(restaurantId, subtotal, claimed = false) {
    const empty = { line: null, tier: null, nextTier: null };
    const offer = await getFreebieOffer(restaurantId);
    if (!offer || offer.isActive === false) return empty;

    const tiers = offer.tiers || [];
    const nextTierRaw = describeNextFreebieTier(tiers, subtotal);
    const tier = resolveFreebieTier(tiers, subtotal);

    // Name the next reward too, so the client can say WHAT is coming rather than only that something is.
    const nextTier = nextTierRaw ? { ...nextTierRaw, rewardName: (await loadReward(restaurantId, nextTierRaw))?.name || '' } : null;
    if (!tier) return { ...empty, nextTier };

    // Resolved either way: the app needs the reward's name to show "Free Cold Drink unlocked!" the
    // instant the threshold is crossed, not only after it is claimed.
    const reward = await loadReward(restaurantId, tier);
    const earnedTier = { ...tier, rewardName: reward?.name || '' };
    if (!claimed) return { line: null, tier: earnedTier, nextTier };
    return { line: buildFreebieLine(tier, reward), tier: earnedTier, nextTier };
}

/** Save a ladder from either panel. Upserts on restaurantId (unique). */
export async function saveFreebieOffer(restaurantId, { tiers, isActive, updatedByRole }) {
    const update = { updatedByRole: updatedByRole || 'RESTAURANT' };
    if (tiers !== undefined) update.tiers = tiers;
    if (isActive !== undefined) update.isActive = isActive !== false;
    return FoodFreebieOffer.findOneAndUpdate(
        { restaurantId },
        { $set: update, $setOnInsert: { restaurantId } },
        { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true },
    ).lean();
}
