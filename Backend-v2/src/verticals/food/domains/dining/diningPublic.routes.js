import express from 'express';
import mongoose from 'mongoose';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { DiningCategory } from '../admin/engage.models.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';

/**
 * The customer app's Dining tab (no sign-in). The admin manages dining on Food > Dining: categories, and per restaurant
 * whether table dining is on and which categories it is listed under (restaurant.diningSettings).
 *
 *   GET /v1/food/dining/categories/public                   active categories, in the admin's order -> data: [category]
 *   GET /v1/food/dining/restaurants/public?city=&category=  approved restaurants with dining on       -> data: [restaurant]
 *
 * `data` is the bare list, as the old endpoints answered and the app reads (`res.data.data`).
 */
const slugify = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RESTAURANT_FIELDS = 'restaurantName profileImage coverImages menuImages cuisines location addressLine1 area city status rating totalRatings diningSettings estimatedDeliveryTime estimatedDeliveryTimeMinutes featuredDish featuredPrice offer openingTime closingTime openDays isAcceptingOrders costForTwo pureVegRestaurant zoneId';
const categoryView = (c) => ({ _id: String(c._id), id: String(c._id), name: c.name, slug: slugify(c.name), imageUrl: c.imageUrl || '', sortOrder: c.sortOrder ?? 0, isActive: c.isActive !== false });

export const createDiningPublicRouter = () => {
    const router = express.Router();

    router.get('/categories/public', asyncHandler(async (_req, res) => {
        const rows = await DiningCategory.find({ isActive: { $ne: false } }).sort({ sortOrder: 1, name: 1 }).limit(500).lean();
        res.setHeader('Cache-Control', 'public, max-age=60');
        return sendResponse(res, 200, 'Dining categories fetched successfully', rows.map(categoryView));
    }));

    router.get('/restaurants/public', asyncHandler(async (req, res) => {
        const f = { status: 'approved', deletedAt: null, 'diningSettings.isEnabled': true };
        const city = typeof req.query.city === 'string' ? req.query.city.trim().slice(0, 80) : '';
        if (city) {
            const re = new RegExp(escapeRegex(city), 'i');
            f.$or = [{ city: re }, { 'location.city': re }];
        }
        const cats = await DiningCategory.find({ isActive: { $ne: false } }).lean();
        const byId = new Map(cats.map((c) => [String(c._id), c]));
        const wanted = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 80) : '';
        if (wanted) {
            const cat = cats.find((c) => String(c._id) === wanted || slugify(c.name) === wanted.toLowerCase());
            if (!cat) return sendResponse(res, 200, 'Dining restaurants fetched successfully', []);
            f['diningSettings.categoryIds'] = new mongoose.Types.ObjectId(String(cat._id));
        }
        const zone = typeof req.query.zoneId === 'string' && /^[a-f\d]{24}$/i.test(req.query.zoneId) ? req.query.zoneId : '';
        if (zone) f.zoneId = new mongoose.Types.ObjectId(zone);

        const rows = await FoodRestaurant.find(f).select(RESTAURANT_FIELDS).sort({ rating: -1, restaurantName: 1 }).limit(300).lean();
        const list = rows.map((r) => {
            const ds = r.diningSettings || {};
            const categories = (ds.categoryIds || []).map((id) => byId.get(String(id))).filter(Boolean).map(categoryView);
            const primary = ds.primaryCategoryId ? byId.get(String(ds.primaryCategoryId)) : null;
            const { diningSettings: _ds, ...rest } = r;
            return {
                ...rest, _id: String(r._id), id: String(r._id), name: r.restaurantName, restaurant: { _id: String(r._id), restaurantName: r.restaurantName },
                categories,
                diningSettings: {
                    isEnabled: true, maxGuests: Math.max(1, Number(ds.maxGuests) || 6), pureVegRestaurant: r.pureVegRestaurant === true,
                    diningType: primary ? slugify(primary.name) : (categories[0]?.slug || ds.diningType || ''),
                },
            };
        });
        res.setHeader('Cache-Control', 'public, max-age=30');
        return sendResponse(res, 200, 'Dining restaurants fetched successfully', list);
    }));

    return router;
};
