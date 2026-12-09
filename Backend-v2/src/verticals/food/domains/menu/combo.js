/**
 * Combos: several existing dishes sold together as one menu entry at one fixed price ("Burger + Fries + Coke, Rs 199").
 * Pure rules, no database (ported from the old shared/combo.js). The service resolves prices and states and hands them in.
 *
 * A component is a catalogue pick (itemId [+ variantId]) or a manually typed one (manualName + manualPrice) for a giveaway
 * that has no menu entry. Rows for the same dish+size are merged by adding quantities.
 *
 * Money is split back across the components in proportion to their list prices, floored to paise, with the remainder on
 * the largest line, so the parts always sum to exactly what the customer paid (commission and POS are per line).
 */
export const MIN_COMBO_COMPONENTS = 2;
export const MAX_COMBO_COMPONENTS = 10;
export const MAX_COMBO_UNITS = 20;
export const MAX_COMBOS_PER_RESTAURANT = 25;

const toPositiveInt = (value, fallback = 0) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    const i = Math.floor(n);
    return i > 0 ? i : fallback;
};
const toMoney = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100) / 100;
};
const idOf = (value) => (value == null ? '' : String(value));
const manualKeyOf = (c = {}) => `${String(c.manualName || '').trim().toLowerCase()}::${Number(c.manualPrice) || 0}`;

/** Dish AND size: "Pizza (Small)" and "Pizza (Large)" are different rows. */
export const componentKey = (c = {}) => (c.itemId ? `${idOf(c.itemId)}::${idOf(c.variantId)}` : `manual::${manualKeyOf(c)}`);
const dishIdentity = (c = {}) => (c.itemId ? idOf(c.itemId) : componentKey(c));

/** Clean what the panel sent: coerce quantities, drop empty rows, merge duplicates (twice the same dish = two of it). */
export function normalizeComboComponents(rows = []) {
    if (!Array.isArray(rows)) return [];
    const merged = new Map();
    for (const row of rows.slice(0, 100)) {
        const itemId = idOf(row?.itemId ?? row?._id ?? row?.foodId).trim();
        const manualName = itemId ? '' : String(row?.manualName || '').trim().slice(0, 120);
        let component;
        if (itemId) component = { itemId, variantId: idOf(row?.variantId).trim() || null, quantity: toPositiveInt(row?.quantity, 1) };
        else if (manualName) component = { itemId: null, variantId: null, manualName, manualPrice: toMoney(row?.manualPrice), quantity: toPositiveInt(row?.quantity, 1) };
        else continue;
        const key = componentKey(component);
        const existing = merged.get(key);
        if (existing) existing.quantity += component.quantity;
        else merged.set(key, component);
    }
    return [...merged.values()];
}

/** Structural rules only. Returns a reason instead of throwing. */
export function validateComboComposition(components = []) {
    if (new Set(components.map(dishIdentity)).size < MIN_COMBO_COMPONENTS) return { ok: false, reason: `Pick at least ${MIN_COMBO_COMPONENTS} different dishes for a combo.` };
    if (components.length > MAX_COMBO_COMPONENTS) return { ok: false, reason: `A combo can hold at most ${MAX_COMBO_COMPONENTS} dishes.` };
    const units = components.reduce((s, c) => s + toPositiveInt(c.quantity, 1), 0);
    if (units > MAX_COMBO_UNITS) return { ok: false, reason: `A combo can hold at most ${MAX_COMBO_UNITS} items in total.` };
    return { ok: true, reason: '' };
}

const unitOf = (c, priceByKey) => (c.itemId ? Number(priceByKey.get(componentKey(c)) ?? 0) : Number(c.manualPrice) || 0);

/** What the same dishes cost bought separately. */
export function computeComponentTotal(components = [], priceByKey = new Map()) {
    let total = 0;
    for (const c of components) {
        const unit = unitOf(c, priceByKey);
        if (Number.isFinite(unit) && unit >= 0) total += unit * toPositiveInt(c.quantity, 1);
    }
    return toMoney(total);
}

