import mongoose from 'mongoose';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodCategory } from '../menu/category.model.js';

/**
 * The search screen's category chips: admin (global) categories that have at least one dish a customer can order
 * right now, from an approved restaurant, in the customer's zone when one is given. Restaurant-private categories are
 * left out on purpose (the old endpoint did the same: one chip per shared category, not per restaurant).
 *
 * GET /v1/food/search/categories/admin?zoneId=  -> { categories }
 */
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

export const searchCategories = async ({ zoneId } = {}) => {
    const rf = { status: 'approved', deletedAt: null };
    const zone = isId(zoneId) ? new mongoose.Types.ObjectId(zoneId) : null;
    if (zone) rf.zoneId = zone;
    const restaurantIds = await FoodRestaurant.distinct('_id', rf);
    if (!restaurantIds.length) return [];
    const categoryIds = await FoodItem.distinct('categoryId', {
        restaurantId: { $in: restaurantIds }, approvalStatus: 'approved', isActive: { $ne: false }, isAvailable: { $ne: false }, categoryId: { $ne: null },
    });
    if (!categoryIds.length) return [];
    const f = {
        _id: { $in: categoryIds }, isActive: true, isApproved: true,
        $and: [{ $or: [{ restaurantId: { $exists: false } }, { restaurantId: null }] }],
    };
    if (zone) f.$and.push({ $or: [{ zoneId: zone }, { zoneId: { $exists: false } }, { zoneId: null }] });
    return FoodCategory.find(f).sort({ sortOrder: 1, name: 1 }).limit(200).lean();
};
