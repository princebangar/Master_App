/**
 * A change a seller makes to a LIVE product or category waits for an admin; the live one keeps being sold as it is.
 * It is kept on the record as `pendingEdit` = { status: 'pending' | 'rejected', changes, submittedAt, rejectionReason, reviewedAt }.
 * Customers and orders read the live fields and never `pendingEdit`; the owner sees their own waiting values on top.
 *
 * What waits and what applies at once:
 *   product   waits: name, picture, veg / non-veg, category, price, discount, sizes, add-ons, description, packaging, order limits, prep time.
 *             at once: stock on / off, on / off the shelf, recommended, serving hours, suggested products (day-to-day running of the store).
 *   category  waits: name, picture, type, veg scope, parent.   at once: on / off, order.
 * A new product or category, and one that was rejected, is not live yet, so it is simply edited in place (see approvalStatus).
 */
export const FOOD_INSTANT = new Set(['isAvailable', 'isActive', 'isRecommended', 'availabilitySchedule', 'stockResumeAt', 'freeDelivery', 'suggestedItemIds', 'stockQty', 'lowStockThreshold', 'stockOffMode']);
export const CATEGORY_STAGED = new Set(['name', 'image', 'type', 'foodTypeScope', 'parentId']);

const blank = (v) => v === undefined || v === null || v === '';
const plain = (v) => (blank(v) ? '' : JSON.parse(JSON.stringify(v)));
const variantKey = (vs) => (vs || []).map((v) => ({
    id: String(v._id || ''), name: v.name, sku: v.sku || '', price: Number(v.price), basePrice: v.basePrice == null ? null : Number(v.basePrice),
    min: v.minOrderQuantity ?? null, max: v.maxOrderQuantity ?? null,
    slabs: (v.bulkSlabs || []).map((s) => [Number(s.minQty), Number(s.unitPrice)]),
    addons: (v.addons || []).map((a) => ({ id: String(a.addonId), price: a.price ?? null })), addonIds: (v.addonIds || []).map(String).sort(),
}));
const idsKey = (x) => Array.from(x || []).map(String).sort();
const packagingKey = (p) => ({ on: !!p?.isEnabled, amount: Number(p?.amount) || 0, units: Number(p?.unitsPerCharge) || 1 });

/** Is `next` the same as what the product has now for this field? Used so a form that re-sends everything does not create a review. */
export const sameField = (key, now, next) => {
    if (key === 'images') return JSON.stringify(Array.from(now || [])) === JSON.stringify(Array.from(next || []));
    if (key === 'variants') return JSON.stringify(variantKey(now)) === JSON.stringify(variantKey(next));
    if (key === 'packagingCharge') return JSON.stringify(packagingKey(now)) === JSON.stringify(packagingKey(next));
    if (key === 'addonIds') return JSON.stringify(idsKey(now)) === JSON.stringify(idsKey(next));
    if (typeof now === 'number' || typeof next === 'number') return Number(now ?? 0) === Number(next ?? 0);
    return JSON.stringify(plain(now)) === JSON.stringify(plain(next));
};

/** What of `set` differs from the record now, among the fields that are not instant. Values that are `undefined` become null (a cleared field). */
export const stagedChanges = (doc, set, instant) => {
    const changed = {};
    const same = [];
    for (const [k, v] of Object.entries(set)) {
        if (instant.has(k)) continue;
        if (sameField(k, doc[k], v)) same.push(k);
        else changed[k] = v === undefined ? null : v;
    }
    return { changed, same };
};

/** Merge a new set of staged changes into the ones already waiting (a field put back to its live value drops out). */
export const mergePending = (pending, changed, same, now) => {
    const prior = pending?.status === 'pending' ? { ...(pending.changes || {}) } : {};
    for (const k of same) delete prior[k];
    const changes = { ...prior, ...changed };
    return Object.keys(changes).length ? { status: 'pending', changes, submittedAt: now } : undefined;
};

/** Put a record's waiting change in step with what was just saved. Touches the record only when the waiting values actually differ. */
export const restage = (doc, changed, same, now) => {
    const was = doc.pendingEdit?.status === 'pending' ? doc.pendingEdit.changes : null;
    const next = mergePending(doc.pendingEdit, changed, same, now);
    if (JSON.stringify(next?.changes ?? null) === JSON.stringify(was ?? null)) return;
    doc.pendingEdit = next;
    doc.markModified('pendingEdit');
};

/** The record as its owner sees it: live values with their waiting change on top, and the state of that review. */
export const overlay = (doc, nullAsUnset = ['categoryId', 'parentId']) => {
    const { pendingEdit, ...rest } = doc;
    const waiting = pendingEdit?.status === 'pending';
    const shown = waiting ? { ...rest } : rest;
    if (waiting) for (const [k, v] of Object.entries(pendingEdit.changes || {})) shown[k] = v === null && nullAsUnset.includes(k) ? undefined : v;
    const review = pendingEdit && ['pending', 'rejected'].includes(pendingEdit.status)
        ? { status: pendingEdit.status, submittedAt: pendingEdit.submittedAt || null, rejectionReason: pendingEdit.rejectionReason || '', fields: Object.keys(pendingEdit.changes || {}) }
        : null;
    return { shown, review };
};

