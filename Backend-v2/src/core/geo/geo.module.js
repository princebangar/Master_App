import express from 'express';
import { defineModule } from '../../platform/modules/defineModule.js';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { createReverseGeocode } from './reverseGeocode.js';
import { createPlaceSearch } from './placeSearch.js';

/**
 * GET /api/v1/geo/reverse?lat=..&lng=..   (public, rate limited)
 * The street address at a point, from Google with the server key. { found: false } when it cannot say; the app then falls back.
 */
export const createGeoModule = ({ reverse = createReverseGeocode(), places = createPlaceSearch() } = {}) =>
    defineModule({
        name: 'geo',
        mounts: ({ limiters }) => {
            const router = express.Router();
            router.get('/reverse', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
                const lat = Number(req.query.lat);
                const lng = Number(req.query.lng);
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw ApiError.badRequest('lat and lng are required');
                return sendResponse(res, 200, 'Address fetched', await reverse.lookup({ lat, lng }));
            }));
            // GET /geo/search?q=..&lat=..&lng=..  places matching the text, around the point when given: { ok, results: [{ id, title, text, lat, lng }] }
            router.get('/search', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
                const q = typeof req.query.q === 'string' ? req.query.q : '';
                const lat = req.query.lat === undefined ? NaN : Number(req.query.lat);
                const lng = req.query.lng === undefined ? NaN : Number(req.query.lng);
                return sendResponse(res, 200, 'Places fetched', await places.search({ q, lat, lng }));
            }));
            return [{ path: '/v1/geo', handlers: [router] }];
        },
    });

export const geoModule = createGeoModule();