/** Above zero and strictly cheaper than its parts (otherwise it is not an offer and "you save" goes negative). */
export function validateComboPrice(comboPrice, componentTotal) {
    const price = Number(comboPrice);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: 'Set a combo price above zero.' };
    if (!(componentTotal > 0)) return { ok: false, reason: 'These dishes have no price yet, so a combo cannot be priced.' };
    if (price >= componentTotal) return { ok: false, reason: `A combo has to be cheaper than its parts. These dishes cost ${toMoney(componentTotal)} separately.` };
    return { ok: true, reason: '' };
}

export function computeComboSaving(componentTotal, comboPrice) {
    const total = toMoney(componentTotal);
    const price = toMoney(comboPrice);
    const amount = toMoney(Math.max(0, total - price));
    return { componentTotal: total, comboPrice: price, amount, percent: total > 0 ? Math.round((amount / total) * 100) : 0 };
}

/** Split the fixed price across the components pro rata to list price; shares sum to the price exactly. */
export function allocateComboPrice(components = [], priceByKey = new Map(), comboPrice = 0) {
    const rows = components.map((component) => {
        const quantity = toPositiveInt(component.quantity, 1);
        const raw = unitOf(component, priceByKey);
        const unit = Number.isFinite(raw) && raw > 0 ? raw : 0;
        return { component, key: componentKey(component), quantity, unit, lineList: toMoney(unit * quantity), paise: 0 };
    });
    const listTotal = rows.reduce((s, r) => s + r.lineList, 0);
    const units = rows.reduce((s, r) => s + r.quantity, 0) || 1;
    const targetPaise = Math.round(toMoney(comboPrice) * 100);
    let allocated = 0;
    for (const r of rows) {
        r.paise = Math.floor(targetPaise * (listTotal > 0 ? r.lineList / listTotal : r.quantity / units));
        allocated += r.paise;
    }
    if (targetPaise !== allocated && rows.length) rows.reduce((a, b) => (b.lineList > a.lineList ? b : a), rows[0]).paise += targetPaise - allocated;
    return rows.map((r) => ({
        key: r.key, itemId: r.component.itemId, variantId: r.component.variantId, manualName: r.component.itemId ? '' : r.component.manualName || '',
        quantity: r.quantity, listUnitPrice: toMoney(r.unit), listLineTotal: r.lineList,
        comboLineTotal: toMoney(r.paise / 100), comboUnitPrice: toMoney(r.paise / 100 / r.quantity),
    }));
}

/**
 * Can this combo be ordered right now? `stateByItemId` maps a component's itemId to the dish's live state
 * ({ isActive, isAvailable, approvalStatus, restaurantId, variantIds }). A component dish that is missing, delisted,
 * not approved, from another restaurant, or whose chosen size was removed HIDES the combo; one merely out of stock makes
 * it UNAVAILABLE (shown greyed out). A manual row has no catalogue entry and never blocks.
 */
export function resolveComboState(combo, stateByItemId = new Map(), at = new Date()) {
    const blockedBy = [];
    let hidden = false;
    // The selling window: before it opens or after it closes the combo is not on the menu at all.
    if (combo?.comboStartDate && at < new Date(combo.comboStartDate)) { hidden = true; blockedBy.push({ name: combo.name || 'This combo', reason: 'not on sale yet' }); }
    if (combo?.comboEndDate && at >= new Date(combo.comboEndDate)) { hidden = true; blockedBy.push({ name: combo.name || 'This combo', reason: 'offer has ended' }); }
    // Stock: a combo with a limit that has run out stays on the menu, shown as unavailable.
    if (combo?.comboStock !== null && combo?.comboStock !== undefined && Number(combo.comboStock) <= 0) blockedBy.push({ name: combo.name || 'This combo', reason: 'sold out' });
    for (const c of combo?.comboComponents || []) {
        if (!c.itemId) continue;
        const s = stateByItemId.get(String(c.itemId));
        const name = c.nameSnapshot || 'A dish';
        if (!s || s.isActive === false || s.approvalStatus !== 'approved' || String(s.restaurantId) !== String(combo.restaurantId)
            || (c.variantId && !(s.variantIds || []).includes(String(c.variantId)))) {
            hidden = true;
            blockedBy.push({ itemId: String(c.itemId), name, reason: 'no longer on the menu' });
        } else if (s.isAvailable === false) {
            blockedBy.push({ itemId: String(c.itemId), name, reason: 'unavailable' });
        }
    }
    return { hidden, available: blockedBy.length === 0, blockedBy };
}
