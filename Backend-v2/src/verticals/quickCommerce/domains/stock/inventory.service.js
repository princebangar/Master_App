import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { notify } from '../../../../core/notifications/inbox.js';
import { getPushService } from '../../../../core/notifications/push.js';
import { QCItem } from '../menu/food.model.js';
import { QCOrder } from '../orders/order.model.js';
import { QCStockMovement } from './stockMovement.model.js';

/**
 * Stock for Quick Commerce. A grocery item is countable (food is not): an order must CLAIM units when it is placed, or two customers can
 * both buy the last one and the second finds out after paying.
 *
 * Stock lives on the size (variant) when that size tracks it (500 g and 1 kg run out separately), else on the item. `null` at either level
 * means "not tracked": it sells without limit, which is every document that existed before stock did.
 *
 * Every decrement is ONE conditional update (the check and the write together), so concurrent orders cannot both pass a "do we have
 * enough" read. If a line comes up short, the lines already taken are put back before the order is refused.
 */
const STOCK_FIELDS = 'name restaurantId stockQty lowStockThreshold variants isAvailable stockOffMode';
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const tracked = (v) => v !== null && v !== undefined;

/** Lines grouped by item + size: one order may carry the same product twice and the shelf sees the sum. */
export const totalsByLine = (items = []) => {
    const totals = new Map();
    for (const item of items) {
        const itemId = String(item?.itemId || '');
        if (!itemId || !isId(itemId)) continue;
        const variantId = isId(item?.variantId) ? String(item.variantId) : '';
        const key = `${itemId}|${variantId}`;
        const qty = Math.max(1, Number(item?.quantity) || 1);
        const prev = totals.get(key);
        totals.set(key, { itemId, variantId, qty: (prev?.qty || 0) + qty });
    }
    return [...totals.values()];
};

const variantOf = (doc, variantId) => (variantId ? (doc?.variants || []).find((v) => String(v._id) === String(variantId)) : null);

/**
 * Out of stock = nothing left that can be sold: every size tracked and at zero, or (no sizes) the item's own count at zero. The item is then
 * hidden (`isAvailable:false`) so listings and search, which key off it, keep working. `revive` brings back an item that went dark by running
 * out; a store that switched it off by hand set `stockOffMode`, and that outranks a restock. Returns whether the item is sold now.
 */
export const syncAvailability = async (doc, { revive = false } = {}) => {
    if (!doc?._id) return;
    const variants = doc.variants || [];
    const zero = (n) => tracked(n) && Number(n) <= 0;
    const out = variants.length > 0 ? variants.every((v) => zero(v.stockQty)) || zero(doc.stockQty) : zero(doc.stockQty);
    if (out && doc.isAvailable !== false) {
        await QCItem.updateOne({ _id: doc._id }, { $set: { isAvailable: false } });
        return false;
    }
    if (!out && revive && doc.isAvailable === false && !doc.stockOffMode) {
        const res = await QCItem.updateOne({ _id: doc._id, stockOffMode: { $in: [null, false] } }, { $set: { isAvailable: true } });
        if (res.modifiedCount) return true;
    }
    return doc.isAvailable !== false;
};

/**
 * Tell the store when a count runs low or out. Fires on the CROSSING only (the sale that takes a size from above its warn level to at or
 * below it, or from something to nothing), so one drop sends one alert. In-app and push. Never throws, never blocks the sale.
 */
