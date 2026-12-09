import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodWishlist } from './wishlist.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodItem } from '../menu/food.model.js';

/**
 * A customer's wishlist (their favourite restaurants and dishes).
 *
 * Add and remove are both idempotent, so a double-tapped heart is safe without any
 * client-side debounce. Everything is keyed by the customer's id taken from the token,
 * never from the request, so nobody can read or edit another customer's list.
 */

// A customer cannot reasonably favourite more than this; it stops a runaway client (or an
// abuser) growing the collection without bound, and keeps the list response bounded.
export const MAX_FAVORITES_PER_TYPE = 500;

const toId = (value, label) => {
    const raw = String(value ?? '').trim();
    if (!mongoose.Types.ObjectId.isValid(raw)) throw ApiError.badRequest(`Invalid ${label}`);
    return new mongoose.Types.ObjectId(raw);
};

const RESTAURANT_FIELDS =
    'restaurantName profileImage coverImage coverImages cuisines rating totalRatings area city location offer estimatedDeliveryTimeMinutes isAcceptingOrders';
const FOOD_FIELDS =
    'name description price otherPrice image images foodType restaurantId rating totalRatings isAvailable variants variantsEnabled addonIds basePrice';

/**
 * Everything this customer has favourited.
 *
 * Returns the ids AND the populated entities. The ids are what every heart icon binds to,
 * so they are present even when the restaurant or dish was since deleted or unapproved;
 * otherwise a heart would silently un-fill and the customer would think a tap was lost.
 * The populated lists are what the Favourites screen renders, and legitimately leave out
 * anything no longer orderable. Newest first.
 */
export const getFavorites = async (userId) => {
    const owner = toId(userId, 'user id');
    const rows = await FoodWishlist.find({ userId: owner })
        .select('entityType entityId')
        .sort({ createdAt: -1, _id: -1 })
        .lean();

    const restaurantIds = rows.filter((r) => r.entityType === 'restaurant').map((r) => String(r.entityId));
    const foodIds = rows.filter((r) => r.entityType === 'food').map((r) => String(r.entityId));

    const [restaurants, foods] = await Promise.all([
        restaurantIds.length
            ? FoodRestaurant.find({ _id: { $in: restaurantIds }, status: 'approved' }).select(RESTAURANT_FIELDS).lean()
            : [],
        foodIds.length
            ? FoodItem.find({ _id: { $in: foodIds }, approvalStatus: 'approved' }).select(FOOD_FIELDS).lean()
            : [],
    ]);

    // $in does not preserve order, so restore the newest-first order of the ids.
    const index = (list) => new Map(list.map((d) => [String(d._id), d]));
    const restaurantMap = index(restaurants);
    const foodMap = index(foods);

    // A saved dish shows the name of the store it belongs to (the Wishlist card line), so one lookup adds it.
    const shopIds = [...new Set(foods.map((f) => String(f.restaurantId)).filter(Boolean))];
    const shops = shopIds.length
        ? await FoodRestaurant.find({ _id: { $in: shopIds } }).select('restaurantName').lean()
        : [];
    const shopName = new Map(shops.map((s) => [String(s._id), s.restaurantName]));
    for (const f of foods) f.restaurantName = shopName.get(String(f.restaurantId)) || '';

    return {
        restaurantIds,
        foodIds,
        restaurants: restaurantIds.map((id) => restaurantMap.get(id)).filter(Boolean),
        foods: foodIds.map((id) => foodMap.get(id)).filter(Boolean),
    };
};

const add = async (userId, entityType, entityId) => {
    const owner = toId(userId, 'user id');
    const target = toId(entityId, `${entityType} id`);

    // The existence check is not strict (a dish can be favourited then removed from the
    // menu), but a favourite for an id that never existed is refused, which stops anyone
    // filling the collection with arbitrary ObjectIds.
    const exists = entityType === 'restaurant'
        ? await FoodRestaurant.exists({ _id: target })
        : await FoodItem.exists({ _id: target });
    if (!exists) throw ApiError.notFound(entityType === 'restaurant' ? 'Restaurant not found' : 'Dish not found');

    try {
        await FoodWishlist.create({ userId: owner, entityType, entityId: target });
    } catch (err) {
        // 11000 is the unique index doing its job: already favourited, which is success.
        if (err?.code !== 11000) throw err;
        return { favorited: true, entityType, entityId: String(target) };
    }

    // Counted AFTER the insert so two simultaneous adds cannot both slip under the cap.
    const count = await FoodWishlist.countDocuments({ userId: owner, entityType });
    if (count > MAX_FAVORITES_PER_TYPE) {
        await FoodWishlist.deleteOne({ userId: owner, entityType, entityId: target });
        throw ApiError.badRequest(`You can save up to ${MAX_FAVORITES_PER_TYPE} ${entityType === 'restaurant' ? 'restaurants' : 'dishes'}. Remove one to add another.`);
    }
    return { favorited: true, entityType, entityId: String(target) };
};

/** Removing something that was never favourited is also success, for the same reason. */
const remove = async (userId, entityType, entityId) => {
    const owner = toId(userId, 'user id');
    const target = toId(entityId, `${entityType} id`);
    await FoodWishlist.deleteOne({ userId: owner, entityType, entityId: target });
    return { favorited: false, entityType, entityId: String(target) };
};

export const addFavoriteRestaurant = (userId, id) => add(userId, 'restaurant', id);
export const removeFavoriteRestaurant = (userId, id) => remove(userId, 'restaurant', id);
export const addFavoriteFood = (userId, id) => add(userId, 'food', id);
export const removeFavoriteFood = (userId, id) => remove(userId, 'food', id);
