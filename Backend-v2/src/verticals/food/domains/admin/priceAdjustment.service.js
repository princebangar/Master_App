import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { zoneScope } from '../../../../core/identity/adminGuard.js';
import { LandingSettings } from '../../../../core/content/cms.models.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodCategory } from '../menu/category.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodZone } from './pricingConfig.models.js';
import { FoodPriceAdjustment, FoodPriceAdjustmentSnapshot } from './priceAdjustment.models.js';

/**
 * Global menu price adjustment: raise or cut the prices of many dishes at once.
 *
 * WHAT A RUN DOES. It multiplies a dish's charged price, its base price and every size's price and base price by one factor
 * (1 + percent / 100), each rounded to paise, so whatever relationship the dish had between base, discount and charged price
 * (a 20%-off dish stays 20% off) is kept. It never writes a price at or below zero, and it never touches combos (their price
 * is set by their parts), dishes that are not approved, or dishes of a deleted restaurant.
 *
 * GUARD RAILS (this changes what customers pay):
 *   - one run moves prices by -50% .. +100% at most; a dish's NET adjustment (all runs together, tracked in its
 *     formulationMarkupPercent / formulationDiscountPercent) must stay within -90% .. +300%, or that dish is skipped;
 *   - preview before apply; apply needs an idempotency key, so a double click or a retry is the same run, never two;
 *   - every dish is updated with one conditional write (price AND updatedAt must still be what was read), so a dish the
 *     restaurant edited a moment ago is skipped, not overwritten; the count of skipped dishes is reported;
 *   - the prior state of every dish is snapshotted BEFORE the write, and a revert restores exactly that snapshot (never
 *     recomputes), only for a dish still holding what the run wrote;
 *   - only the most recent un-reverted run over a menu can be reverted, because restoring an older snapshot would erase newer
 *     runs; revert those first.
 */
export const MIN_PERCENT = -50;
export const MAX_PERCENT = 100;
export const NET_MIN = -90;
export const NET_MAX = 300;
const MIN_PRICE = 0.01;
const CHUNK = 500;
const APPLYING_STALE_MS = 10 * 60_000;

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const same = (a, b) => (a == null && b == null) || Number(a) === Number(b);

/** The net adjustment a dish carries from all runs together, as one signed percent. */
export const netPercentOf = (dish) => {
    const m = Number(dish?.formulationMarkupPercent) || 0;
    const d = Number(dish?.formulationDiscountPercent) || 0;
    return r2(((1 + m / 100) * (1 - d / 100) - 1) * 100);
};

/**
 * What a run would write for one dish, or null when the dish is left alone. Pure.
 * @returns {{ set: object, after: object, net: number } | { skip: 'price'|'limit' }}
 */
export const scaleDish = (dish, factor) => {
    const price0 = Number(dish.price);
    if (!(price0 > 0)) return { skip: 'price' };
    const net = r2(((1 + netPercentOf(dish) / 100) * factor - 1) * 100);
    if (net < NET_MIN || net > NET_MAX) return { skip: 'limit' };

    const scale = (v) => Math.max(MIN_PRICE, r2(Number(v) * factor));
    const price = scale(price0);
    const hasBase = Number(dish.basePrice) > 0;
    const basePrice = hasBase ? scale(dish.basePrice) : null;
    const variants = (dish.variants || []).map((v) => ({
        ...v,
        price: Number(v.price) > 0 ? scale(v.price) : v.price,
        basePrice: Number(v.basePrice) > 0 ? scale(v.basePrice) : (v.basePrice ?? null),
    }));
    const markup = net > 0 ? net : 0;
    const discount = net < 0 ? r2(-net) : 0;
    const set = { price, variants, formulationMarkupPercent: markup, formulationDiscountPercent: discount };
    if (hasBase) set.basePrice = basePrice;
    return {
        set,
        net,
        after: { price, basePrice: hasBase ? basePrice : (dish.basePrice ?? null), formulationMarkupPercent: markup, formulationDiscountPercent: discount, variants: variants.map((v) => ({ _id: v._id, price: v.price, basePrice: v.basePrice ?? null })) },
    };
};

/** Same fingerprint for the same request, whatever the key order. */
const hashOf = (obj) => crypto.createHash('sha256').update(JSON.stringify(Object.keys(obj).sort().map((k) => [k, obj[k] ?? null]))).digest('hex');