export const alertIfStockCrossed = async (doc, { variantId = '', before, after }) => {
    try {
        if (!doc?.restaurantId || !tracked(after) || !tracked(before)) return;
        const variant = variantOf(doc, variantId);
        const low = variant ? (variant.lowStockThreshold ?? doc.lowStockThreshold) : doc.lowStockThreshold;
        const ranOut = Number(before) > 0 && Number(after) <= 0;
        const wentLow = !ranOut && tracked(low) && Number(before) > Number(low) && Number(after) <= Number(low);
        if (!ranOut && !wentLow) return;
        const label = variant ? `${doc.name} (${variant.name})` : doc.name;
        const title = ranOut ? 'Out of stock' : 'Running low on stock';
        const message = ranOut
            ? `${label} just sold out and is hidden from customers. Restock it to start selling again.`
            : `Only ${after} left of ${label}. Restock soon so it does not sell out.`;
        await notify('RESTAURANT', doc.restaurantId, { title, message, link: '/restaurant/stock', category: 'inventory', dedupeKey: `stock:${ranOut ? 'out' : 'low'}:${doc._id}:${variantId || '-'}:${after}` })
            .catch((e) => logger.warn(`[stock] in-app alert not saved: ${e.message}`));
        await getPushService().deliver({ type: 'RESTAURANT', id: doc.restaurantId }, { title, message, data: { type: ranOut ? 'stock_out' : 'stock_low', itemId: String(doc._id), variantId: variantId ? String(variantId) : '', left: String(after), link: '/restaurant/stock' } })
            .catch((e) => logger.warn(`[stock] push not sent: ${e.message}`));
    } catch (err) { logger.warn(`[stock] alert failed for ${doc?._id}: ${err?.message || err}`); }
};

/** One line in the stock record. Never throws. */
export const recordMovement = async (doc, { variantId = '', delta, after, reason, orderId = null, actor = null, note = '' }) => {
    try {
        const variant = variantOf(doc, variantId);
        await QCStockMovement.create({
            restaurantId: doc?.restaurantId || null, itemId: doc._id, variantId: variantId || '', itemName: doc?.name || '', variantName: variant?.name || '',
            delta, after: after ?? null, reason, orderId: orderId && isId(orderId) ? orderId : null, note, actor: actor || { role: 'system', id: '', name: '' },
        });
    } catch (err) { logger.warn(`[stock] movement not recorded for ${doc?._id}: ${err?.message || err}`); }
};

/** Put `qty` back on the shelf: on the size when it tracks stock, else on the item. */
export const incrementStock = async (itemId, qty, variantId = '', meta = {}) => {
    const id = oid(itemId);
    const n = Math.max(0, Number(qty) || 0);
    if (!n) return;
    let res = null;
    if (isId(variantId)) {
        res = await QCItem.findOneAndUpdate(
            { _id: id, variants: { $elemMatch: { _id: oid(variantId), stockQty: { $ne: null } } } },
            { $inc: { 'variants.$.stockQty': n } }, { new: true, projection: STOCK_FIELDS },
        ).lean();
        if (res) {
            await recordMovement(res, { variantId: String(variantId), delta: n, after: variantOf(res, variantId)?.stockQty, reason: meta.reason || 'cancel', orderId: meta.orderId, actor: meta.actor, note: meta.note });
            await syncAvailability(res, { revive: true });
            return;
        }
    }
    res = await QCItem.findOneAndUpdate({ _id: id, stockQty: { $ne: null } }, { $inc: { stockQty: n } }, { new: true, projection: STOCK_FIELDS }).lean();
    if (res) {
        await recordMovement(res, { delta: n, after: res.stockQty, reason: meta.reason || 'cancel', orderId: meta.orderId, actor: meta.actor, note: meta.note });
        await syncAvailability(res, { revive: true });
    }
};

/** Puts back a partial reservation after a failed line. Never throws. */
export const releaseReservations = async (taken = [], { orderId = null } = {}) => {
    for (const entry of taken) {
        try { await incrementStock(entry.itemId, entry.qty, entry.variantId || '', { reason: 'cancel', orderId, note: 'Order not placed' }); }
        catch (err) { logger.error(`[CRITICAL] stock rollback failed for item ${entry.itemId}/${entry.variantId || '-'} (+${entry.qty}): ${err?.message || err}`); }
    }
};

const short = (left, label) => (left > 0 ? `Only ${left} left of ${label}. Please reduce the quantity.` : `${label} just went out of stock`);

/**
 * Takes the stock for every tracked line of an order, atomically per line. Returns what was taken (so the caller can undo it).
 * Refuses with 409 STOCK_SHORT when a line cannot be covered, leaving the shelf exactly as it found it.
 */
