import mongoose from 'mongoose';

/**
 * A menu item (collection `qc_items`). Field names, types and indexes match the live
 * data exactly so the old and the new backend can share the database.
 */

const { ObjectId } = mongoose.Schema.Types;

const variantSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        // What this size is charged. Under formulation pricing this is already the final
        // figure; the struck-through saving is shown separately, never subtracted again.
        price: { type: Number, required: true, min: 0 },
        // What the size costs before any global adjustment, so a later global run derives
        // from it instead of compounding on the already-adjusted price. null on older rows.
        basePrice: { type: Number, min: 0, default: null },
        // The struck-through comparison for THIS size, decided by the last global run.
        // Lives on the size (not the dish) so a save through the model does not drop it.
        formulationStrikePrice: { type: Number, min: 0, default: null },
        // Add-ons offered only when this size is chosen. Added to the dish's own list, so an
        // empty list means "nothing extra for this size", not "no add-ons".
        addonIds: { type: [{ type: ObjectId, ref: 'QCAddon' }], default: [] },
        // The same pairings with a price for THIS size (extra cheese costs more on a large).
        // price null = use the add-on's own price. addonIds is kept in step as a plain list.
        addons: {
            type: [new mongoose.Schema(
                { addonId: { type: ObjectId, ref: 'QCAddon', required: true }, price: { type: Number, min: 0, default: null } },
                { _id: false },
            )],
            default: [],
        },
        // Per-size order quantity limits; null means the dish's own limit applies. Each
        // bound falls back independently. 0 = no minimum for this size.
        minOrderQuantity: { type: Number, min: 0, default: null },
        maxOrderQuantity: { type: Number, min: 0, default: null },
        petpoojaVariantId: { type: String, trim: true, default: '' },
        // Bulk slabs for THIS size: from `minQty` units each costs `unitPrice` (lower than `price`). Checked on save by
        // core/pricing/bulkSlabs.js and applied at quote time; empty = no bulk price.
        bulkSlabs: {
            type: [new mongoose.Schema({ minQty: { type: Number, min: 2, required: true }, unitPrice: { type: Number, min: 0, required: true } }, { _id: false })],
            default: [],
        },
        // Units on the shelf of this size. null = not tracked (sells without limit). Changed only through stock/inventory.service.js.
        stockQty: { type: Number, min: 0, default: null },
        lowStockThreshold: { type: Number, min: 0, default: null },
        sku: { type: String, trim: true, default: '' },
    },
    { _id: true },
);

const comboComponentSchema = new mongoose.Schema(
    {
        // null for a manually typed component; the snapshots below carry what was typed.
        itemId: { type: ObjectId, ref: 'QCItem', default: null },
        variantId: { type: ObjectId, default: null },
        quantity: { type: Number, min: 1, default: 1 },
        // Snapshotted by name and price at save time so a kitchen ticket printed next year
        // stays readable after a component is renamed, repriced or removed.
        nameSnapshot: { type: String, trim: true, default: '' },
        variantNameSnapshot: { type: String, trim: true, default: '' },
        listUnitPrice: { type: Number, min: 0, default: 0 },
        allocatedLineTotal: { type: Number, min: 0, default: 0 },
    },
    { _id: false },
);

const scheduleDaySchema = new mongoose.Schema(
    {
        day: { type: String, enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], required: true },
        isAvailable: { type: Boolean, default: true },
        startTime: { type: String, trim: true, default: '09:00' },
        endTime: { type: String, trim: true, default: '22:00' },
        // The hours the item is ON, or the hours it is OFF (a kitchen break). 'available'
        // is what every schedule stored before this field existed means.
        mode: { type: String, enum: ['available', 'unavailable'], default: 'available' },
    },
    { _id: false },
);

