import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodItemBrand } from '../menu/itemBrand.model.js';
import { ok, parse, oid, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Item brands (admin): the makes a dish can be sold under ("Amul", "Coca-Cola" ...). Under /v1/food/admin/item-brands, `foods` permission.
 * Not the restaurant brands of brands.admin.routes.js (those group outlets).
 *
 *   GET    /item-brands        list with how many dishes use each      ?search= &status= &page= &limit=
 *   POST   /item-brands        create                                  { name, logo?, description?, status?, sortOrder? }
 *   GET    /item-brands/:id
 *   PATCH  /item-brands/:id    rename, logo, order, switch on / off
 *   DELETE /item-brands/:id    remove (refused while dishes still use it: switch it off instead)
 *
 * Brands are shared by every restaurant, so changing them is for admins with no zone limit; a zone-limited admin can only read.
 */
const text = (max = 200) => z.string().trim().max(max);
const brandFields = {
    name: text(80).min(2), description: text(300), logo: text(500),
    status: z.enum(['active', 'inactive']), sortOrder: z.number().int().min(-100000).max(100000),
};
const patchSchema = z.object(Object.fromEntries(Object.entries(brandFields).map(([k, v]) => [k, v.optional()])));
const createSchema = patchSchema.extend({ name: brandFields.name });
const KEYS = Object.keys(brandFields);
const pickBrand = (b) => Object.fromEntries(KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
const normalised = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export const createItemBrandsAdminRouter = () => {
    const r = express.Router();
    const needWholeCatalogue = (req) => { if (zoneScope(req)) throw ApiError.forbidden('Your access is limited to some zones, so you cannot change brands that every restaurant uses.'); };
    const present = (b, dishCount = 0) => ({ ...b, id: String(b._id), dishCount });
    const dishCounts = async (ids) => {
        if (!ids.length) return new Map();
        const rows = await FoodItem.aggregate([{ $match: { itemBrandId: { $in: ids } } }, { $group: { _id: '$itemBrandId', n: { $sum: 1 } } }]);
        return new Map(rows.map((x) => [String(x._id), x.n]));
    };
    const load = async (id) => {
        const b = await FoodItemBrand.findOne({ _id: oid(id, 'brand id'), deletedAt: null }).lean();
        if (!b) throw ApiError.notFound('Brand not found');
        return b;
    };
    const assertNameFree = async (name, exceptId = null) => {
        const taken = await FoodItemBrand.exists({ nameNormalized: normalised(name), deletedAt: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
        if (taken) throw ApiError.conflict('A brand with this name already exists');
    };

    r.get('/item-brands', need('foods'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { deletedAt: null };
        const st = qs(req.query, 'status', 12);
        if (st === 'active' || st === 'inactive') filter.status = st;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.name = search;
        const [rows, total] = await Promise.all([
            FoodItemBrand.find(filter).sort({ sortOrder: 1, name: 1 }).skip(skip).limit(limit).lean(),
            FoodItemBrand.countDocuments(filter),
        ]);
        const counts = await dishCounts(rows.map((b) => b._id));
        ok(res, { brands: rows.map((b) => present(b, counts.get(String(b._id)) || 0)), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    r.post('/item-brands', need('foods', 'write'), asyncHandler(async (req, res) => {
        needWholeCatalogue(req);
        const b = parse(createSchema, req.body);
        await assertNameFree(b.name);
        let doc;
        try { doc = await FoodItemBrand.create(pickBrand(b)); } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A brand with this name already exists');
            throw err;
        }
        await recordAudit(req, 'itemBrand.create', { entity: 'itemBrand', entityId: doc._id, after: { name: doc.name } });
        ok(res, { brand: present(doc.toObject()) }, 'Brand created', 201);
    }));

    r.get('/item-brands/:id', need('foods'), asyncHandler(async (req, res) => {
        const b = await load(req.params.id);
        const counts = await dishCounts([b._id]);
        ok(res, { brand: present(b, counts.get(String(b._id)) || 0) });
    }));

    r.patch('/item-brands/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        needWholeCatalogue(req);
        const b = parse(patchSchema, req.body);
        const before = await load(req.params.id);
        const set = pickBrand(b);
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        if (set.name !== undefined) {
            if (normalised(set.name) !== before.nameNormalized) await assertNameFree(set.name, before._id);
            set.nameNormalized = normalised(set.name); // findOneAndUpdate skips the "validate" hook that normally sets it
        }
        let doc;
        try {
            doc = await FoodItemBrand.findOneAndUpdate({ _id: before._id, deletedAt: null }, { $set: set }, { new: true, runValidators: true });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A brand with this name already exists');
            throw err;
        }
        if (!doc) throw ApiError.notFound('Brand not found');
        await recordAudit(req, 'itemBrand.update', { entity: 'itemBrand', entityId: before._id, before: Object.fromEntries(Object.keys(set).map((k) => [k, before[k]])), after: set });
        const counts = await dishCounts([doc._id]);
        ok(res, { brand: present(doc.toObject(), counts.get(String(doc._id)) || 0) }, 'Brand updated');
    }));

    r.delete('/item-brands/:id', need('foods', 'write'), asyncHandler(async (req, res) => {
        needWholeCatalogue(req);
        const before = await load(req.params.id);
        const used = await FoodItem.countDocuments({ itemBrandId: before._id });
        if (used > 0) throw ApiError.conflict(`${used} dish${used === 1 ? '' : 'es'} use this brand. Switch the brand off instead, or change those dishes first.`, { code: 'BRAND_IN_USE', details: { dishes: used } });
        await FoodItemBrand.updateOne({ _id: before._id, deletedAt: null }, { $set: { deletedAt: new Date() } });
        await recordAudit(req, 'itemBrand.delete', { entity: 'itemBrand', entityId: before._id, before: { name: before.name } });
        ok(res, null, 'Brand removed');
    }));

    return r;
};
