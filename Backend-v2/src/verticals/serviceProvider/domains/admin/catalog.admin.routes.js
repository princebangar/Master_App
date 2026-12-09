import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { SVCategory, SVService, SVZone } from '../catalog/catalog.models.js';
import { serviceImages } from '../catalog/publicCatalog.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, rupees, toPaise, normalised } from './lib/kit.js';

/**
 * Home-services catalogue (admin). Under /v1/services/admin.
 *
 *   zones        GET/POST /zones, GET/PATCH/DELETE /zones/:id                    permission sv_zones
 *   categories   GET/POST /categories, GET/PATCH/DELETE /categories/:id          permission sv_catalog
 *   services     GET/POST /services, GET/PATCH/DELETE /services/:id              permission sv_catalog
 *
 * A removed row is hidden, not erased. A category cannot be removed while it still has services, and a zone cannot be
 * removed while a service is offered in it: switch it off instead.
 */
const text = (max = 200) => z.string().trim().max(max);
const status = z.enum(['active', 'inactive']);
const sortOrder = z.number().int().min(-100000).max(100000);

const zoneFields = {
    name: text(80).min(2),
    coordinates: z.array(z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })).min(3).max(500),
    status,
};
const categoryFields = { name: text(80).min(2), description: text(300), image: text(500), status, sortOrder };
const serviceFields = {
    categoryId: z.string(), name: text(100).min(2), description: text(1000), image: text(500), images: z.array(text(500).min(1)).max(8),
    price: rupees, originalPrice: rupees, inclusions: z.array(text(160)).max(20),
    rating: z.number().min(0).max(5), ratingCount: z.number().int().min(0),
    durationMinutes: z.number().int().min(5).max(1440), maxQuantity: z.number().int().min(1).max(100),
    zoneIds: z.array(z.string()).max(200), status, sortOrder, isPopular: z.boolean(),
};
const optional = (fields) => z.object(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])));

const pickDefined = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const isDup = (err) => err?.code === 11000;