const foodSchema = new mongoose.Schema(
    {
        restaurantId: { type: ObjectId, ref: 'QCSeller', required: true, index: true },
        categoryId: { type: ObjectId, ref: 'QCCategory', index: true },
        categoryName: { type: String, trim: true, default: '' },
        name: { type: String, required: true, trim: true, index: true },
        description: { type: String, trim: true, default: '' },
        // The selling price. Authoritative: subtotals, commission and payouts all read it.
        price: { type: Number, required: true, min: 0 },
        // What the dish is worth before any discount (the number struck through). null means
        // the row predates the field: treated as "undiscounted, base equals price", not 0.
        basePrice: { type: Number, min: 0, default: null },
        discountPercent: { type: Number, min: 0, max: 100, default: 0 },
        // The one active global price adjustment, as a percent of basePrice. Stored rather
        // than applied, so a run REPLACES it instead of compounding (+20% twice used to take
        // Rs 100 to Rs 216). Kept for rows written before the split below; read as fallback.
        formulationPercent: { type: Number, min: -90, max: 300, default: 0 },
        // The struck-through figure the last run set. null means the markup figure applies.
        formulationStrikePrice: { type: Number, min: 0, default: null },
        // The two adjustments, accumulated separately: markup raises only the struck
        // comparison (nobody pays more); discount lowers what is charged.
        formulationMarkupPercent: { type: Number, min: 0, max: 300, default: 0 },
        formulationDiscountPercent: { type: Number, min: 0, max: 90, default: 0 },
        // basePrice x (1 + formulationPercent / 100), materialised for sorting and filtering.
        formulationPrice: { type: Number, min: 0, default: null },
        // Whether `price` already contains GST. undefined (not false) when unanswered, which
        // means "use the restaurant's own setting".
        priceIncludesGst: { type: Boolean, default: undefined },
        /** Retired in favour of basePrice/discountPercent; kept so existing rows are not erased. */
        mrp: { type: Number, min: 0, default: null },
        /** Retired alongside `mrp`. */
        otherPrice: { type: Number, min: 0, default: 0 },
        // Whether this dish is sold by its variants. OFF keeps the variants stored but sells
        // at the base price; the order path then ignores a client-sent variantId, so a stale
        // cart line is charged the base price instead of failing.
        variantsEnabled: { type: Boolean, default: false },
        variants: { type: [variantSchema], default: [] },
        // Which of the restaurant's add-ons may be chosen with THIS dish. An empty list
        // means no add-ons, never "all of them".
        addonIds: { type: [{ type: ObjectId, ref: 'QCAddon' }], default: [] },
        // "Goes well with": dishes of the same restaurant shown beside this one.
        suggestedItemIds: { type: [{ type: ObjectId, ref: 'QCItem' }], default: [] },
        image: { type: String, trim: true, default: '' },
        // Up to 6 photos the customer can swipe through. `image` is always the cover (images[0]); old items hold only `image`.
        images: { type: [String], default: [] },
        foodType: { type: String, enum: ['Veg', 'Non-Veg'], default: 'Non-Veg' },
        isActive: { type: Boolean, default: true, index: true },
        isAvailable: { type: Boolean, default: true, index: true },
        // When an out-of-stock dish is expected back. null: the restaurant gave no time and
        // the app must not invent one. Only meaningful while isAvailable is false.
        stockResumeAt: { type: Date, default: null },
        isRecommended: { type: Boolean, default: false, index: true },
        // Admin-curated shelf for the Rs 99 store. The price ceiling is enforced at read
        // time, so a dish that later rises above Rs 99 drops out on its own.
        showIn99Store: { type: Boolean, default: false, index: true },
        // Set when an admin removes a dish from the shelf by hand, so a later backfill does
        // not quietly undo the curation.
        ninetyNineStoreExcluded: { type: Boolean, default: false, index: true },
        // Admin-set: ships without a delivery charge (the platform's cost, not the
        // restaurant's, so the restaurant panel never sets it).
        freeDelivery: { type: Boolean, default: false, index: true },
        // Combos: a bundle of other dishes sold as one line at one fixed price. A QCItem
        // rather than its own collection so menu, cart, pricing, commission and POS all
        // handle it as the dish the customer thinks it is.
        isCombo: { type: Boolean, default: false, index: true },
        comboComponents: { type: [comboComponentSchema], default: [] },
        // Set only when a combo was switched off automatically because a component went
        // unavailable; only an automatic disable is automatically undone.
        comboAutoDisabled: { type: Boolean, default: false },
        preparationTime: { type: String, trim: true, default: '' },
        // 0 means no minimum / no cap (ordering still needs at least 1; see
        // resolveOrderQuantityRules).
        // Bulk slabs for a product sold WITHOUT sizes (a sized product keeps them on each size). From `minQty` units each costs
        // `unitPrice`, lower than `price`. Checked on save by core/pricing/bulkSlabs.js; applied at quote time.
        bulkSlabs: {
            type: [new mongoose.Schema({ minQty: { type: Number, min: 2, required: true }, unitPrice: { type: Number, min: 0, required: true } }, { _id: false })],
            default: [],
        },
        minOrderQuantity: { type: Number, min: 0, default: 1 },
        maxOrderQuantity: { type: Number, min: 0, default: 0 },
        // Per-unit packaging charge, used only when admin runs packaging in RESTAURANT mode.
        packagingCharge: {
            isEnabled: { type: Boolean, default: false },
            amount: { type: Number, min: 0, default: 0 },
            // One charge covers this many units: 3 means 1-3 pay one charge, 4-6 two, ...
            unitsPerCharge: { type: Number, min: 1, max: 999, default: 1 },
        },
        // Optional serving windows, e.g. breakfast 08:00-11:30. Off by default, so an item
        // without one is always orderable. Wall-clock in `timezone`.
        availabilitySchedule: {
            isEnabled: { type: Boolean, default: false },
            timezone: { type: String, trim: true, default: 'Asia/Kolkata' },
            days: { type: [scheduleDaySchema], default: [] },
        },
        approvalStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'approved', index: true },
        rejectionReason: { type: String, trim: true, default: '' },
        requestedAt: { type: Date },
        approvedAt: { type: Date },
        rejectedAt: { type: Date },
        // An owner's change to this LIVE product, waiting for an admin (see menu/pendingEdit.js). Customers never read it.
        pendingEdit: { type: mongoose.Schema.Types.Mixed, default: undefined },
        petpoojaItemId: { type: String, trim: true, default: '' },
        // Stock of the item itself (when it has no sizes, or as the fallback). null = not tracked. Changed only through stock/inventory.service.js.
        stockQty: { type: Number, min: 0, default: null },
        lowStockThreshold: { type: Number, min: 0, default: null },
        // True when the store switched the item off by hand: a restock must not switch it back on.
        stockOffMode: { type: Boolean, default: false },
        sku: { type: String, trim: true, default: '' },
        brand: { type: String, trim: true, default: '' },
        // The pack label customers read ("500 g", "1 L", "Pack of 6").
        unitLabel: { type: String, trim: true, default: '' },
        barcode: { type: String, trim: true, default: '' },
        // Whether a customer may return it, and for how many days after delivery. Off for every product that never said so.
        isReturnable: { type: Boolean, default: false },
        returnDays: { type: Number, min: 0, max: 30, default: 0 },
    },
    { collection: 'qc_items', timestamps: true },
);

foodSchema.index({ restaurantId: 1, createdAt: -1 });
foodSchema.index({ restaurantId: 1, sku: 1 });
foodSchema.index({ approvalStatus: 1, createdAt: -1 });
foodSchema.index({ approvalStatus: 1, requestedAt: -1 });
foodSchema.index({ restaurantId: 1, approvalStatus: 1, createdAt: -1 });

export const QCItem = mongoose.models.QCItem || mongoose.model('QCItem', foodSchema);
