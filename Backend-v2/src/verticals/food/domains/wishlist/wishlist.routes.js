import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import {
    getFavorites, addFavoriteRestaurant, removeFavoriteRestaurant, addFavoriteFood, removeFavoriteFood,
} from './wishlist.service.js';

/**
 * The customer's wishlist. Mounted under /v1/food/user behind authenticate +
 * requireRoles('USER'). Add and remove are idempotent, so a double-tapped heart is safe.
 */
export const createWishlistRouter = () => {
    const router = express.Router();
    const me = (req) => req.user.userId;

    router.get('/favorites', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Favorites fetched', await getFavorites(me(req)))));

    router.post('/favorites/restaurants/:restaurantId', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Restaurant added to favorites', await addFavoriteRestaurant(me(req), req.params.restaurantId))));
    router.delete('/favorites/restaurants/:restaurantId', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Restaurant removed from favorites', await removeFavoriteRestaurant(me(req), req.params.restaurantId))));

    router.post('/favorites/foods/:foodId', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Dish added to favorites', await addFavoriteFood(me(req), req.params.foodId))));
    router.delete('/favorites/foods/:foodId', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Dish removed from favorites', await removeFavoriteFood(me(req), req.params.foodId))));

    return router;
};
