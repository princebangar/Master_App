import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { isPointInPolygon } from '../../../../core/zones/geo.js';
import { SVCategory, SVService, SVZone } from './catalog.models.js';

/**
 * What a customer may browse (no sign-in), under /v1/services/catalog.
 *
 *   GET /                   ?lat= &lng= &search= &categoryId=      categories and services for a place
 *   GET /services/:id       ?lat= &lng=                            one service, and whether it is offered at that place
 *
 * A place decides what is shown. With a point: it is matched to an ACTIVE zone; when zones exist and the point is in none, nothing is
 * offered there (`serviceable: false`), like Food. A service offered in no particular zone (empty zoneIds) is offered in every zone; one
 * with zones is offered only in those. Without a point the whole active catalogue is shown (`located: false`), e.g. before a location
 * is chosen. Switched-off and removed services and categories never appear. Prices are rupees; the server keeps paise.
 */
const NOT_SERVICEABLE = 'We do not offer home services at this location yet.';

const num = (v, min, max, label) => {
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string' || !/^-?\d+(\.\d+)?$/.test(v.trim())) throw ApiError.badRequest(`${label} must be a number`);
    const n = Number(v);
    if (n < min || n > max) throw ApiError.badRequest(`${label} is out of range`);
    return n;
};
const pointOf = (query) => {
    const lat = num(query.lat, -90, 90, 'lat');
    const lng = num(query.lng, -180, 180, 'lng');
    if ((lat === null) !== (lng === null)) throw ApiError.badRequest('Send both lat and lng, or neither');
    return lat === null ? null : { lat, lng };
};
const text = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

/** The slider pictures: the saved list, or the single cover for services saved before the list existed. */
export const serviceImages = (s) => {
    const list = (Array.isArray(s.images) ? s.images : []).filter((u) => typeof u === 'string' && u);
    return list.length ? list : (s.image ? [s.image] : []);
};

export const toPublicService = (s, categoryName = '') => ({
    id: String(s._id), categoryId: String(s.categoryId), categoryName, name: s.name, description: s.description || '', image: s.image || '',
    price: s.pricePaise / 100,
    originalPrice: s.originalPricePaise > s.pricePaise ? s.originalPricePaise / 100 : 0,
    images: serviceImages(s),
    inclusions: Array.isArray(s.inclusions) ? s.inclusions : [],
    isPopular: s.isPopular === true,
    rating: Number(s.rating) || 0,
    ratingCount: Number(s.ratingCount) || 0,
    durationMinutes: s.durationMinutes, maxQuantity: s.maxQuantity || 10,
});

export const createPublicCatalog = () => {
    /** Which zone a point is in, and whether services are offered there. */
    const place = async (point) => {
        if (!point) return { located: false, serviceable: true, zone: null };
        const zones = await SVZone.find({ status: 'active', deletedAt: null }).lean();
        if (zones.length === 0) return { located: true, serviceable: true, zone: null }; // no zones set up: offered everywhere
        const zone = zones.find((z) => isPointInPolygon(point.lat, point.lng, z.coordinates));
        return zone ? { located: true, serviceable: true, zone } : { located: true, serviceable: false, zone: null };
    };

    const visibleIn = (where) => (where.zone ? { $or: [{ zoneIds: { $size: 0 } }, { zoneIds: where.zone._id }] } : {});

    const liveCategories = (ids) => SVCategory.find({ ...(ids ? { _id: { $in: ids } } : {}), status: 'active', deletedAt: null }).sort({ sortOrder: 1, name: 1 }).lean();

    const browse = async ({ point, search, categoryId }) => {
        const where = await place(point);
        const zoneOut = where.zone ? { id: String(where.zone._id), name: where.zone.name } : null;
        if (!where.serviceable) return { located: true, serviceable: false, zone: null, message: NOT_SERVICEABLE, categories: [], services: [] };
        const categories = await liveCategories();
        const byId = new Map(categories.map((c) => [String(c._id), c]));
        const filter = { status: 'active', deletedAt: null, categoryId: { $in: categories.map((c) => c._id) }, ...visibleIn(where) };
        const q = text(search);
        if (q) filter.name = new RegExp(escapeRe(q), 'i');
        if (categoryId && isId(categoryId)) filter.categoryId = categoryId;
        const rows = await SVService.find(filter).sort({ sortOrder: 1, name: 1 }).limit(300).lean();
        const services = rows.map((s) => toPublicService(s, byId.get(String(s.categoryId))?.name));
        // a category with nothing to book here is not offered as a choice (counted over the whole place, not the search)
        const counts = new Map();
        const all = q || categoryId ? await SVService.find({ status: 'active', deletedAt: null, categoryId: { $in: categories.map((c) => c._id) }, ...visibleIn(where) }).select('categoryId').lean() : rows;
        for (const s of all) counts.set(String(s.categoryId), (counts.get(String(s.categoryId)) || 0) + 1);
        return {
            located: where.located, serviceable: true, zone: zoneOut, message: '',
            categories: categories.filter((c) => counts.get(String(c._id))).map((c) => ({ id: String(c._id), name: c.name, description: c.description || '', image: c.image || '', serviceCount: counts.get(String(c._id)) })),
            services,
        };
    };

    const one = async (id, point) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid service id');
        const s = await SVService.findOne({ _id: id, status: 'active', deletedAt: null }).lean();
        const cat = s ? (await liveCategories([s.categoryId]))[0] : null;
        if (!s || !cat) throw ApiError.notFound('This service is not available');
        const where = await place(point);
        const offered = where.serviceable && (!where.zone || !(s.zoneIds || []).length || s.zoneIds.some((z) => String(z) === String(where.zone._id)));
        return { service: toPublicService(s, cat.name), located: where.located, serviceable: offered, message: offered ? '' : NOT_SERVICEABLE };
    };

    return { browse, one, place };
};

export const createPublicCatalogRouter = ({ catalog = createPublicCatalog() } = {}) => {
    const r = express.Router();
    const send = (res, message, data) => sendResponse(res, 200, message, data);
    r.get('/', asyncHandler(async (req, res) => send(res, 'Services', await catalog.browse({ point: pointOf(req.query), search: req.query.search, categoryId: text(req.query.categoryId, 40) }))));
    r.get('/services/:id', asyncHandler(async (req, res) => send(res, 'Service', await catalog.one(req.params.id, pointOf(req.query)))));
    return r;
};