export const createPriceAdjustments = ({ now = () => new Date() } = {}) => {
    /** The dishes a request covers, and a label for the history. Zone-limited admins are confined to their zones. */
    const resolveScope = async (req, { restaurantId, zoneId, categoryId } = {}) => {
        const zones = zoneScope(req); // null = every zone
        const scope = { restaurantId: null, restaurantName: 'All restaurants', zoneId: null, zoneName: '', categoryId: null, categoryName: '' };
        const restaurantFilter = { deletedAt: null };
        if (zones) restaurantFilter.zoneId = { $in: zones };

        if (zoneId) {
            if (!isId(zoneId)) throw ApiError.badRequest('Invalid zone');
            const zone = await FoodZone.findById(zoneId).select('name').lean();
            if (!zone) throw ApiError.notFound('Zone not found');
            if (zones && !zones.some((z) => String(z) === String(zoneId))) throw ApiError.forbidden('That zone is outside your area');
            scope.zoneId = zone._id; scope.zoneName = zone.name || '';
            restaurantFilter.zoneId = zone._id;
        }
        if (restaurantId) {
            if (!isId(restaurantId)) throw ApiError.badRequest('Invalid restaurant');
            const r = await FoodRestaurant.findOne({ _id: oid(restaurantId), ...restaurantFilter }).select('restaurantName').lean();
            if (!r) throw ApiError.notFound('Restaurant not found');
            scope.restaurantId = r._id; scope.restaurantName = r.restaurantName || 'Unnamed restaurant';
            restaurantFilter._id = r._id;
        }
        const dishFilter = { isCombo: { $ne: true }, approvalStatus: 'approved', price: { $gt: 0 } };
        if (categoryId) {
            if (!isId(categoryId)) throw ApiError.badRequest('Invalid category');
            const cat = await FoodCategory.findById(categoryId).select('name').lean();
            if (!cat) throw ApiError.notFound('Category not found');
            const kids = await FoodCategory.distinct('_id', { parentId: cat._id });
            scope.categoryId = cat._id; scope.categoryName = cat.name || '';
            dishFilter.categoryId = { $in: [cat._id, ...kids] };
        }
        const restaurantIds = await FoodRestaurant.distinct('_id', restaurantFilter);
        dishFilter.restaurantId = { $in: restaurantIds };
        return { scope, dishFilter, restrictedToZones: Boolean(zones) };
    };

    const dishFields = 'name restaurantId price basePrice variants formulationMarkupPercent formulationDiscountPercent updatedAt showIn99Store';

    const checkPercent = (percent) => {
        const p = Number(percent);
        if (!Number.isFinite(p) || p === 0) throw ApiError.badRequest('Enter a percent other than 0');
        if (p < MIN_PERCENT || p > MAX_PERCENT) throw ApiError.badRequest(`Percent must be between ${MIN_PERCENT} and ${MAX_PERCENT}`);
        return r2(p);
    };

    // ------------------------------------------------------------------------------------------------ preview
    const preview = async (req, { percent, restaurantId, zoneId, categoryId }) => {
        const p = checkPercent(percent);
        const factor = 1 + p / 100;
        const { scope, dishFilter } = await resolveScope(req, { restaurantId, zoneId, categoryId });
        const ceiling = Number((await LandingSettings.findById('landing').select('ninetyNineStoreMaxPrice').lean())?.ninetyNineStoreMaxPrice) || 99;

        let itemCount = 0; let itemsSkipped = 0; let itemsOverLimit = 0; let sizes = 0; let leaving99 = 0; let joining99 = 0;
        const samples = [];
        const names = new Map();
        const cursor = FoodItem.find(dishFilter).select(dishFields).sort({ name: 1, _id: 1 }).lean().cursor();
        for await (const dish of cursor) {
            const out = scaleDish(dish, factor);
            if (out.skip) { itemsSkipped += 1; if (out.skip === 'limit') itemsOverLimit += 1; continue; }
            itemCount += 1; sizes += (dish.variants || []).length;
            if (dish.showIn99Store && Number(dish.price) <= ceiling && out.set.price > ceiling) leaving99 += 1;
            if (dish.showIn99Store && Number(dish.price) > ceiling && out.set.price <= ceiling) joining99 += 1;
            if (samples.length < 5) {
                const rid = String(dish.restaurantId);
                if (!names.has(rid)) names.set(rid, (await FoodRestaurant.findById(dish.restaurantId).select('restaurantName').lean())?.restaurantName || '');
                samples.push({ name: dish.name, restaurantName: names.get(rid), current: dish.price, next: out.set.price, currentBase: dish.basePrice ?? null, nextBase: out.set.basePrice ?? null, sizes: (dish.variants || []).length });
            }
        }
        return { percent: p, factor, scope, itemCount, sizeCount: sizes, itemsSkipped, itemsOverLimit, store99: { ceiling, leaving: leaving99, joining: joining99 }, samples, limits: { minPercent: MIN_PERCENT, maxPercent: MAX_PERCENT, netMin: NET_MIN, netMax: NET_MAX } };
    };

    // ------------------------------------------------------------------------------------------------ apply
    const hasNewerOverlap = async (adj) => {
        const later = await FoodPriceAdjustment.find({
            _id: { $gt: adj._id }, revertsAdjustmentId: null, isReverted: false, status: { $in: ['applying', 'applied', 'failed'] },
        }).select('restaurantId strategy').lean();
        // A run on one restaurant only overlaps runs on the same restaurant or on many; anything broader overlaps everything.
        return later.some((l) => l.strategy === 'scale' && (!adj.restaurantId || !l.restaurantId || String(l.restaurantId) === String(adj.restaurantId)));
    };

    const apply = async (req, body) => {
        const p = checkPercent(body.percent);
        const key = String(body.idempotencyKey || '').trim();
        if (key.length < 8 || key.length > 120) throw ApiError.badRequest('An idempotency key (8 to 120 characters) is required');
        const { scope, dishFilter } = await resolveScope(req, body);
        const requestHash = hashOf({ percent: p, restaurantId: scope.restaurantId && String(scope.restaurantId), zoneId: scope.zoneId && String(scope.zoneId), categoryId: scope.categoryId && String(scope.categoryId) });

        const replay = async () => {
            const prior = await FoodPriceAdjustment.findOne({ idempotencyKey: key }).lean();
            if (!prior) return null;
            if (prior.requestHash && prior.requestHash !== requestHash) throw ApiError.unprocessable('This key was already used for a different adjustment. Preview and apply again.', { code: 'KEY_REUSED' });
            if (prior.status === 'applying') throw ApiError.conflict('This adjustment is still being applied. Wait a moment and check the history.', { code: 'STILL_APPLYING' });
            if (prior.status === 'failed') throw ApiError.conflict('This adjustment failed part-way. Check the history, revert it if needed, and apply again with a new key.', { code: 'RUN_FAILED' });
            return { adjustment: prior, replayed: true };
        };
        const already = await replay();
        if (already) return already;

        // One run at a time: two overlapping runs written at once would each snapshot the other's half-done prices.
        const busy = await FoodPriceAdjustment.exists({ status: 'applying', updatedAt: { $gt: new Date(now().getTime() - APPLYING_STALE_MS) } });
        if (busy) throw ApiError.conflict('Another price adjustment is being applied. Wait for it to finish.', { code: 'BUSY' });

        let adjustment;
        try {
            adjustment = await FoodPriceAdjustment.create({
                percent: p, factor: 1 + p / 100, target: 'price', strategy: 'scale', status: 'applying', idempotencyKey: key, requestHash,
                restaurantId: scope.restaurantId, restaurantName: scope.restaurantName, zoneId: scope.zoneId, zoneName: scope.zoneName,
                categoryId: scope.categoryId, categoryName: scope.categoryName, appliedBy: req.admin?.id ? oid(req.admin.id) : null, appliedByName: req.admin?.name || req.admin?.email || '',
            });
        } catch (err) {
            if (err?.code === 11000) { const r = await replay(); if (r) return r; throw ApiError.conflict('This adjustment is already being applied.', { code: 'STILL_APPLYING' }); }
            throw err;
        }

        const factor = 1 + p / 100;
        let updated = 0; let skipped = 0;
        try {
            const dishes = await FoodItem.find(dishFilter).select(dishFields).lean();
            for (let i = 0; i < dishes.length; i += CHUNK) {
                const plan = [];
                for (const dish of dishes.slice(i, i + CHUNK)) {
                    const out = scaleDish(dish, factor);
                    if (out.skip) { skipped += 1; continue; }
                    plan.push({ dish, out });
                }
                if (!plan.length) continue;
                // Snapshot first, then write: a crash between the two leaves a snapshot of dishes that were never changed.
                await FoodPriceAdjustmentSnapshot.insertMany(plan.map(({ dish, out }) => ({
                    adjustmentId: adjustment._id, itemId: dish._id, price: Number(dish.price) || 0, basePrice: dish.basePrice ?? null,
                    formulationMarkupPercent: Number(dish.formulationMarkupPercent) || 0, formulationDiscountPercent: Number(dish.formulationDiscountPercent) || 0,
                    variants: (dish.variants || []).map((v) => ({ _id: v._id, price: Number(v.price) || 0, basePrice: v.basePrice ?? null })),
                    after: out.after,
                })), { ordered: false });
                const res = await FoodItem.bulkWrite(plan.map(({ dish, out }) => ({
                    updateOne: { filter: { _id: dish._id, price: dish.price, ...(dish.updatedAt ? { updatedAt: dish.updatedAt } : {}) }, update: { $set: out.set } },
                })), { ordered: false });
                updated += res.modifiedCount || 0;
                skipped += plan.length - (res.modifiedCount || 0);
            }
            adjustment = await FoodPriceAdjustment.findByIdAndUpdate(adjustment._id, { $set: { status: 'applied', itemsUpdated: updated, itemsSkipped: skipped } }, { new: true }).lean();
        } catch (err) {
            await FoodPriceAdjustment.updateOne({ _id: adjustment._id }, { $set: { status: 'failed', failureReason: String(err.message).slice(0, 300), itemsUpdated: updated, itemsSkipped: skipped } }).catch(() => {});
            logger.error(`price adjustment ${adjustment._id} failed: ${err.message}`);
            throw ApiError.unavailable('The adjustment stopped part-way. Open the history, revert it, and try again.', { code: 'RUN_FAILED' });
        }
        return { adjustment, itemsUpdated: updated, itemsSkipped: skipped, replayed: false };
    };

    // ------------------------------------------------------------------------------------------------ revert
    const revert = async (req, id) => {
        if (!isId(String(id || ''))) throw ApiError.badRequest('Invalid adjustment');
        const original = await FoodPriceAdjustment.findById(id).lean();
        if (!original) throw ApiError.notFound('Adjustment not found');
        if (original.revertsAdjustmentId) throw ApiError.badRequest('A revert cannot itself be reverted');
        if (original.isReverted) throw ApiError.conflict('This adjustment was already reverted');
        if (original.status === 'applying') throw ApiError.conflict('This adjustment is still being applied');
        if (original.strategy !== 'scale') throw ApiError.conflict('This adjustment was made by the previous system and cannot be reverted automatically. Apply a new adjustment instead.', { code: 'LEGACY_RUN' });
        if (zoneScope(req) && String(original.appliedBy) !== String(req.admin?.id)) throw ApiError.forbidden('You can only revert adjustments you applied');
        if (await hasNewerOverlap(original)) throw ApiError.conflict('A newer adjustment covers the same dishes. Revert the newer one first.', { code: 'NEWER_RUN' });

        // Claim the revert: of two clicks at once exactly one proceeds.
        const claimed = await FoodPriceAdjustment.findOneAndUpdate({ _id: original._id, isReverted: false }, { $set: { isReverted: true, revertedAt: now() } }, { new: true }).lean();
        if (!claimed) throw ApiError.conflict('This adjustment was already reverted');

        let restored = 0; let changedSince = 0;
        try {
            const cursor = FoodPriceAdjustmentSnapshot.find({ adjustmentId: original._id }).lean().cursor();
            let batch = [];
            const flush = async () => {
                if (!batch.length) return;
                const items = await FoodItem.find({ _id: { $in: batch.map((s) => s.itemId) } }).select('price basePrice variants updatedAt').lean();
                const byId = new Map(items.map((d) => [String(d._id), d]));
                const writes = [];
                for (const snap of batch) {
                    const cur = byId.get(String(snap.itemId));
                    // Edited (or deleted) since the run, or never written: leave it exactly as it is.
                    const a = snap.after || {};
                    const untouchedSince = cur && same(cur.price, a.price)
                        && (cur.variants || []).every((v) => { const w = (a.variants || []).find((x) => String(x._id) === String(v._id)); return !w || same(v.price, w.price); });
                    if (!untouchedSince) { changedSince += 1; continue; }
                    const before = new Map((snap.variants || []).map((v) => [String(v._id), v]));
                    const variants = (cur.variants || []).map((v) => { const b = before.get(String(v._id)); return b ? { ...v, price: b.price, basePrice: b.basePrice ?? null } : v; });
                    writes.push({ updateOne: {
                        filter: { _id: cur._id, price: cur.price, ...(cur.updatedAt ? { updatedAt: cur.updatedAt } : {}) },
                        update: { $set: { price: snap.price, basePrice: snap.basePrice ?? null, variants, formulationMarkupPercent: snap.formulationMarkupPercent || 0, formulationDiscountPercent: snap.formulationDiscountPercent || 0 } },
                    } });
                }
                if (writes.length) {
                    const res = await FoodItem.bulkWrite(writes, { ordered: false });
                    restored += res.modifiedCount || 0;
                    changedSince += writes.length - (res.modifiedCount || 0);
                }
                batch = [];
            };
            for await (const snap of cursor) { batch.push(snap); if (batch.length >= CHUNK) await flush(); }
            await flush();
        } catch (err) {
            // Let the admin try again: dishes already restored no longer hold what the run wrote, so a second pass skips them.
            await FoodPriceAdjustment.updateOne({ _id: original._id }, { $set: { isReverted: false, revertedAt: null } }).catch(() => {});
            logger.error(`price adjustment revert ${original._id} failed: ${err.message}`);
            throw ApiError.unavailable('The revert stopped part-way. Try it again.', { code: 'REVERT_FAILED' });
        }
        const entry = await FoodPriceAdjustment.create({
            percent: r2((1 / original.factor - 1) * 100), factor: 1 / original.factor, target: 'price', strategy: 'scale', status: 'applied',
            restaurantId: original.restaurantId, restaurantName: original.restaurantName, zoneId: original.zoneId, zoneName: original.zoneName,
            categoryId: original.categoryId, categoryName: original.categoryName, itemsUpdated: restored, itemsSkipped: changedSince,
            revertsAdjustmentId: original._id, isReverted: false, appliedBy: req.admin?.id ? oid(req.admin.id) : null, appliedByName: req.admin?.name || req.admin?.email || '',
        });
        return { original: claimed, revert: entry.toObject(), restored, changedSince };
    };

    // ------------------------------------------------------------------------------------------------ history, standing
    const list = async ({ limit = 20 } = {}) => {
        const capped = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
        const rows = await FoodPriceAdjustment.find({}).sort({ createdAt: -1 }).limit(capped).lean();
        const out = [];
        for (const a of rows) {
            const eligible = a.strategy === 'scale' && !a.revertsAdjustmentId && !a.isReverted && a.status !== 'applying';
            out.push({ ...a, id: String(a._id), canRevert: eligible ? !(await hasNewerOverlap(a)) : false });
        }
        return { adjustments: out };
    };

    /** What each restaurant's menu carries now: the most common net adjustment across its approved dishes. */
    const standingByRestaurant = async (restaurantId = null) => {
        const match = { approvalStatus: 'approved', price: { $gt: 0 }, isCombo: { $ne: true } };
        if (restaurantId) match.restaurantId = oid(restaurantId);
        const rows = await FoodItem.aggregate([
            { $match: match },
            { $group: { _id: { r: '$restaurantId', m: { $ifNull: ['$formulationMarkupPercent', 0] }, d: { $ifNull: ['$formulationDiscountPercent', 0] } }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $group: { _id: '$_id.r', markup: { $first: '$_id.m' }, discount: { $first: '$_id.d' }, onThis: { $first: '$count' }, total: { $sum: '$count' } } },
        ]);
        return rows.map((x) => {
            const netPercent = netPercentOf({ formulationMarkupPercent: x.markup, formulationDiscountPercent: x.discount });
            return { restaurantId: String(x._id), markupPercent: r2(x.markup), discountPercent: r2(x.discount), netPercent, totalItems: x.total, onThisAdjustment: x.onThis, isMixed: x.onThis < x.total, isUntouched: netPercent === 0 };
        });
    };
    const standing = async () => {
        const rows = await standingByRestaurant();
        const names = new Map((await FoodRestaurant.find({ _id: { $in: rows.map((r) => r.restaurantId) } }).select('restaurantName').lean()).map((r) => [String(r._id), r.restaurantName]));
        return { standing: rows.map((r) => ({ ...r, restaurantName: names.get(r.restaurantId) || 'Unknown restaurant' })).sort((a, b) => a.restaurantName.localeCompare(b.restaurantName)) };
    };

    /** What a NEW dish of this restaurant would carry to match its neighbours (the dish itself is excluded from the sample). */
    const standingFor = async (restaurantId, excludeItemId = null) => {
        const match = { restaurantId: oid(restaurantId), approvalStatus: 'approved', price: { $gt: 0 }, isCombo: { $ne: true } };
        if (excludeItemId) match._id = { $ne: oid(excludeItemId) };
        const g = await FoodItem.aggregate([
            { $match: match },
            { $group: { _id: { m: { $ifNull: ['$formulationMarkupPercent', 0] }, d: { $ifNull: ['$formulationDiscountPercent', 0] } }, count: { $sum: 1 } } },
            { $sort: { count: -1 } }, { $limit: 1 },
        ]);
        const top = g[0];
        if (!top) return { markupPercent: 0, discountPercent: 0, netPercent: 0, source: 'none', sampleSize: 0 };
        const netPercent = netPercentOf({ formulationMarkupPercent: top._id.m, formulationDiscountPercent: top._id.d });
        return { markupPercent: r2(top._id.m), discountPercent: r2(top._id.d), netPercent, source: 'menu', sampleSize: top.count };
    };

    /** The numbers beside the "join the adjustment" choice on the approval screen. */
    const standingPreview = async (foodId) => {
        const food = await FoodItem.findById(foodId).select('name price basePrice restaurantId formulationMarkupPercent formulationDiscountPercent variants').lean();
        if (!food) throw ApiError.notFound('Food item not found');
        const st = await standingFor(food.restaurantId, food._id);
        const cut = (price, base) => { const b = Number(base) > 0 ? Number(base) : null; return b && b > price ? b : null; };
        const factor = 1 + st.netPercent / 100;
        // A dish that already carries an adjustment keeps it (joinStanding refuses to stack a second one).
        const applied = st.netPercent === 0 || netPercentOf(food) !== 0 ? null : scaleDish(food, factor);
        return {
            standing: st,
            preview: {
                untouched: { pays: food.price, cutout: cut(food.price, food.basePrice) },
                applied: applied && !applied.skip ? { pays: applied.set.price, cutout: cut(applied.set.price, applied.set.basePrice) } : { pays: food.price, cutout: cut(food.price, food.basePrice) },
            },
        };
    };

    /**
     * Approval choice "join the adjustment standing over this menu": scale the just-approved dish to what its neighbours carry.
     * Conditional on the dish still being unadjusted, so approving twice never applies it twice. Returns the percent applied.
     */
    const joinStanding = async (foodId) => {
        const dish = await FoodItem.findById(foodId).select(dishFields + ' approvalStatus isCombo').lean();
        if (!dish || dish.isCombo || dish.approvalStatus !== 'approved') return { applied: false, netPercent: 0 };
        if (netPercentOf(dish) !== 0) return { applied: false, netPercent: 0, reason: 'already adjusted' };
        const st = await standingFor(dish.restaurantId, dish._id);
        if (st.netPercent === 0) return { applied: false, netPercent: 0 };
        const out = scaleDish(dish, 1 + st.netPercent / 100);
        if (out.skip) return { applied: false, netPercent: 0, reason: out.skip };
        const res = await FoodItem.updateOne({ _id: dish._id, price: dish.price, ...(dish.updatedAt ? { updatedAt: dish.updatedAt } : {}) }, { $set: out.set });
        return { applied: res.modifiedCount === 1, netPercent: st.netPercent };
    };

    return { preview, apply, revert, list, standing, standingFor, standingPreview, joinStanding };
};
