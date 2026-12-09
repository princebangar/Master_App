import mongoose from 'mongoose';
import { FoodCategory } from './category.model.js';
import { FoodItem } from './food.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';

/**
 * What a CUSTOMER sees: the categories (and their sub-categories) that have something
 * orderable right now, in their zone.
 *
 * A category is listed when it is active, approved, global (a restaurant's private category
 * is not for customers), visible in the zone, AND at least one approved, active, available
 * dish of an approved restaurant in that zone sits in it. An empty shelf is not shown.
 *
 * SUB-CATEGORIES. `categories` holds the top level, each with its `subCategories`. A
 * category with a `parentId` is nested under its parent when the parent is itself listed;
 * otherwise it is promoted to the top level so it never silently vanishes (parent inactive,
 * unapproved, out of zone, deleted, or not a top-level category). A parent is listed when it
 * has dishes itself or when any child does.
 *
 * The response keeps the old flat-list shape and adds `parentId` and `subCategories`, so a
 * client that knows nothing about sub-categories keeps working.
 */

const APPROVED = [
    { approvalStatus: 'approved' },
    { approvalStatus: { $exists: false }, isApproved: { $ne: false } },
];
const GLOBAL = [{ restaurantId: { $exists: false } }, { restaurantId: null }];

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const asId = (v) => (v && mongoose.Types.ObjectId.isValid(String(v)) ? new mongoose.Types.ObjectId(String(v)) : null);

// A missing, non-numeric or zero value means "not given" and takes the default (what the
// old API did); a negative value is clamped up to the minimum.
const clampInt = (v, fallback, min, max) => Math.min(Math.max(parseInt(v, 10) || fallback, min), max);

const serialize = (c) => ({
    id: c._id,
    _id: c._id,
    name: c.name,
    image: c.image || '',
    type: c.type || '',
    foodTypeScope: c.foodTypeScope || 'Both',
    zoneId: c.zoneId || null,
    parentId: c.parentId || null,
    sortOrder: c.sortOrder || 0,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
});

const bySort = (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || new Date(b.createdAt) - new Date(a.createdAt);

export async function listPublicCategories(query = {}) {
    const limit = clampInt(query.limit, 1000, 1, 1000);
    const page = clampInt(query.page, 1, 1, 1_000_000);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
    const zoneId = typeof query.zoneId === 'string' ? asId(query.zoneId.trim()) : null;

    const restaurantFilter = { status: 'approved' };
    if (zoneId) restaurantFilter.zoneId = zoneId;
    const restaurantIds = await FoodRestaurant.distinct('_id', restaurantFilter);
    const empty = { categories: [], total: 0, page, limit };
    if (!restaurantIds.length) return empty;

    const stockedIds = await FoodItem.distinct('categoryId', {
        approvalStatus: 'approved',
        isActive: { $ne: false },
        isAvailable: { $ne: false },
        categoryId: { $ne: null },
        restaurantId: { $in: restaurantIds },
    });
    if (!stockedIds.length) return empty;

    // Every category a customer may see in this zone (stocked or not: a parent with no
    // dishes of its own still has to be found so its children can be nested under it).
    const zoneVisible = zoneId
        ? { $or: [{ zoneId }, { zoneId: { $exists: false } }, { zoneId: null }] }
        : { $or: [{ zoneId: { $exists: false } }, { zoneId: null }] };

    const visible = await FoodCategory.find({
        isActive: true,
        $and: [{ $or: GLOBAL }, { $or: APPROVED }, zoneVisible],
    })
        .select('name image type foodTypeScope zoneId parentId sortOrder createdAt updatedAt')
        .lean();

    const stocked = new Set(stockedIds.map(String));
    const byId = new Map(visible.map((c) => [String(c._id), c]));

    // Two levels only. A category is a child when its parent is a visible TOP-LEVEL
    // category other than itself; anything else (no parent, missing parent, self-parent,
    // a parent that is itself a child, a cycle) is top level.
    const isTop = (c) => {
        const pid = c.parentId ? String(c.parentId) : '';
        if (!pid || pid === String(c._id)) return true;
        const parent = byId.get(pid);
        if (!parent) return true;
        const grand = parent.parentId ? String(parent.parentId) : '';
        return Boolean(grand && grand !== String(parent._id) && byId.has(grand));
    };

    const tops = visible.filter(isTop);
    const childrenOf = new Map();
    for (const c of visible) {
        if (isTop(c)) continue;
        const pid = String(c.parentId);
        if (!childrenOf.has(pid)) childrenOf.set(pid, []);
        childrenOf.get(pid).push(c);
    }

    const term = search ? new RegExp(escapeRegex(search), 'i') : null;
    const nodes = [];
    for (const top of tops) {
        const kids = (childrenOf.get(String(top._id)) || [])
            .filter((k) => stocked.has(String(k._id)))
            .sort(bySort);
        const selfStocked = stocked.has(String(top._id));
        if (!selfStocked && !kids.length) continue;

        let shownKids = kids;
        if (term) {
            // A matching parent keeps all its children; otherwise only matching children
            // survive, and the parent is listed for them.
            if (!term.test(top.name)) {
                shownKids = kids.filter((k) => term.test(k.name));
                if (!shownKids.length) continue;
            }
        }
        nodes.push({ ...serialize(top), subCategories: shownKids.map(serialize) });
    }

    nodes.sort(bySort);
    const total = nodes.length;
    const start = (page - 1) * limit;
    return { categories: nodes.slice(start, start + limit), total, page, limit };
}
