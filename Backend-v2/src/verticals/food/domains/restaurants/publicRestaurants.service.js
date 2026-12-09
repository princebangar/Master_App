import { openingStatus, pauseStatus } from '../../../../core/hours/openingHours.js';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { haversineKm } from '../../../../core/zones/geo.js';
import { FoodRestaurant } from './restaurant.model.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodItemBrand } from '../menu/itemBrand.model.js';
import { LIVE as LIVE_BRAND, activeBrandsById, brandView } from '../menu/itemBrands.js';
import { FoodCategory } from '../menu/category.model.js';
import { FoodAddon } from '../menu/addon.model.js';
import { FoodOffer } from '../offers/offers.models.js';
import { isFoodAvailableNow, describeTodaysWindow, describeServing } from '../menu/availability.js';
import { getLiveBogoOffersByItem, describeBogoBadge } from '../offers/bogo.service.js';
import { LandingSettings } from '../../../../core/content/cms.models.js';
import { applyComboVisibility } from '../menu/comboService.js';
import { readStore99, store99PriceOf } from '../menu/store99.js';
import { ttlMemo } from '../../../../platform/cache/ttlMemo.js';
import { loadCoverage, servesPoint, distanceTo, OUT_OF_SERVICE_MESSAGE } from './coverage.js';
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
    + 'diningSettings priceIncludesGst serviceRadiusKm rushMode outletTimings pausedUntil timezone holidays';

