import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { QCItem } from '../menu/food.model.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { applySellerScope, sellerIdsOfStoreType } from '../shared/storeScope.js';
import { QCStockMovement } from './stockMovement.model.js';
import { recordMovement, syncAvailability, alertIfStockCrossed } from './inventory.service.js';

/**
 * Stock management for stores: one row per product size (or per product when it has none), per store.
 *
 * `restaurantId` scopes every call: a store passes its own id and can touch nothing else; the admin may pass one or none.
 */
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const tracked = (v) => v !== null && v !== undefined;
const bad = (m) => ApiError.badRequest(m);

const statusOf = (qty, low) => {
    if (!tracked(qty)) return 'untracked';
    if (Number(qty) <= 0) return 'out';
    if (tracked(low) && Number(qty) <= Number(low)) return 'low';
    return 'in';
};

const rowsOf = (doc, storeNames) => {
    const base = {
        itemId: String(doc._id), restaurantId: String(doc.restaurantId), storeName: storeNames.get(String(doc.restaurantId)) || '',
        itemName: doc.name, image: doc.image || '', categoryName: doc.categoryName || '',
        isAvailable: doc.isAvailable !== false, manuallyOff: doc.isAvailable === false && Boolean(doc.stockOffMode),
    };
    const variants = doc.variants || [];
    if (!variants.length) {
        return [{ ...base, variantId: '', variantName: '', sku: doc.sku || '', price: doc.price, stockQty: doc.stockQty ?? null, lowStockThreshold: doc.lowStockThreshold ?? null, status: statusOf(doc.stockQty, doc.lowStockThreshold) }];
    }
    return variants.map((v) => ({
        ...base, variantId: String(v._id), variantName: v.name, sku: v.sku || '', price: v.price, stockQty: v.stockQty ?? null,
        lowStockThreshold: v.lowStockThreshold ?? doc.lowStockThreshold ?? null, status: statusOf(v.stockQty, v.lowStockThreshold ?? doc.lowStockThreshold),
    }));
};

const storeFilter = async ({ restaurantId, storeType }) => {
    const filter = {};
    if (restaurantId) {
        if (!isId(restaurantId)) throw bad('Pick a valid store');
        filter.restaurantId = oid(restaurantId);
    }
    return applySellerScope(filter, await sellerIdsOfStoreType(QCSeller, storeType));
};

export const listStock = async (query = {}) => {
    const filter = await storeFilter(query);
    const q = String(query.q || '').trim().slice(0, 80);
    const rx = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    if (rx) {
        filter.$or = [{ name: rx }, { 'variants.name': rx }, { 'variants.sku': rx }, { sku: rx }, { categoryName: rx }];
    }
    if (query.categoryId && isId(query.categoryId)) filter.categoryId = oid(query.categoryId);

    const docs = await QCItem.find(filter).select('name restaurantId image categoryName price sku stockQty lowStockThreshold variants isAvailable stockOffMode').sort({ name: 1 }).limit(3000).lean();
    const storeIds = [...new Set(docs.map((d) => String(d.restaurantId)))];
    const storeDocs = storeIds.length ? await QCSeller.find({ _id: { $in: storeIds } }).select('restaurantName').lean() : [];
    const storeNames = new Map(storeDocs.map((s) => [String(s._id), s.restaurantName || 'Store']));

    let all = docs.flatMap((d) => rowsOf(d, storeNames));
    if (rx) {
        // A search that matches a SIZE (its name or SKU) shows that size only; one that matches the product or its category shows every size.
        const productMatch = new Set(docs.filter((d) => rx.test(d.name) || rx.test(d.categoryName || '') || rx.test(d.sku || '')).map((d) => String(d._id)));
        all = all.filter((r) => productMatch.has(r.itemId) || rx.test(r.variantName) || rx.test(r.sku));
    }
    const summary = {
        rows: all.length, tracked: all.filter((r) => r.status !== 'untracked').length, low: all.filter((r) => r.status === 'low').length,
        out: all.filter((r) => r.status === 'out').length, units: all.reduce((n, r) => n + (tracked(r.stockQty) ? Number(r.stockQty) : 0), 0),
    };
    const status = String(query.status || '').trim();
    let rows = all;
    if (status === 'attention') rows = rows.filter((r) => r.status === 'low' || r.status === 'out');
    else if (status) rows = rows.filter((r) => r.status === status);

    const limit = Math.min(500, Math.max(1, Number(query.limit) || 100));
    const page = Math.max(1, Number(query.page) || 1);
    return {
        rows: rows.slice((page - 1) * limit, page * limit), summary,
        stores: storeDocs.map((st) => ({ id: String(st._id), name: storeNames.get(String(st._id)) })).sort((a, b) => a.name.localeCompare(b.name)),
        pagination: { page, limit, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / limit)) },
    };
};

/**
 * Change one count.
 *   mode 'set'  the count becomes `value` (null = stop tracking). The store's physical count, so it deliberately overwrites.
 *   mode 'add'  the count changes by `value` (may be negative, never below 0). One atomic $inc, so it cannot lose a sale landing at the same moment.
 */