/** The admin approves: the waiting values go on file in one conditional update, so two clicks cannot apply it twice. */
export const approveStaged = async (Model, id, unsetOnNull = ['categoryId', 'parentId']) => {
    const cur = await Model.findOne({ _id: id, 'pendingEdit.status': 'pending' }).select('pendingEdit variants').lean();
    if (!cur) return null;
    const $set = {}; const $unset = { pendingEdit: 1 };
    for (const [k, v] of Object.entries(cur.pendingEdit.changes || {})) {
        if (v === null && unsetOnNull.includes(k)) $unset[k] = 1;
        else if (k === 'variants' && Array.isArray(v) && Array.isArray(cur.variants)) {
            // Stock moves through audited adjustments while a change waits: a size that is already live keeps its CURRENT count, not the one copied when the change was filed.
            const live = new Map(cur.variants.map((x) => [String(x._id), x]));
            $set[k] = v.map((x) => { const l = x?._id ? live.get(String(x._id)) : null; return l ? { ...x, stockQty: l.stockQty ?? null, lowStockThreshold: l.lowStockThreshold ?? null } : x; });
        } else $set[k] = v;
    }
    return Model.findOneAndUpdate({ _id: id, 'pendingEdit.status': 'pending', 'pendingEdit.submittedAt': cur.pendingEdit.submittedAt ?? null }, { ...(Object.keys($set).length ? { $set } : {}), $unset }, { new: true }).lean();
};

/** The admin turns it down with a reason; the live one is untouched and the owner sees why. */
export const rejectStaged = (Model, id, reason) => Model.findOneAndUpdate(
    { _id: id, 'pendingEdit.status': 'pending' },
    { $set: { 'pendingEdit.status': 'rejected', 'pendingEdit.rejectionReason': reason, 'pendingEdit.reviewedAt': new Date() } },
    { new: true },
).lean();

// ------------------------------------------------------------------ what the admin sees: each waiting field next to what is live
const FOOD_LABELS = {
    name: 'Name', description: 'Description', image: 'Photo', images: 'Photos', foodType: 'Veg / non-veg', categoryName: 'Category', price: 'Price (charged)', basePrice: null, discountPercent: 'Discount %',
    variants: 'Sizes', variantsEnabled: 'Sold by size', addonIds: 'Add-ons', packagingCharge: 'Packaging charge', minOrderQuantity: 'Minimum order', maxOrderQuantity: 'Maximum order',
    preparationTime: 'Preparation time', priceIncludesGst: 'Price includes GST', categoryId: null,
    comboComponents: 'Included products', bulkSlabs: 'Bulk prices', brand: 'Brand', unitLabel: 'Pack size', sku: 'SKU', barcode: 'Barcode',
    isReturnable: 'Returnable', returnDays: 'Return window (days)',
};
const CATEGORY_LABELS = { name: 'Name', image: 'Photo', type: 'Type', foodTypeScope: 'Veg / non-veg', parentId: 'Sub-category of' };
const money = (n) => (n == null ? '' : `₹${Number(n)}`);
const fmtFood = (k, o) => {
    switch (k) {
        case 'variants': return (o.variants || []).map((v) => `${v.name} ${money(v.price)}`).join(', ');
        case 'bulkSlabs': return (o.bulkSlabs || []).length ? o.bulkSlabs.map((s) => `${s.minQty}+ at ${money(s.unitPrice)}`).join(', ') : 'None';
        case 'comboComponents': return (o.comboComponents || []).map((c) => `${c.nameSnapshot || c.name || 'Product'}${c.variantNameSnapshot ? ` (${c.variantNameSnapshot})` : ''}${(c.quantity || 1) > 1 ? ` x${c.quantity}` : ''}`).join(' + ');
        case 'addonIds': return o.addonIds?.length ? `${o.addonIds.length} add-on${o.addonIds.length === 1 ? '' : 's'}` : 'None';
        case 'packagingCharge': return o.packagingCharge?.isEnabled ? `${money(o.packagingCharge.amount)} per ${o.packagingCharge.unitsPerCharge || 1}` : 'None';
        case 'price': return money(o.price);
        case 'variantsEnabled': case 'priceIncludesGst': case 'isReturnable': return o[k] ? 'Yes' : 'No';
        case 'discountPercent': return `${o.discountPercent || 0}%`;
        default: return o[k] == null ? '' : String(o[k]);
    }
};

/** Every photo of an item, cover first (an old item holds only `image`). */
export const photosOf = (o) => (Array.isArray(o?.images) && o.images.length ? o.images : o?.image ? [o.image] : []);

/** Fields of a waiting product change as { key, label, kind, before, after }, `before` from the live product and `after` from the waiting values. */
export const foodEdits = (live, pe) => {
    const after = { ...live, ...(pe?.changes || {}) };
    const keys = Object.keys(pe?.changes || {});
    const wanted = new Set(keys.filter((k) => FOOD_LABELS[k] !== undefined && FOOD_LABELS[k] !== null));
    if (wanted.has('images')) wanted.delete('image'); // the cover is the first of the photos: one line in the review, not two
    if (keys.includes('basePrice') && !wanted.has('price')) wanted.add('price');
    return [...wanted].map((k) => ({
        key: k, label: FOOD_LABELS[k], kind: k === 'image' || k === 'images' ? 'images' : 'text',
        before: k === 'image' ? (live.image ? [live.image] : []) : k === 'images' ? photosOf(live) : fmtFood(k, live),
        after: k === 'image' ? (after.image ? [after.image] : []) : k === 'images' ? photosOf(after) : fmtFood(k, after),
    }));
};

/** The same for a category; `parentName` turns a parent id into its name. */
export const categoryEdits = (live, pe, parentName = () => '') => {
    const after = { ...live, ...(pe?.changes || {}) };
    return Object.keys(pe?.changes || {}).filter((k) => CATEGORY_LABELS[k]).map((k) => ({
        key: k, label: CATEGORY_LABELS[k], kind: k === 'image' ? 'images' : 'text',
        before: k === 'image' ? (live.image ? [live.image] : []) : k === 'parentId' ? parentName(live.parentId) : live[k] || '',
        after: k === 'image' ? (after.image ? [after.image] : []) : k === 'parentId' ? parentName(after.parentId) : after[k] || '',
    }));
};
