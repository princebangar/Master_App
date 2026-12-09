import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { searchCategories } from '../search/searchCategories.js';

/**
 * Public customer reads, mounted at /v1/qc/restaurant (only the paths below; everything else falls through).
 *   GET /restaurants                      list     -> data.restaurants[], data.pagination
 *   GET /restaurants/:idOrSlug            one      -> data (the restaurant)
 *   GET /restaurants/:idOrSlug/menu       menu     -> data.menu.sections[]
 *   GET /restaurants/:idOrSlug/top-sellers ?days ?limit   -> data.items[] { itemId, sold, orders } (delivered orders only)
 *   GET /restaurants/:idOrSlug/outlet-timings
 *   GET /restaurants/:idOrSlug/item-extras         -> data.addons[]
 *   GET /deals (alias /offers)            coupons  -> data.allOffers[]
 *   GET /public/foods                     dish feed -> data.foods[], data.total
 *   GET /restaurants/:idOrSlug/addons     old name of item-extras
 */
export const createPublicRestaurantsRouter = ({ publicRestaurants: s }) => {
    const router = express.Router();
    router.get('/restaurants', asyncHandler(async (req, res) => sendResponse(res, 200, 'Restaurants fetched', await s.list(req.query))));
    router.get('/restaurants/:id', asyncHandler(async (req, res) => sendResponse(res, 200, 'Restaurant fetched', await s.detail(req.params.id, req.query))));
    router.get('/restaurants/:id/menu', asyncHandler(async (req, res) => sendResponse(res, 200, 'Menu fetched', await s.menu(req.params.id))));
    router.get('/restaurants/:id/top-sellers', asyncHandler(async (req, res) => sendResponse(res, 200, 'Top sellers fetched', await s.topSellers(req.params.id, req.query))));
    router.get('/restaurants/:id/outlet-timings', asyncHandler(async (req, res) => sendResponse(res, 200, 'Outlet timings fetched', await s.outletTimings(req.params.id))));
    router.get('/restaurants/:id/item-extras', asyncHandler(async (req, res) => sendResponse(res, 200, 'Add-ons fetched', await s.addons(req.params.id))));
    router.get('/deals', asyncHandler(async (_req, res) => sendResponse(res, 200, 'Offers fetched', await s.deals())));
    router.get('/public/foods', asyncHandler(async (req, res) => sendResponse(res, 200, 'Foods fetched', await s.publicFoods(req.query))));
    // Old names the apps use (the web app calls the neutral ones above because ad blockers drop "offers"/"addons" URLs).
    router.get('/offers', asyncHandler(async (_req, res) => sendResponse(res, 200, 'Offers fetched', await s.deals())));
    router.get('/restaurants/:id/addons', asyncHandler(async (req, res) => sendResponse(res, 200, 'Add-ons fetched', await s.addons(req.params.id))));
    return router;
};

export const createSearchRouter = ({ publicRestaurants: s }) => {
    const router = express.Router();
    router.get('/unified', asyncHandler(async (req, res) => sendResponse(res, 200, 'Search results', await s.search(req.query))));
    router.get('/categories/admin', asyncHandler(async (req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=60');
        return sendResponse(res, 200, 'Admin categories fetched successfully', { categories: await searchCategories({ zoneId: req.query.zoneId }) });
    }));
    return router;
};