export const adjustStock = async ({ itemId, variantId = '', mode = 'set', value, lowStockThreshold, restaurantId = null, actor, reason = 'manual', note = '' }) => {
    if (!isId(itemId)) throw bad('Unknown product');
    const doc = await QCItem.findById(itemId).select('name restaurantId stockQty lowStockThreshold variants isAvailable stockOffMode').lean();
    if (!doc) throw ApiError.notFound('Product not found');
    if (restaurantId && String(doc.restaurantId) !== String(restaurantId)) throw ApiError.forbidden('This product belongs to another store');

    const onVariant = Boolean(variantId);
    const variant = onVariant ? (doc.variants || []).find((v) => String(v._id) === String(variantId)) : null;
    if (onVariant && !variant) throw bad('That size no longer exists');

    const path = onVariant ? 'variants.$.stockQty' : 'stockQty';
    const lowPath = onVariant ? 'variants.$.lowStockThreshold' : 'lowStockThreshold';
    const match = onVariant ? { _id: doc._id, 'variants._id': variant._id } : { _id: doc._id };
    const current = onVariant ? variant.stockQty : doc.stockQty;

    const $set = {};
    if (lowStockThreshold !== undefined) {
        const low = lowStockThreshold === null || lowStockThreshold === '' ? null : Math.floor(Number(lowStockThreshold));
        if (low !== null && (!Number.isFinite(low) || low < 0)) throw bad('Low-stock level must be 0 or more');
        $set[lowPath] = low;
    }

    let update;
    let delta = 0;
    if (mode === 'add') {
        const n = Math.trunc(Number(value));
        if (!Number.isFinite(n) || n === 0) throw bad('Enter how many to add or remove');
        if (!tracked(current)) {
            if (n < 0) throw bad('This product is not tracked yet. Set a count first.');
            $set[path] = n; // adding to an untracked product starts tracking it at that number
            delta = n;
        } else {
            delta = Math.max(n, -Number(current));
            // The condition makes the floor atomic too: a sale that lands first cannot be taken below zero by this change.
            update = { $inc: { [path]: delta } };
        }
    } else if (value !== undefined) {
        if (value === null || value === '') {
            $set[path] = null;
        } else {
            const n = Math.floor(Number(value));
            if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw bad('Stock must be 0 or more');
            $set[path] = n;
            delta = n - (Number(current) || 0);
        }
    }
    update = { ...(update || {}), ...(Object.keys($set).length ? { $set } : {}) };
    if (!Object.keys(update).length) throw bad('Nothing to change');

    const res = await QCItem.findOneAndUpdate(match, update, { new: true, projection: 'name restaurantId stockQty lowStockThreshold variants isAvailable stockOffMode' }).lean();
    if (!res) throw ApiError.notFound('Product not found');
    const after = onVariant ? (res.variants || []).find((v) => String(v._id) === String(variantId))?.stockQty : res.stockQty;
    if (tracked(after) && Number(after) < 0) { // two removals raced past the floor: put it right, never leave a negative shelf
        await QCItem.updateOne(match, { $set: { [path]: 0 } });
    }
    const finalAfter = tracked(after) && Number(after) < 0 ? 0 : after;
    if (delta !== 0 || (value === null && tracked(current)) || (!tracked(current) && tracked(finalAfter))) {
        await recordMovement(res, { variantId: onVariant ? String(variantId) : '', delta, after: finalAfter ?? null, reason: tracked(finalAfter) ? reason : 'tracking', actor, note: tracked(finalAfter) ? note : 'Stopped tracking stock' });
    }
    const isAvailable = await syncAvailability(res, { revive: true });
    if (tracked(current) && tracked(finalAfter) && Number(finalAfter) < Number(current)) {
        void alertIfStockCrossed(res, { variantId: onVariant ? String(variantId) : '', before: current, after: finalAfter });
    }
    // The answer carries the availability AFTER the sync, so the store's switch moves when a count of 0 hides the product (or a restock brings it back).
    return rowsOf({ ...res, isAvailable }, new Map()).find((r) => r.variantId === (onVariant ? String(variantId) : ''));
};

/** Several rows at once (bulk edit and sheet upload). Reports each row; one bad row never stops the others. */
export const bulkAdjust = async (rows = [], { restaurantId = null, actor, reason = 'bulk' } = {}) => {
    if (!Array.isArray(rows) || !rows.length) throw bad('Nothing to update');
    if (rows.length > 2000) throw bad('Upload at most 2000 rows at a time');
    const results = [];
    for (const [i, row] of rows.entries()) {
        try {
            let { itemId, variantId } = row || {};
            if (!itemId && row?.sku) { // a sheet may name the row by SKU alone
                const sku = String(row.sku).trim();
                const scope = restaurantId ? { restaurantId: oid(restaurantId) } : {};
                const doc = await QCItem.findOne({ ...scope, $or: [{ 'variants.sku': sku }, { sku }] }).select('variants').lean();
                if (!doc) throw bad(`No product with SKU ${sku}`);
                itemId = String(doc._id);
                variantId = String((doc.variants || []).find((v) => v.sku === sku)?._id || '');
            }
            const out = await adjustStock({ itemId, variantId: variantId || '', mode: row.mode === 'add' ? 'add' : 'set', value: row.value, lowStockThreshold: row.lowStockThreshold, restaurantId, actor, reason });
            results.push({ row: i + 1, ok: true, stockQty: out?.stockQty ?? null });
        } catch (err) {
            results.push({ row: i + 1, ok: false, error: err.message });
        }
    }
    return { updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
};

export const stockHistory = async ({ itemId, variantId = '', restaurantId = null, limit = 50 }) => {
    if (!isId(itemId)) throw bad('Unknown product');
    const filter = { itemId: oid(itemId), variantId: variantId || '' };
    if (restaurantId) filter.restaurantId = oid(restaurantId);
    const rows = await QCStockMovement.find(filter).sort({ createdAt: -1 }).limit(Math.min(200, Number(limit) || 50)).lean();
    return rows.map((r) => ({
        id: String(r._id), at: r.createdAt, delta: r.delta, after: r.after, reason: r.reason, orderId: r.orderId ? String(r.orderId) : null, note: r.note,
        by: r.actor?.name || (r.actor?.role === 'system' ? 'Automatic' : r.actor?.role || ''),
    }));
};