const esc = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v ?? '')) && String(v).length === 24;
const clampInt = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(Number(v)) || d));
const slugOf = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
/** "chic dum" -> [/chic/i, /dum/i]: every word must match somewhere, in any order, partial words included. Capped so a long paste cannot become a heavy query. */
const tokensOf = (s) => String(typeof s === 'string' ? s : '').trim().slice(0, 60).split(/\s+/).filter(Boolean).slice(0, 5).map((w) => new RegExp(esc(w), 'i'));
const dietOf = (q) => {
    const v = String(q.diet ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return v === 'veg' ? 'Veg' : v === 'nonveg' ? 'Non-Veg' : null;
};
/** Taking orders right now: the shop switch, a pause, and the opening hours in the restaurant's own clock. */
const openNow = (r, at = new Date()) => r.isAcceptingOrders !== false && !pauseStatus(r, at).paused && openingStatus(r, at).open;

const shape = (r, from = null, at = new Date()) => {
    const coords = r.location?.coordinates;
    const out = {
        ...r, id: String(r._id), restaurantId: String(r._id), name: r.restaurantName, slug: slugOf(r.restaurantName),
        isOpen: r.isAcceptingOrders !== false,
    };
    // Inside the owner's opening hours too: closed at 3am even if the shop switch is on. `opensAt` tells the customer when to come back.
    const brk = pauseStatus(r, at);
    if (brk.paused) { out.isOpen = false; out.isPaused = true; out.pausedUntil = brk.until; out.backAt = brk.backAt; } else delete out.pausedUntil;
    const hours = openingStatus(r, at);
    if (!hours.open) { out.isOpen = false; out.closedForHours = true; if (hours.opensAt) out.opensAt = hours.opensAt; }
    // Rush mode: customers are told the kitchen is busy, so the time grows by the owner's extra minutes. The stored time is untouched.
    if (r.rushMode?.active === true) {
        const base = Number.isFinite(r.estimatedDeliveryTimeMinutes) ? r.estimatedDeliveryTimeMinutes : Number.parseInt(String(r.estimatedDeliveryTime || ''), 10);
        const extra = r.rushMode.extraMinutes ?? 15;
        out.isRush = true;
        out.rushExtraMinutes = extra;
        if (Number.isFinite(base)) { out.estimatedDeliveryTimeMinutes = base + extra; out.estimatedDeliveryTime = `${base + extra} mins`; }
    }
    delete out.rushMode;
    if (from && Array.isArray(coords) && coords.length === 2) {
        out.distanceKm = Math.round(haversineKm(from.lat, from.lng, coords[1], coords[0]) * 100) / 100;
    }
    return out;
};

const parseFrom = (q) => {
    const lat = Number(q.lat); const lng = Number(q.lng);
    return q.lat != null && q.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
};

export const createPublicRestaurants = ({ now = () => new Date() } = {}) => {
    const findOne_ = async (idOrSlug) => {
        const key = String(idOrSlug ?? '').trim();
        if (!key) throw ApiError.notFound('Restaurant not found');
        const filter = isId(key) ? { _id: key } : { restaurantNameNormalized: key.toLowerCase().replace(/-/g, ' ') };
        const r = await FoodRestaurant.findOne({ ...filter, status: 'approved' }).select(PUBLIC_FIELDS).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };
    const find = ttlMemo(10_000, findOne_); // a restaurant is opened with 3 calls (detail, menu, timings): one lookup serves them

    /**
     * GET /restaurants  ?lat&lng (the customer's delivery point)  ?zoneId  ?search  ?cuisine  ?pureVeg  ?open=true  ?page ?limit
     * With a point, only restaurants that really serve it are returned (zone + delivery radius, the same rules as checkout),
     * open ones first and nearest first. A point outside every zone gets an empty list and serviceable:false with a message.
     */
    const list = async (q = {}) => {
        const page = clampInt(q.page, 1, 1, 10_000);
        const limit = clampInt(q.limit, 20, 1, 500);
        const filter = { status: 'approved' };
        const from = parseFrom(q);
        const coverage = await loadCoverage(from);
        if (coverage.applies && coverage.outside) {
            return { restaurants: [], serviceable: false, message: OUT_OF_SERVICE_MESSAGE, zoneId: null, pagination: { total: 0, page, limit, pages: 1 } };
        }
        if (coverage.applies) filter.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) filter.zoneId = q.zoneId;
        const tokens = tokensOf(q.search);
        if (tokens.length) filter.$and = tokens.map((t) => ({ $or: [{ restaurantName: t }, { cuisines: t }] }));
        if (typeof q.cuisine === 'string' && q.cuisine.trim()) filter.cuisines = new RegExp(`^${esc(q.cuisine.trim().slice(0, 40))}$`, 'i');
        if (q.pureVeg === 'true' || q.pureVeg === true) filter.pureVegRestaurant = true;
        const onlyOpen = q.open === 'true' || q.open === true;

        if (!from) {
            const [rows, total] = await Promise.all([
                FoodRestaurant.find(filter).select(PUBLIC_FIELDS).sort({ isAcceptingOrders: -1, rating: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
                FoodRestaurant.countDocuments(filter),
            ]);
            const shaped = rows.map((r) => shape(r, null, now())).filter((r) => !onlyOpen || r.isOpen);
            return { restaurants: shaped, serviceable: true, zoneId: null, pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } };
        }
        // A point: judge coverage here (it needs the distance), then order and page the result.
        const rows = await FoodRestaurant.find(filter).select(PUBLIC_FIELDS).limit(1000).lean();
        const shaped = rows.filter((r) => servesPoint(coverage, r)).map((r) => shape(r, from, now())).filter((r) => !onlyOpen || r.isOpen);
        shaped.sort((a, b) => (b.isOpen === true) - (a.isOpen === true) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || (Number(b.rating) || 0) - (Number(a.rating) || 0));
        const total = shaped.length;
        // Every cuisine across ALL pages (with a picture), so the app's category circles do not change as more pages load.
        const seen = new Map();
        for (const r of shaped) for (const c of r.cuisines || []) if (c && !seen.has(c)) seen.set(c, r.profileImage || r.coverImage || '');
        const cuisines = [...seen].map(([name, image]) => ({ name, image })).sort((a, b) => a.name.localeCompare(b.name));
        return {
            restaurants: shaped.slice((page - 1) * limit, page * limit), serviceable: true, zoneId: coverage.zoneId, cuisines,
            pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
        };
    };

    const detail = async (idOrSlug, q = {}) => shape(await find(idOrSlug), parseFrom(q), now());

    const toMenuItem = (it) => ({
        ...it, id: String(it._id), images: photosOf(it),
        isAvailable: it.isActive !== false && it.isAvailable !== false && isFoodAvailableNow(it, now()),
        // why a greyed-out dish is not orderable right now: "served at Breakfast", "available 08:00-11:30 on Monday"
        servingLabel: describeServing(it) || describeTodaysWindow(it.availabilitySchedule, now()),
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
        const items = await applyComboVisibility(await FoodItem.find({ restaurantId: r._id, isActive: { $ne: false }, approvalStatus: 'approved' })
            .select('-petpoojaItemId -rejectionReason -requestedAt -approvedAt -rejectedAt').sort({ name: 1 }).lean());
        const bogo = await getLiveBogoOffersByItem([r._id], now()); // the dish's "Buy 1 Get 1 Free" badge, as the dish feed sends it
        const catIds = [...new Set(items.map((i) => i.categoryId && String(i.categoryId)).filter(Boolean))];
        const cats = await FoodCategory.find({ _id: { $in: catIds } }).select('name parentId sortOrder isActive').lean();
        const parentIds = [...new Set(cats.map((c) => c.parentId && String(c.parentId)).filter(Boolean))];
        const parents = parentIds.length ? await FoodCategory.find({ _id: { $in: parentIds } }).select('name sortOrder isActive').lean() : [];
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
        const rows = await FoodAddon.find({ restaurantId: r._id, approvalStatus: 'approved', isDeleted: { $ne: true }, isAvailable: { $ne: false }, published: { $ne: null } }).lean();
        const list_ = rows.map((a) => ({ id: String(a._id), _id: a._id, name: a.published.name, price: a.published.price, description: a.published.description || '', image: a.published.image || '' }));
        return { addons: list_ };
    };

    const deals = async () => {
        const at = now();
        const rows = await FoodOffer.find({
            status: 'active', showInCart: { $ne: false },
            $and: [{ $or: [{ startDate: null }, { startDate: { $exists: false } }, { startDate: { $lte: at } }] }, { $or: [{ endDate: null }, { endDate: { $exists: false } }, { endDate: { $gte: at } }] }],
        }).select('couponCode discountType discountValue customerScope restaurantScope restaurantId minOrderValue maxDiscount endDate showInCart').lean();
        return { allOffers: rows.map((o) => ({ ...o, id: String(o._id) })) };
    };

    /**
     * GET /search/unified  ?q  ?lat&lng (or ?zoneId)  ?diet=veg|nonveg  ?categoryId  ?page ?limit
     * Matches dish names, dish categories, restaurant names and cuisines; every typed word must match (partial words, any
     * order, any case). Only restaurants that serve the customer's point; dishes only when they can be ordered right now
     * (open restaurant, in the serving window, in stock). Closed restaurants are still listed, flagged, after the open ones.
     * `restaurants` holds both kinds of row (matchType 'restaurant' | 'food'); `pagination.hasMore` drives "load more".
     */
    const search = async (q = {}) => {
        const page = clampInt(q.page, 1, 1, 1000);
        const limit = clampInt(q.limit, 20, 1, 50);
        const terms = tokensOf(q.q);
        const empty = { restaurants: [], pagination: { total: 0, page, limit, hasMore: false } };
        if (!terms.length) return empty;
        const from = parseFrom(q);
        const coverage = await loadCoverage(from);
        if (coverage.applies && coverage.outside) return { ...empty, serviceable: false, message: OUT_OF_SERVICE_MESSAGE };
        const base = { status: 'approved' };
        if (coverage.applies) base.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) base.zoneId = q.zoneId;
        const diet = dietOf(q);
        const at = now();

        const nameRows = await FoodRestaurant.find({ ...base, $and: terms.map((t) => ({ $or: [{ restaurantName: t }, { cuisines: t }] })) }).select(PUBLIC_FIELDS).limit(60).lean();
        // dishes: matched by name or category, or every dish of a restaurant whose name matches is NOT pulled in (that would flood the list)
        const dishFilter = {
            approvalStatus: 'approved', isActive: { $ne: false }, isAvailable: { $ne: false },
            $and: terms.map((t) => ({ $or: [{ name: t }, { categoryName: t }] })),
            ...(diet ? { foodType: diet } : {}),
            ...(isId(q.categoryId) ? { categoryId: q.categoryId } : {}),
        };
        const dishes = await FoodItem.find(dishFilter)
            .select('-petpoojaItemId -rejectionReason -requestedAt -approvedAt -rejectedAt').limit(300).lean()
            .then(applyComboVisibility);
        const ownerIds = [...new Set(dishes.map((d) => String(d.restaurantId)))];
        const owners = ownerIds.length ? await FoodRestaurant.find({ ...base, _id: { $in: ownerIds } }).select(PUBLIC_FIELDS).lean() : [];
        const ownerById = new Map(owners.filter((o) => servesPoint(coverage, o)).map((o) => [String(o._id), o]));

        const restaurantRows = nameRows.filter((r) => servesPoint(coverage, r)).map((r) => ({ ...shape(r, from, now()), matchType: 'restaurant' }));
        const dishRows = dishes
            .filter((d) => ownerById.has(String(d.restaurantId)) && isFoodAvailableNow(d, at))
            .map((d) => ({ d, o: shape(ownerById.get(String(d.restaurantId)), from, at) }))
            .filter(({ o }) => o.isOpen)
            .map(({ d, o }) => ({
                ...o, matchType: 'food', dishId: String(d._id), dishName: d.name,
                dish: toMenuItem(d),
            }));
        // a veg search should not list a restaurant just because its name matched, unless the restaurant is pure veg
        const visibleRestaurants = diet === 'Veg' ? restaurantRows.filter((r) => r.pureVegRestaurant === true) : restaurantRows;
        const rank = (row) => {
            const n = String(row.matchType === 'food' ? row.dishName : row.name || '').toLowerCase();
            const first = String(q.q || '').trim().toLowerCase().split(/\s+/)[0] || '';
            return (n.startsWith(first) ? 0 : 1);
        };
        const all = [...visibleRestaurants, ...dishRows]
            .sort((a, b) => (b.isOpen === true) - (a.isOpen === true) || rank(a) - rank(b) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
        const total = all.length;
        const slice = all.slice((page - 1) * limit, page * limit);
        return { restaurants: slice, serviceable: true, pagination: { total, page, limit, hasMore: page * limit < total } };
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
        const rFilter = { status: 'approved', deletedAt: null };
        const coverage = await loadCoverage(parseFrom(q));
        if (coverage.applies && coverage.outside) return { foods: [], total: 0, serviceable: false, message: OUT_OF_SERVICE_MESSAGE };
        if (coverage.applies) rFilter.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) rFilter.zoneId = q.zoneId;
        const diet = dietOf(q);
        const activeOnly = q.activeOnly === 'true' || q.activeOnly === true;
        const terms = tokensOf(q.q);
        const allRests = await FoodRestaurant.find(rFilter)
            .select('_id restaurantName zoneId profileImage rating isAcceptingOrders location serviceRadiusKm openingTime closingTime openDays outletTimings pausedUntil timezone holidays').lean();
        // Only restaurants that serve the customer's point, and (for the live feed) only the ones taking orders right now.
        const rests = allRests.filter((r) => servesPoint(coverage, r) && (!activeOnly || openNow(r, now())));
        if (!rests.length) return { foods: [], total: 0, serviceable: true };
        const byId = new Map(rests.map((r) => [String(r._id), r]));
        const filter = { restaurantId: { $in: rests.map((r) => r._id) }, approvalStatus: 'approved', isActive: { $ne: false } };
        if (diet) filter.foodType = diet;
        if (isId(q.brandId)) filter.itemBrandId = new mongoose.Types.ObjectId(String(q.brandId)); // "Shop by brand": one brand's dishes
        if (terms.length) {
            // every typed word must match the dish, its category or its restaurant
            const byName = rests.filter((r) => terms.every((t) => t.test(r.restaurantName || ''))).map((r) => r._id);
            filter.$and = [...(filter.$and || []), { $or: [{ $and: terms.map((t) => ({ $or: [{ name: t }, { categoryName: t }] })) }, { restaurantId: { $in: byName } }] }];
        }
        if (activeOnly) filter.isAvailable = { $ne: false };
        const raw = String(q.categorySlug || q.category || '').trim().toLowerCase().slice(0, 60);
        if (raw && raw !== 'all') {
            const normal = raw.replace(/&/g, ' and ').replace(/-/g, ' ').trim();
            const words = [...new Set([raw, normal, ...normal.split(/\s+/).filter((w) => w.length > 1)])];
            filter.$or = words.flatMap((w) => [{ name: new RegExp(esc(w), 'i') }, { categoryName: new RegExp(esc(w), 'i') }]);
        }
        if (is99) Object.assign(filter, { showIn99Store: true, ninetyNineStoreExcluded: { $ne: true } });
        const store = is99 ? await readStore99() : null;
        if (is99 && !store.active) return { foods: [], total: 0, store };
        const rows = await applyComboVisibility(await FoodItem.find(filter).select('-petpoojaItemId -rejectionReason -requestedAt -approvedAt -rejectedAt')
            .sort({ createdAt: -1 }).limit(is99 || isU250 ? Math.max(limit, 2000) : limit).lean());
        const bogo = await getLiveBogoOffersByItem(rests.map((r) => r._id), now());
        const brandOf = await activeBrandsById(rows.map((f) => f.itemBrandId)); // a switched-off or removed brand shows no label
        const at = now();
        const priceOf = (f) => {
            const sizes = f.variantsEnabled === false ? [] : (f.variants || []).filter((v) => Number.isFinite(Number(v.price)));
            return sizes.length ? Math.min(...sizes.map((v) => Number(v.price))) : Number(f.price) || 0;
        };
        const foods = rows.map((f) => {
            const r = byId.get(String(f.restaurantId));
            const shelfPrice = is99 ? store99PriceOf(f, store) : null;
            const price = shelfPrice ?? priceOf(f);
            const base = shelfPrice !== null ? Number(f.price) || price : Number(f.basePrice) || 0;
            return {
                id: String(f._id), _id: f._id, restaurantId: String(f.restaurantId), restaurantName: r?.restaurantName || '',
                restaurantIsOpen: r ? openNow(r, now()) : false, distanceKm: r ? distanceTo(coverage, r) : null,
                categoryId: f.categoryId ? String(f.categoryId) : null, categoryName: f.categoryName || '', category: f.categoryName || '',
                brandId: brandOf.has(String(f.itemBrandId)) ? String(f.itemBrandId) : null, brandName: brandOf.get(String(f.itemBrandId))?.name || '',
                name: f.name, description: f.description || '', price, basePrice: base || price,
                strikePrice: base > price ? base : null, discountPercent: Number(f.discountPercent) || 0,
                image: f.image || '', images: photosOf(f), foodType: f.foodType || 'Non-Veg',
                isAvailable: f.isAvailable !== false, isAvailableNow: f.isAvailable !== false && isFoodAvailableNow(f, at),
                availabilitySchedule: f.availabilitySchedule || null, availabilityWindowLabel: describeTodaysWindow(f.availabilitySchedule, at),
                availableDays: f.availableDays || [], mealTimes: f.mealTimes || [], servingLabel: describeServing(f),
                stockResumeAt: f.isAvailable === false && f.stockResumeAt && new Date(f.stockResumeAt) > at ? new Date(f.stockResumeAt).toISOString() : null,
                variantsEnabled: f.variantsEnabled !== false && (f.variants || []).length > 0,
                variants: f.variantsEnabled === false ? [] : (f.variants || []).map((v) => ({ ...v, id: String(v._id) })),
                addonIds: (f.addonIds || []).map(String), suggestedItemIds: (f.suggestedItemIds || []).map(String),
                showIn99Store: f.showIn99Store === true, store99Price: shelfPrice, normalPrice: shelfPrice !== null ? Number(f.price) || null : null, isCombo: f.isCombo === true, freeDelivery: f.freeDelivery === true,
                comboComponents: f.isCombo === true ? (f.comboComponents || []).map((c) => ({
                    itemId: String(c.itemId || ''), variantId: c.variantId ? String(c.variantId) : '', quantity: Number(c.quantity) || 1,
                    name: c.nameSnapshot || '', variantName: c.variantNameSnapshot || '', listUnitPrice: Number(c.listUnitPrice) || 0,
                })) : [],
                preparationTime: f.preparationTime || '', bogo: describeBogoBadge(bogo, f._id),
            };
        }).filter((f) => (is99 ? f.store99Price !== null : isU250 ? f.price <= 250 : true))
            // the live feed shows only what can be ordered now: in its serving window, in stock, from an open restaurant
            .filter((f) => !activeOnly || (f.isAvailableNow && f.restaurantIsOpen))
            .slice(0, limit);
        return { foods, total: foods.length, serviceable: true, ...(is99 ? { store } : {}) };
    };

    /**
     * GET /public/item-brands: the brands the customer app shows ("Shop by brand"). Only ACTIVE brands that have at least one live dish
     * (approved, switched on) in a restaurant that serves the customer's point; `dishes` is how many. Same coverage rules as the dish feed.
     *   ?lat &lng (or ?zoneId)
     */
    const itemBrands = async (q = {}) => {
        const rFilter = { status: 'approved', deletedAt: null };
        const coverage = await loadCoverage(parseFrom(q));
        if (coverage.applies && coverage.outside) return { brands: [], total: 0, serviceable: false, message: OUT_OF_SERVICE_MESSAGE };
        if (coverage.applies) rFilter.zoneId = coverage.zoneId;
        else if (isId(q.zoneId)) rFilter.zoneId = q.zoneId;
        const all = await FoodRestaurant.find(rFilter).select('_id zoneId location serviceRadiusKm').lean();
        const rests = all.filter((r) => servesPoint(coverage, r));
        if (!rests.length) return { brands: [], total: 0, serviceable: true };
        const counts = await FoodItem.aggregate([
            { $match: { restaurantId: { $in: rests.map((r) => r._id) }, approvalStatus: 'approved', isActive: { $ne: false }, itemBrandId: { $ne: null } } },
            { $group: { _id: '$itemBrandId', dishes: { $sum: 1 } } },
        ]);
        const byCount = new Map(counts.map((c) => [String(c._id), c.dishes]));
        const rows = await FoodItemBrand.find({ _id: { $in: counts.map((c) => c._id) }, ...LIVE_BRAND }).sort({ sortOrder: 1, name: 1 }).lean();
        const brands = rows.map((b) => brandView(b, { dishes: byCount.get(String(b._id)) || 0 }));
        return { brands, total: brands.length, serviceable: true };
    };

    // These public reads are the same for every customer and change only when a partner or admin edits something, so each is kept for
    // a few seconds in this process and a burst of identical calls (every phone opening Home) shares one database round trip.
    // A dish going out of stock shows within the TTL; checkout still validates stock and price on its own.
    return {
        list: ttlMemo(15_000, list), detail, menu: ttlMemo(15_000, menu), outletTimings, addons, deals: ttlMemo(30_000, deals),
        search: ttlMemo(15_000, search), publicFoods: ttlMemo(20_000, publicFoods), itemBrands: ttlMemo(20_000, itemBrands),
    };
};