export const reserveStockForItems = async (items = [], { orderId = null } = {}) => {
    const lines = totalsByLine(items);
    if (lines.length === 0) return [];
    const docs = new Map((await QCItem.find({ _id: { $in: [...new Set(lines.map((l) => l.itemId))] } }).select(STOCK_FIELDS).lean()).map((d) => [String(d._id), d]));
    const taken = [];
    const itemLevel = new Map();
    const fail = async (message) => {
        await releaseReservations(taken, { orderId });
        throw ApiError.conflict(message, { code: 'STOCK_SHORT' });
    };
    for (const line of lines) {
        const doc = docs.get(line.itemId);
        if (!doc) return fail('One or more items are no longer available');
        const variant = variantOf(doc, line.variantId);
        if (variant && tracked(variant.stockQty)) {
            const res = await QCItem.findOneAndUpdate(
                { _id: doc._id, variants: { $elemMatch: { _id: variant._id, stockQty: { $gte: line.qty } } } },
                { $inc: { 'variants.$.stockQty': -line.qty } }, { new: true, projection: STOCK_FIELDS },
            ).lean();
            if (res) {
                taken.push({ itemId: line.itemId, variantId: line.variantId, qty: line.qty });
                const after = variantOf(res, line.variantId)?.stockQty;
                await recordMovement(res, { variantId: line.variantId, delta: -line.qty, after, reason: 'sale', orderId });
                await syncAvailability(res);
                void alertIfStockCrossed(res, { variantId: line.variantId, before: Number(after) + line.qty, after });
                continue;
            }
            const fresh = await QCItem.findById(doc._id).select(STOCK_FIELDS).lean();
            return fail(short(Number(variantOf(fresh, line.variantId)?.stockQty) || 0, `${doc.name} (${variant.name})`));
        }
        itemLevel.set(line.itemId, (itemLevel.get(line.itemId) || 0) + line.qty);
    }
    for (const [itemId, qty] of itemLevel) {
        const doc = docs.get(itemId);
        if (!tracked(doc.stockQty)) continue; // not tracked
        // `$gte` never matches null, so an untracked item is never decremented into negatives.
        const res = await QCItem.findOneAndUpdate({ _id: doc._id, stockQty: { $gte: qty } }, { $inc: { stockQty: -qty } }, { new: true, projection: STOCK_FIELDS }).lean();
        if (res) {
            taken.push({ itemId, variantId: '', qty });
            await recordMovement(res, { delta: -qty, after: res.stockQty, reason: 'sale', orderId });
            await syncAvailability(res);
            void alertIfStockCrossed(res, { before: Number(res.stockQty) + qty, after: res.stockQty });
            continue;
        }
        const fresh = await QCItem.findById(doc._id).select('name stockQty').lean();
        if (!fresh) return fail('One or more items are no longer available');
        if (!tracked(fresh.stockQty)) continue;
        return fail(short(Number(fresh.stockQty) || 0, fresh.name));
    }
    return taken;
};

/**
 * Returns an order's reserved stock to the shelf. Safe to call from anywhere an order dies (customer, store, admin, a timeout): the claim on
 * `stockRestoredAt` makes it happen once, because a double restock would quietly invent inventory.
 */
export const restoreOrderStock = async (orderLike) => {
    const orderId = orderLike?._id;
    if (!orderId || !orderLike?.stockReservedAt) return false; // never reserved
    const claimed = await QCOrder.findOneAndUpdate({ _id: orderId, stockReservedAt: { $ne: null }, stockRestoredAt: null }, { $set: { stockRestoredAt: new Date() } }, { new: true, projection: { items: 1 } }).lean();
    if (!claimed) return false; // already restored
    for (const line of totalsByLine(claimed.items)) {
        try { await incrementStock(line.itemId, line.qty, line.variantId, { reason: 'cancel', orderId }); }
        catch (err) { logger.error(`[CRITICAL] restock failed for order ${orderId} item ${line.itemId} (+${line.qty}): ${err?.message || err}`); }
    }
    return true;
};