export const createCatalogAdminRouter = () => {
    const r = express.Router();
    const withId = (doc) => ({ ...doc, id: String(doc._id) });

    // ------------------------------------------------------------------ zones
    const zoneCreate = optional(zoneFields).required({ name: true, coordinates: true });
    const zonePatch = optional(zoneFields);
    const loadZone = async (id) => {
        const z = await SVZone.findOne({ _id: oid(id, 'zone id'), deletedAt: null }).lean();
        if (!z) throw ApiError.notFound('Zone not found');
        return z;
    };
    const zoneNameFree = async (name, exceptId = null) => {
        if (await SVZone.exists({ nameNormalized: normalised(name), deletedAt: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })) throw ApiError.conflict('A zone with this name already exists');
    };

    r.get('/zones', need('sv_zones'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { deletedAt: null };
        const st = qs(req.query, 'status', 12);
        if (st === 'active' || st === 'inactive') filter.status = st;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.name = search;
        const [rows, total] = await Promise.all([SVZone.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(), SVZone.countDocuments(filter)]);
        ok(res, { zones: rows.map(withId), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.post('/zones', need('sv_zones', 'write'), asyncHandler(async (req, res) => {
        const b = parse(zoneCreate, req.body);
        await zoneNameFree(b.name);
        let doc;
        try { doc = await SVZone.create(pickDefined(b, Object.keys(zoneFields))); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('A zone with this name already exists');
            throw err;
        }
        await recordAudit(req, 'svZone.create', { entity: 'svZone', entityId: doc._id, after: { name: doc.name } });
        ok(res, { zone: withId(doc.toObject()) }, 'Zone created', 201);
    }));
    r.get('/zones/:id', need('sv_zones'), asyncHandler(async (req, res) => ok(res, { zone: withId(await loadZone(req.params.id)) })));
    r.patch('/zones/:id', need('sv_zones', 'write'), asyncHandler(async (req, res) => {
        const b = parse(zonePatch, req.body);
        const before = await loadZone(req.params.id);
        const set = pickDefined(b, Object.keys(zoneFields));
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (set.name !== undefined) {
            if (normalised(set.name) !== before.nameNormalized) await zoneNameFree(set.name, before._id);
            set.nameNormalized = normalised(set.name);
        }
        let doc;
        try { doc = await SVZone.findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: set }, { new: true, runValidators: true }).lean(); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('A zone with this name already exists');
            throw err;
        }
        if (!doc) throw ApiError.notFound('Zone not found');
        await recordAudit(req, 'svZone.update', { entity: 'svZone', entityId: before._id, before: { name: before.name, status: before.status }, after: { name: doc.name, status: doc.status } });
        ok(res, { zone: withId(doc) }, 'Zone updated');
    }));
    r.delete('/zones/:id', need('sv_zones', 'write'), asyncHandler(async (req, res) => {
        const before = await loadZone(req.params.id);
        const used = await SVService.countDocuments({ zoneIds: before._id, deletedAt: null });
        if (used > 0) throw ApiError.conflict(`${used} service${used === 1 ? ' is' : 's are'} offered in this zone. Switch the zone off instead, or change those services first.`, { code: 'ZONE_IN_USE', details: { services: used } });
        await SVZone.updateOne({ _id: before._id, deletedAt: null }, { $set: { deletedAt: new Date() } });
        await recordAudit(req, 'svZone.delete', { entity: 'svZone', entityId: before._id, before: { name: before.name } });
        ok(res, null, 'Zone removed');
    }));

    // ------------------------------------------------------------------ categories
    const categoryCreate = optional(categoryFields).required({ name: true });
    const categoryPatch = optional(categoryFields);
    const loadCategory = async (id) => {
        const c = await SVCategory.findOne({ _id: oid(id, 'category id'), deletedAt: null }).lean();
        if (!c) throw ApiError.notFound('Category not found');
        return c;
    };
    const categoryNameFree = async (name, exceptId = null) => {
        if (await SVCategory.exists({ nameNormalized: normalised(name), deletedAt: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })) throw ApiError.conflict('A category with this name already exists');
    };
    const serviceCounts = async (ids) => {
        if (!ids.length) return new Map();
        const rows = await SVService.aggregate([{ $match: { categoryId: { $in: ids }, deletedAt: null } }, { $group: { _id: '$categoryId', n: { $sum: 1 } } }]);
        return new Map(rows.map((x) => [String(x._id), x.n]));
    };

    r.get('/categories', need('sv_catalog'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { deletedAt: null };
        const st = qs(req.query, 'status', 12);
        if (st === 'active' || st === 'inactive') filter.status = st;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.name = search;
        const [rows, total] = await Promise.all([SVCategory.find(filter).sort({ sortOrder: 1, name: 1 }).skip(skip).limit(limit).lean(), SVCategory.countDocuments(filter)]);
        const counts = await serviceCounts(rows.map((c) => c._id));
        ok(res, { categories: rows.map((c) => ({ ...withId(c), serviceCount: counts.get(String(c._id)) || 0 })), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.post('/categories', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const b = parse(categoryCreate, req.body);
        await categoryNameFree(b.name);
        let doc;
        try { doc = await SVCategory.create(pickDefined(b, Object.keys(categoryFields))); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('A category with this name already exists');
            throw err;
        }
        await recordAudit(req, 'svCategory.create', { entity: 'svCategory', entityId: doc._id, after: { name: doc.name } });
        ok(res, { category: { ...withId(doc.toObject()), serviceCount: 0 } }, 'Category created', 201);
    }));
    r.get('/categories/:id', need('sv_catalog'), asyncHandler(async (req, res) => {
        const c = await loadCategory(req.params.id);
        const counts = await serviceCounts([c._id]);
        ok(res, { category: { ...withId(c), serviceCount: counts.get(String(c._id)) || 0 } });
    }));
    r.patch('/categories/:id', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const b = parse(categoryPatch, req.body);
        const before = await loadCategory(req.params.id);
        const set = pickDefined(b, Object.keys(categoryFields));
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (set.name !== undefined) {
            if (normalised(set.name) !== before.nameNormalized) await categoryNameFree(set.name, before._id);
            set.nameNormalized = normalised(set.name);
        }
        let doc;
        try { doc = await SVCategory.findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: set }, { new: true, runValidators: true }).lean(); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('A category with this name already exists');
            throw err;
        }
        if (!doc) throw ApiError.notFound('Category not found');
        await recordAudit(req, 'svCategory.update', { entity: 'svCategory', entityId: before._id, before: Object.fromEntries(Object.keys(set).map((k) => [k, before[k]])), after: set });
        const counts = await serviceCounts([doc._id]);
        ok(res, { category: { ...withId(doc), serviceCount: counts.get(String(doc._id)) || 0 } }, 'Category updated');
    }));
    r.delete('/categories/:id', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const before = await loadCategory(req.params.id);
        const used = await SVService.countDocuments({ categoryId: before._id, deletedAt: null });
        if (used > 0) throw ApiError.conflict(`${used} service${used === 1 ? '' : 's'} use this category. Switch the category off instead, or move those services first.`, { code: 'CATEGORY_IN_USE', details: { services: used } });
        await SVCategory.updateOne({ _id: before._id, deletedAt: null }, { $set: { deletedAt: new Date() } });
        await recordAudit(req, 'svCategory.delete', { entity: 'svCategory', entityId: before._id, before: { name: before.name } });
        ok(res, null, 'Category removed');
    }));

    // ------------------------------------------------------------------ services
    const serviceCreate = optional(serviceFields).required({ categoryId: true, name: true, price: true, durationMinutes: true });
    const servicePatch = optional(serviceFields);
    const presentService = (s) => ({
        ...withId(s),
        price: s.pricePaise / 100,
        originalPrice: s.originalPricePaise > s.pricePaise ? s.originalPricePaise / 100 : 0,
        images: serviceImages(s),
        inclusions: Array.isArray(s.inclusions) ? s.inclusions : [],
        isPopular: s.isPopular === true,
        rating: Number(s.rating) || 0,
        ratingCount: Number(s.ratingCount) || 0,
        categoryId: String(s.categoryId),
        zoneIds: (s.zoneIds || []).map(String),
    });
    const loadService = async (id) => {
        const s = await SVService.findOne({ _id: oid(id, 'service id'), deletedAt: null }).lean();
        if (!s) throw ApiError.notFound('Service not found');
        return s;
    };
    const checkCategory = async (categoryId) => {
        const id = oid(categoryId, 'category id');
        if (!(await SVCategory.exists({ _id: id, deletedAt: null }))) throw ApiError.badRequest('That category does not exist');
        return id;
    };
    const checkZones = async (zoneIds) => {
        const ids = [...new Set(zoneIds.map((z) => oid(z, 'zone id').toString()))].map((z) => oid(z));
        if (ids.length && (await SVZone.countDocuments({ _id: { $in: ids }, deletedAt: null })) !== ids.length) throw ApiError.badRequest('One of the zones does not exist');
        return ids;
    };
    const toDoc = async (b) => {
        const set = pickDefined(b, ['name', 'description', 'image', 'inclusions', 'rating', 'ratingCount', 'durationMinutes', 'maxQuantity', 'status', 'sortOrder', 'isPopular']);
        // the list is the source of truth when it is sent: its first picture is the cover the cards show
        if (b.images !== undefined) { set.images = b.images; set.image = b.images[0] || ''; }
        if (b.price !== undefined) set.pricePaise = toPaise(b.price);
        if (b.originalPrice !== undefined) set.originalPricePaise = toPaise(b.originalPrice);
        if (b.categoryId !== undefined) set.categoryId = await checkCategory(b.categoryId);
        if (b.zoneIds !== undefined) set.zoneIds = await checkZones(b.zoneIds);
        return set;
    };
    const serviceNameFree = async (categoryId, name, exceptId = null) => {
        if (await SVService.exists({ categoryId, nameNormalized: normalised(name), deletedAt: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })) throw ApiError.conflict('This category already has a service with this name');
    };

    r.get('/services', need('sv_catalog'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { deletedAt: null };
        const st = qs(req.query, 'status', 12);
        if (st === 'active' || st === 'inactive') filter.status = st;
        const cat = qs(req.query, 'categoryId', 40);
        if (cat) filter.categoryId = oid(cat, 'category id');
        const zone = qs(req.query, 'zoneId', 40);
        if (zone) filter.$or = [{ zoneIds: oid(zone, 'zone id') }, { zoneIds: { $size: 0 } }]; // "everywhere" services show for any zone
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.name = search;
        const [rows, total] = await Promise.all([SVService.find(filter).sort({ sortOrder: 1, name: 1 }).skip(skip).limit(limit).lean(), SVService.countDocuments(filter)]);
        ok(res, { services: rows.map(presentService), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.post('/services', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const b = parse(serviceCreate, req.body);
        const doc0 = await toDoc(b);
        await serviceNameFree(doc0.categoryId, b.name);
        let doc;
        try { doc = await SVService.create(doc0); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('This category already has a service with this name');
            throw err;
        }
        await recordAudit(req, 'svService.create', { entity: 'svService', entityId: doc._id, after: { name: doc.name, pricePaise: doc.pricePaise } });
        ok(res, { service: presentService(doc.toObject()) }, 'Service created', 201);
    }));
    r.get('/services/:id', need('sv_catalog'), asyncHandler(async (req, res) => ok(res, { service: presentService(await loadService(req.params.id)) })));
    r.patch('/services/:id', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const b = parse(servicePatch, req.body);
        const before = await loadService(req.params.id);
        const set = await toDoc(b);
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (set.name !== undefined || set.categoryId !== undefined) {
            const cat = set.categoryId || before.categoryId;
            const name = set.name ?? before.name;
            if (String(cat) !== String(before.categoryId) || normalised(name) !== before.nameNormalized) await serviceNameFree(cat, name, before._id);
            if (set.name !== undefined) set.nameNormalized = normalised(set.name);
        }
        let doc;
        try { doc = await SVService.findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: set }, { new: true, runValidators: true }).lean(); } catch (err) {
            if (isDup(err)) throw ApiError.conflict('This category already has a service with this name');
            throw err;
        }
        if (!doc) throw ApiError.notFound('Service not found');
        await recordAudit(req, 'svService.update', { entity: 'svService', entityId: before._id, before: Object.fromEntries(Object.keys(set).map((k) => [k, before[k]])), after: set });
        ok(res, { service: presentService(doc) }, 'Service updated');
    }));
    r.delete('/services/:id', need('sv_catalog', 'write'), asyncHandler(async (req, res) => {
        const before = await loadService(req.params.id);
        await SVService.updateOne({ _id: before._id, deletedAt: null }, { $set: { deletedAt: new Date() } });
        await recordAudit(req, 'svService.delete', { entity: 'svService', entityId: before._id, before: { name: before.name } });
        ok(res, null, 'Service removed');
    }));

    return r;
};

export { isId };
