import { openingStatus, pauseStatus } from '../../../../core/hours/openingHours.js';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { haversineKm } from '../../../../core/zones/geo.js';
import { QCSeller } from './restaurant.model.js';
import { QCItem } from '../menu/food.model.js';
import { QCCategory } from '../menu/category.model.js';
import { QCOrder } from '../orders/order.model.js';
import { QCAddon } from '../menu/addon.model.js';
import { QCOffer } from '../offers/offers.models.js';
import { isQCAvailableNow, describeTodaysWindow } from '../menu/availability.js';
import { getLiveBogoOffersByItem, describeBogoBadge } from '../offers/bogo.service.js';
import { LandingSettings } from '../../../../core/content/cms.models.js';
import { applyComboVisibility } from '../menu/comboService.js';
import { ttlMemo } from '../../../../platform/cache/ttlMemo.js';
import { loadCoverage, servesPoint, OUT_OF_SERVICE_MESSAGE } from './coverage.js';
import { photosOf } from '../menu/pendingEdit.js';

/**
 * What a customer reads to start an order: the restaurants near them, one restaurant, its menu, its hours and add-ons,
 * the live coupons, and search. Public (no sign-in). Only APPROVED restaurants exist here; only approved, active dishes
 * are on a menu; a dish outside its serving window or switched off is shown as unavailable, not hidden, so the customer
 * sees why it cannot be added. Nothing private (owner phone, bank, documents, portal password) is ever returned.
 */
const PUBLIC_FIELDS = 'restaurantName cuisines pureVegRestaurant profileImage coverImage coverImages menuImages galleryImages '
    + 'rating totalRatings estimatedDeliveryTime estimatedDeliveryTimeMinutes offer featuredDish featuredPrice '
    + 'openingTime closingTime openDays isAcceptingOrders location zoneId addressLine1 addressLine2 area city state pincode landmark '
    + 'diningSettings priceIncludesGst serviceRadiusKm rushMode outletTimings pausedUntil';

const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v ?? '')) && String(v).length === 24;
const clampInt = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(Number(v)) || d));
const slugOf = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');

const shape = (r, from = null) => {
    const coords = r.location?.coordinates;
    const out = {
        ...r, id: String(r._id), restaurantId: String(r._id), name: r.restaurantName, slug: slugOf(r.restaurantName),
        isOpen: r.isAcceptingOrders !== false,
    };
    const brk = pauseStatus(r);
    if (brk.paused) { out.isOpen = false; out.isPaused = true; out.pausedUntil = brk.until; out.backAt = brk.backAt; } else delete out.pausedUntil;
    const hours = openingStatus(r);
    if (!hours.open) { out.isOpen = false; out.closedForHours = true; if (hours.opensAt) out.opensAt = hours.opensAt; }
    if (r.rushMode?.active === true) {
        const base = Number.isFinite(r.estimatedDeliveryTimeMinutes) ? r.estimatedDeliveryTimeMinutes : Number.parseInt(String(r.estimatedDeliveryTime || ''), 10);
        const extra = r.rushMode.extraMinutes ?? 15;
        out.isRush = true;
        out.rushExtraMinutes = extra;
        if (Number.isFinite(base)) { out.estimatedDeliveryTimeMinutes = base + extra; out.estimatedDeliveryTime = `${base + extra} mins`; }
    }
    delete out.rushMode;
    if (from && Array.isArray(coords) && coords.length === 2) {
        out.distanceKm = Math.round(haversineKm(from.lat, from.lng, coords[1], coords[0]) * 10) / 10;
    }
    return out;
};

const parseFrom = (q) => {
    const lat = Number(q.lat); const lng = Number(q.lng);
    return q.lat != null && q.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
};

// A store customers can see must be able to serve them: it needs a delivery zone and a position on the map (a store that only signed up and was approved has neither yet; the partner app tells it "Finish setup to show to customers").
const SERVABLE = { zoneId: { $ne: null }, 'location.coordinates.1': { $type: 'number' } };

