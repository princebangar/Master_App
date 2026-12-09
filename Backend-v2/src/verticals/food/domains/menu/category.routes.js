import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { listPublicCategories } from './category.service.js';

/**
 * The categories a customer can browse. Public: the app asks before sign-in.
 * GET /v1/food/restaurant/categories/public?zoneId=&search=&page=&limit=
 */
export const createPublicCategoryRouter = () => {
    const router = express.Router();
    router.get('/', asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Categories fetched successfully', await listPublicCategories(req.query))));
    return router;
};