export const createPublicRestaurants = ({ now = () => new Date() } = {}) => {
    const findOne_ = async (idOrSlug) => {
        const key = String(idOrSlug ?? '').trim();
        if (!key) throw ApiError.notFound('Restaurant not found');
        const filter = isId(key) ? { _id: key } : { restaurantNameNormalized: key.toLowerCase().replace(/-/g, ' ') };
        const r = await QCSeller.findOne({ ...filter, status: 'approved', ...SERVABLE }).select(PUBLIC_FIELDS).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };
    const find = ttlMemo(10_000, findOne_); // a store is opened with several calls: one lookup serves them

    /**
     * GET /restaurants  ?lat&lng (the customer's delivery point)  ?zoneId  ?search  ?open=true  ?page ?limit
     * With a point only the stores that serve it come back (zone + delivery radius, the same rules as checkout), open first and nearest
     * first; a point outside every zone gets an empty list and serviceable:false with a message.
     */
    const list = async (q = {}) => {
        const page = clampInt(q.page, 1, 1, 10_000);
        const limit = clampInt(q.limit, 20, 1, 500);
        const filter = { status: 'approved', ...SERVABLE };
        const from = parseFrom(q);
        const coverage = await loadCoverage(from);
        if (coverage.applies && coverage.outside) {
            return { restaurants: [], serviceable: false, message: OUT_OF_SERVICE_MESSAGE, zoneId: null, pagination: { total: 0, page, limit, pages: 1 } };
        }
        if (coverage.applies) filter.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) filter.zoneId = q.zoneId;
        if (typeof q.search === 'string' && q.search.trim()) {
            const re = new RegExp(esc(q.search.trim().slice(0, 60)), 'i');
            filter.$or = [{ restaurantName: re }, { cuisines: re }];
        }
        if (typeof q.cuisine === 'string' && q.cuisine.trim()) filter.cuisines = new RegExp(`^${esc(q.cuisine.trim().slice(0, 40))}$`, 'i');
        if (q.pureVeg === 'true' || q.pureVeg === true) filter.pureVegRestaurant = true;
        const onlyOpen = q.open === 'true' || q.open === true;
        if (!from) {
            const [rows, total] = await Promise.all([
                QCSeller.find(filter).select(PUBLIC_FIELDS).sort({ isAcceptingOrders: -1, rating: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
                QCSeller.countDocuments(filter),
            ]);
            return { restaurants: rows.map((r) => shape(r, null)).filter((r) => !onlyOpen || r.isOpen), serviceable: true, zoneId: null, pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
        }
        const rows = await QCSeller.find(filter).select(PUBLIC_FIELDS).limit(1000).lean();
        const shaped = rows.filter((r) => servesPoint(coverage, r)).map((r) => shape(r, from)).filter((r) => !onlyOpen || r.isOpen);
        shaped.sort((a, b) => (b.isOpen === true) - (a.isOpen === true) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || (Number(b.rating) || 0) - (Number(a.rating) || 0));
        const total = shaped.length;
        return { restaurants: shaped.slice((page - 1) * limit, page * limit), serviceable: true, zoneId: coverage.zoneId, pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
    };

    const detail = async (idOrSlug, q = {}) => shape(await find(idOrSlug), parseFrom(q));

    const toMenuItem = (it) => ({
        ...it, id: String(it._id), images: photosOf(it),
        isAvailable: it.isActive !== false && it.isAvailable !== false && isQCAvailableNow(it, now()),
        variants: it.variantsEnabled === false ? [] : (it.variants || []).map((v) => ({ ...v, id: String(v._id) })),
        // Old menu shape for a combo's parts (what the app lists under the combo).
        comboComponents: it.isCombo === true ? (it.comboComponents || []).map((c) => ({
            itemId: String(c.itemId || ''), variantId: c.variantId ? String(c.variantId) : '', quantity: Number(c.quantity) || 1,
            name: c.nameSnapshot || '', variantName: c.variantNameSnapshot || '', listUnitPrice: Number(c.listUnitPrice) || 0,
        })) : [],
        ...(it.isCombo === true ? { comboSaving: Math.max(0, Math.round(((Number(it.formulationStrikePrice) || 0) - (Number(it.price) || 0)) * 100) / 100) } : {}),
    });

    const menu = async (idOrSlug) => {
        const r = await find(idOrSlug);
        // Combos are dishes too; one whose parts left the menu is hidden, one with a part out of stock is greyed out.
        const items = await applyComboVisibility(await QCItem.find({ restaurantId: r._id, isActive: { $ne: false }, approvalStatus: 'approved' })
            .select('-petpoojaItemId -rejectionReason -requestedAt -approvedAt -rejectedAt').sort({ name: 1 }).lean());
        const bogo = await getLiveBogoOffersByItem([r._id], now()); // the dish's "Buy 1 Get 1 Free" badge, as the dish feed sends it
        const catIds = [...new Set(items.map((i) => i.categoryId && String(i.categoryId)).filter(Boolean))];
        const cats = await QCCategory.find({ _id: { $in: catIds } }).select('name parentId sortOrder isActive').lean();
        const parentIds = [...new Set(cats.map((c) => c.parentId && String(c.parentId)).filter(Boolean))];
        const parents = parentIds.length ? await QCCategory.find({ _id: { $in: parentIds } }).select('name sortOrder isActive').lean() : [];
        const catById = new Map([...cats, ...parents].map((c) => [String(c._id), c]));

        const sections = new Map(); // key -> { id, name, sortOrder, items, subsections: Map }
        const section = (key, name, sortOrder = 0) => {
            if (!sections.has(key)) sections.set(key, { id: key, name, sortOrder, items: [], subsections: new Map() });
            return sections.get(key);
        };
        for (const it of items) {
            const cat = it.categoryId ? catById.get(String(it.categoryId)) : null;
            // A deactivated category (or one inside a deactivated parent) takes its dishes off the customer menu.
            if (cat && (cat.isActive === false || (cat.parentId && catById.get(String(cat.parentId))?.isActive === false))) continue;
            const entry = { ...toMenuItem(it), bogo: describeBogoBadge(bogo, it._id) };
            if (!cat) { section('other', it.categoryName || 'Others', 9999).items.push(entry); continue; }
            const parent = cat.parentId ? catById.get(String(cat.parentId)) : null;
            if (!parent) { section(String(cat._id), cat.name, cat.sortOrder).items.push(entry); continue; }
            const s = section(String(parent._id), parent.name, parent.sortOrder);
            if (!s.subsections.has(String(cat._id))) s.subsections.set(String(cat._id), { id: String(cat._id), name: cat.name, items: [] });
            s.subsections.get(String(cat._id)).items.push(entry);
        }
        const out = [...sections.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
            .map(({ sortOrder, subsections, ...s }) => ({ ...s, subsections: [...subsections.values()] }));
        return { restaurant: { id: String(r._id), name: r.restaurantName }, menu: { sections: out } };
    };

    const outletTimings = async (idOrSlug) => {
        const r = await find(idOrSlug);
        const t = { openingTime: r.openingTime || '', closingTime: r.closingTime || '', openDays: r.openDays || [], isAcceptingOrders: r.isAcceptingOrders !== false };
        return { ...t, outletTimings: t };
    };

    const addons = async (idOrSlug) => {
        const r = await find(idOrSlug);
        const rows = await QCAddon.find({ restaurantId: r._id, approvalStatus: 'approved', isDeleted: { $ne: true }, isAvailable: { $ne: false }, published: { $ne: null } }).lean();
        const list_ = rows.map((a) => ({ id: String(a._id), _id: a._id, name: a.published.name, price: a.published.price, description: a.published.description || '', image: a.published.image || '' }));
        return { addons: list_ };
    };

    const deals = async () => {
        const at = now();
        const rows = await QCOffer.find({
            status: 'active', showInCart: { $ne: false },
            $and: [{ $or: [{ startDate: null }, { startDate: { $exists: false } }, { startDate: { $lte: at } }] }, { $or: [{ endDate: null }, { endDate: { $exists: false } }, { endDate: { $gte: at } }] }],
        }).select('couponCode discountType discountValue customerScope restaurantScope restaurantId minOrderValue maxDiscount endDate showInCart').lean();
        return { allOffers: rows.map((o) => ({ ...o, id: String(o._id) })) };
    };

    const search = async (q = {}) => {
        const term = typeof q.q === 'string' ? q.q.trim().slice(0, 60) : '';
        if (!term) return { restaurants: [] };
        const re = new RegExp(esc(term), 'i');
        const base = { status: 'approved', ...SERVABLE };
        const coverage = await loadCoverage(parseFrom(q));
        if (coverage.applies && coverage.outside) return { restaurants: [], serviceable: false, message: OUT_OF_SERVICE_MESSAGE };
        if (coverage.applies) base.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) base.zoneId = q.zoneId;
        const [rests, dishes] = await Promise.all([
            QCSeller.find({ ...base, $or: [{ restaurantName: re }, { cuisines: re }] }).select(PUBLIC_FIELDS).limit(30).lean(),
            QCItem.find({ name: re, isActive: { $ne: false }, approvalStatus: 'approved', ...(isId(q.categoryId) ? { categoryId: q.categoryId } : {}) }).select('name price image foodType restaurantId isCombo comboComponents isAvailable').limit(60).lean()
                .then(applyComboVisibility),
        ]);
        const owners = await QCSeller.find({ ...base, _id: { $in: [...new Set(dishes.map((d) => String(d.restaurantId)))] } }).select(PUBLIC_FIELDS).lean();
        const ownerById = new Map(owners.map((o) => [String(o._id), o]));
        const dishRows = dishes.filter((d) => ownerById.has(String(d.restaurantId))).map((d) => ({
            ...shape(ownerById.get(String(d.restaurantId))), matchType: 'food', dishId: String(d._id), dishName: d.name,
            dish: { id: String(d._id), name: d.name, price: d.price, image: d.image, foodType: d.foodType },
        }));
        return { restaurants: [...rests.map((r) => ({ ...shape(r), matchType: 'restaurant' })), ...dishRows] };
    };

    /**
     * GET /public/foods: the cross-restaurant dish feed (home category rails, the 99 store, under-250).
     *   ?zoneId  ?categorySlug|category (matched on dish and category name)  ?promo=99-store|switch99|store99|under-250  ?limit (1-1000, default 500)
     * Only approved, listed dishes of approved restaurants. Out-of-stock dishes are SENT (the app greys them out) and
     * `isAvailableNow` says whether the serving window is open. The 99 store is the admin's flag on the dish capped by the
     * landing page's price ceiling; under-250 is a pure price band. Price is what the customer pays (cheapest size for a
     * dish sold by sizes); strikePrice is the base price only when it is really higher.
     */
    const publicFoods = async (q = {}) => {
        const limit = clampInt(q.limit, 500, 1, 1000);
        const promo = String(q.promo || q.promoSlug || '').trim().toLowerCase();
        const is99 = ['switch99', '99-store', 'store99'].includes(promo);
        const isU250 = ['under-250', 'under250'].includes(promo);
        const rFilter = { status: 'approved', deletedAt: null, ...SERVABLE };
        // the customer's delivery point: only products of stores that serve it, exactly as the store list and search judge it
        const coverage = await loadCoverage(parseFrom(q));
        if (coverage.applies && coverage.outside) return { foods: [], total: 0, serviceable: false, message: OUT_OF_SERVICE_MESSAGE };
        if (coverage.applies) rFilter.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) rFilter.zoneId = q.zoneId;
        const rests = (await QCSeller.find(rFilter).select('_id restaurantName zoneId profileImage rating isAcceptingOrders location serviceRadiusKm').lean())
            .filter((r) => servesPoint(coverage, r));
        if (!rests.length) return { foods: [], total: 0 };
        const byId = new Map(rests.map((r) => [String(r._id), r]));
        const filter = { restaurantId: { $in: rests.map((r) => r._id) }, approvalStatus: 'approved', isActive: { $ne: false } };
        const raw = String(q.categorySlug || q.category || '').trim().toLowerCase().slice(0, 60);
        if (raw && raw !== 'all') {
            const normal = raw.replace(/&/g, ' and ').replace(/-/g, ' ').trim();
            const words = [...new Set([raw, normal, ...normal.split(/\s+/).filter((w) => w.length > 1)])];
            filter.$or = words.flatMap((w) => [{ name: new RegExp(esc(w), 'i') }, { categoryName: new RegExp(esc(w), 'i') }]);
        }
        if (is99) Object.assign(filter, { showIn99Store: true, ninetyNineStoreExcluded: { $ne: true } });
        const cap = is99 ? (Number((await LandingSettings.findById('landing').select('ninetyNineStoreMaxPrice').lean())?.ninetyNineStoreMaxPrice) || 99) : null;
        const rows = await applyComboVisibility(await QCItem.find(filter).select('-petpoojaItemId -rejectionReason -requestedAt -approvedAt -rejectedAt')
            .sort({ createdAt: -1 }).limit(is99 || isU250 ? Math.max(limit, 2000) : limit).lean());
        const bogo = await getLiveBogoOffersByItem(rests.map((r) => r._id), now());
        const at = now();
        const priceOf = (f) => {
            const sizes = f.variantsEnabled === false ? [] : (f.variants || []).filter((v) => Number.isFinite(Number(v.price)));
            return sizes.length ? Math.min(...sizes.map((v) => Number(v.price))) : Number(f.price) || 0;
        };
        const foods = rows.map((f) => {
            const r = byId.get(String(f.restaurantId));
            const price = priceOf(f);
            const base = Number(f.basePrice) || 0;
            return {
                id: String(f._id), _id: f._id, restaurantId: String(f.restaurantId), restaurantName: r?.restaurantName || '',
                restaurantIsOpen: r?.isAcceptingOrders !== false,
                categoryId: f.categoryId ? String(f.categoryId) : null, categoryName: f.categoryName || '', category: f.categoryName || '',
                name: f.name, description: f.description || '', price, basePrice: base || price,
                strikePrice: base > price ? base : null, discountPercent: Number(f.discountPercent) || 0,
                image: f.image || '', images: photosOf(f), foodType: f.foodType || 'Non-Veg',
                isAvailable: f.isAvailable !== false, isAvailableNow: f.isAvailable !== false && isQCAvailableNow(f, at),
                availabilitySchedule: f.availabilitySchedule || null, availabilityWindowLabel: describeTodaysWindow(f.availabilitySchedule, at),
                stockResumeAt: f.isAvailable === false && f.stockResumeAt && new Date(f.stockResumeAt) > at ? new Date(f.stockResumeAt).toISOString() : null,
                variantsEnabled: f.variantsEnabled !== false && (f.variants || []).length > 0,
                variants: f.variantsEnabled === false ? [] : (f.variants || []).map((v) => ({ ...v, id: String(v._id) })),
                addonIds: (f.addonIds || []).map(String), suggestedItemIds: (f.suggestedItemIds || []).map(String),
                showIn99Store: f.showIn99Store === true, isCombo: f.isCombo === true, freeDelivery: f.freeDelivery === true,
                comboComponents: f.isCombo === true ? (f.comboComponents || []).map((c) => ({
                    itemId: String(c.itemId || ''), variantId: c.variantId ? String(c.variantId) : '', quantity: Number(c.quantity) || 1,
                    name: c.nameSnapshot || '', variantName: c.variantNameSnapshot || '', listUnitPrice: Number(c.listUnitPrice) || 0,
                })) : [],
                isReturnable: f.isReturnable === true, returnDays: f.isReturnable === true ? Number(f.returnDays) || 0 : 0,
                preparationTime: f.preparationTime || '', bogo: describeBogoBadge(bogo, f._id),
            };
        }).filter((f) => (is99 ? f.price <= cap : isU250 ? f.price <= 250 : true)).slice(0, limit);
        return { foods, total: foods.length };
    };

    /**
     * GET /restaurants/:id/top-sellers  ?days (default 30, max 90)  ?limit (default 20, max 50)
     * What this store really sold: delivered orders in the last N days, items ranked by quantity sold. Cancelled, refunded and
     * still-open orders do not count. Returns { days, items: [{ itemId, sold, orders }] }, best seller first; ids only, the app
     * takes the product details from the menu it already has (and drops anything that is no longer on sale).
     */
    const topSellers = async (idOrSlug, q = {}) => {
        const r = await find(idOrSlug);
        const days = Math.min(90, Math.max(1, Math.floor(Number(q.days)) || 30));
        const limit = Math.min(50, Math.max(1, Math.floor(Number(q.limit)) || 20));
        const since = new Date(now().getTime() - days * 86_400_000);
        const rows = await QCOrder.aggregate([
            { $match: { restaurantId: r._id, orderStatus: 'delivered', createdAt: { $gte: since } } },
            { $unwind: '$items' },
            { $group: { _id: '$items.itemId', sold: { $sum: '$items.quantity' }, orders: { $addToSet: '$_id' } } },
            { $project: { sold: 1, orders: { $size: '$orders' } } },
            { $sort: { sold: -1, orders: -1, _id: 1 } },
            { $limit: limit },
        ]);
        return { days, items: rows.map((x) => ({ itemId: String(x._id), sold: x.sold, orders: x.orders })) };
    };

    // Same for every customer and changed only by a seller or admin: kept a few seconds, and a burst of identical calls shares one lookup.
    return {
        list: ttlMemo(15_000, list), detail, menu: ttlMemo(15_000, menu), outletTimings, addons, deals: ttlMemo(30_000, deals),
        search: ttlMemo(15_000, search), publicFoods: ttlMemo(20_000, publicFoods), topSellers: ttlMemo(60_000, topSellers),
    };
};
