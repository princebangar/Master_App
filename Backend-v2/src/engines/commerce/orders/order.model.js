import mongoose from 'mongoose';
import { ALL_STATUSES, ORDER_STATUS } from './orderStatus.js';
import { nextSequence } from '../../../core/counters/counter.js';

/**
 * The order document. A FACTORY, because every commerce vertical has the same order with a
 * different collection: food is `food_orders`, quick commerce will be `qc_orders`.
 *
 *   createOrderModel({ modelName: 'FoodOrder', collection: 'food_orders', idPrefix: 'FOD' })
 *
 * Field names, types and indexes match the live food_orders documents exactly, so the old and
 * the new backend can share a database.
 *
 * ORDER NUMBERS. New orders get `<prefix>-<8 digit counter>` from core/counters, starting at
 * 10,000,000. The old format was a prefix plus SEVEN digits (four from the clock, three random),
 * so it duplicated around ten thousand orders (and the colliding order failed to be created); an
 * eight-digit counter can neither collide with itself nor with any old seven-digit number.
 */

const { ObjectId, Mixed } = mongoose.Schema.Types;

const orderItemSchemaFor = (addonModel = 'FoodAddon') => new mongoose.Schema(
    {
        itemId: { type: String, required: true, trim: true },
        name: { type: String, required: true, trim: true },
        variantId: { type: String, trim: true, default: '' },
        variantName: { type: String, trim: true, default: '' },
        variantPrice: { type: Number, min: 0, default: 0 },
        price: { type: Number, required: true, min: 0 },
        quantity: { type: Number, required: true, min: 1 },
        isVeg: { type: Boolean, default: true },
        image: { type: String, default: '' },
        notes: { type: String, default: '' },
        // Per-unit packaging charge at order time (RESTAURANT packaging mode).
        foodPackagingCharge: { type: Number, min: 0, default: 0 },
        // Add-ons are SNAPSHOTTED, not referenced: one renamed or repriced next week must not
        // change what this customer was shown and charged, and the kitchen needs the name even
        // if the add-on is later deleted. Priced per unit of the item.
        addons: {
            type: [new mongoose.Schema({
                addonId: { type: ObjectId, ref: addonModel, required: true },
                name: { type: String, required: true, trim: true },
                price: { type: Number, required: true, min: 0 }, // per piece
                quantity: { type: Number, min: 1, default: 1 }, // "Ketchup x2" is 2
            }, { _id: false })],
            default: [],
        },
        // Per-unit total of the add-ons, stamped so pricing never re-derives it.
        addonsTotal: { type: Number, min: 0, default: 0 },
        // A spend-threshold reward the server added, not something the customer chose. Stored so
        // the kitchen sends it and support can tell a genuine freebie from a mispriced item.
        isFreebie: { type: Boolean, default: false },
        freebie: {
            minOrderValue: { type: Number, min: 0, default: 0 },
            rewardType: { type: String, enum: ['item', 'addon', 'manual'], default: 'item' }, // 'manual' = a reward named by the store (no menu item): an order carrying one used to fail validation
        },
        // The free half of a buy-one-get-one line, split off the paid half at pricing time.
        isBogoFree: { type: Boolean, default: false },
        bogo: {
            buyQty: { type: Number, min: 1, default: 1 },
            getQty: { type: Number, min: 1, default: 1 },
            sourceItemId: { type: String, trim: true, default: '' },
        },
        // A combo: several dishes sold as one line at one price. Components are copied onto the
        // order so the kitchen makes what was sold even if they are renamed or deleted later.
        // `allocatedLineTotal` is each component's pro-rata share; the shares sum to the line.
        isCombo: { type: Boolean, default: false },
        // Whether this line can be returned, and for how many days after delivery, as the product said when ordered (Quick Commerce).
        isReturnable: { type: Boolean, default: undefined },
        returnDays: { type: Number, min: 0, default: undefined },
        // Sold from the 99 Store at the dish's special price: `price` is that price and `listPrice` the normal price at the time (a snapshot).
        store99: { type: Boolean, default: false },
        listPrice: { type: Number, min: 0, default: undefined },
        comboComponents: {
            type: [new mongoose.Schema(
                {
                    itemId: { type: String, trim: true, default: '' },
                    variantId: { type: String, trim: true, default: '' },
                    quantity: { type: Number, min: 1, default: 1 },
                    name: { type: String, trim: true, default: '' },
                    variantName: { type: String, trim: true, default: '' },
                    listUnitPrice: { type: Number, min: 0, default: 0 },
                    allocatedLineTotal: { type: Number, min: 0, default: 0 },
                },
                { _id: false },
            )],
            default: [],
        },
    },
    { _id: false },
);
const orderItemSchema = orderItemSchemaFor();


const deliveryAddressSchema = new mongoose.Schema(
    {
        label: {
            type: String,
            enum: ['Home', 'Office', 'Other'],
            default: 'Home',
            set: (v) => (v == null || v === '' ? v : ({ home: 'Home', office: 'Office', work: 'Office' }[String(v).trim().toLowerCase()] || 'Other')),
        },
        name: { type: String, default: '', trim: true },
        fullName: { type: String, default: '', trim: true },
        street: { type: String, required: true, trim: true },
        additionalDetails: { type: String, default: '', trim: true },
        city: { type: String, required: true, trim: true },
        state: { type: String, required: true, trim: true },
        zipCode: { type: String, default: '', trim: true },
        phone: { type: String, default: '', trim: true },
        location: {
            type: { type: String, enum: ['Point'], default: 'Point' },
            coordinates: { type: [Number], default: undefined },
        },
    },
    { _id: false },
);

// Fields below with NO default are deliberate: an order written before the field existed must
// fall through to the live setting or to an older field (`commissionableAmount ?? subtotal`),
// and a default of 0 would be indistinguishable from a value that was really stamped as 0.
const pricingSchema = new mongoose.Schema(
    {
        subtotal: { type: Number, required: true, min: 0 },
        tax: { type: Number, default: 0, min: 0 },
        packagingFee: { type: Number, default: 0, min: 0 },
        deliveryFee: { type: Number, default: 0, min: 0 },
        deliveryFeeBreakdown: { type: Mixed, default: null },
        adminDeliveryCommissionEnabled: { type: Boolean, default: false },
        adminDeliveryCommissionPercent: { type: Number, default: 0, min: 0, max: 100 },
        adminDeliveryCommissionAmount: { type: Number, default: 0, min: 0 },
        riderDeliveryEarningAfterAdminCommission: { type: Number, default: 0, min: 0 },
        deliveryPartnerIncentiveEnabled: { type: Boolean, default: false },
        deliveryPartnerIncentivePercent: { type: Number, default: 0, min: 0, max: 100 },
        deliveryPartnerIncentiveAmount: { type: Number, default: 0, min: 0 },
        deliveryPartnerIncentiveEligible: { type: Boolean, default: false },
        platformFee: { type: Number, default: 0, min: 0 },
        surgeAmount: { type: Number, default: 0, min: 0 },
        restaurantCommission: { type: Number, default: 0, min: 0 },
        // Which rate produced the commission above (stamped at settlement): 'schedule_restaurant' | 'schedule_platform' | 'restaurant_default' | 'plan_mode' | 'none'.
        commissionSource: { type: String, trim: true },
        commissionScheduleId: { type: mongoose.Schema.Types.ObjectId, default: null },
        commissionLabel: { type: String, trim: true },
        // Which model this order was billed under, captured at placement, so switching the
        // platform to plan billing cannot retroactively change orders already placed.
        monetizationMode: { type: String, enum: ['commission', 'plan'] },
        discount: { type: Number, default: 0, min: 0 },
        // Whether the PLATFORM funded the coupon (decides who bears it in settlement).
        discountFundedByPlatform: { type: Boolean },
        // What the buy-one-get-one units were worth. Recorded, not deducted.
        bogoSavings: { type: Number, default: 0, min: 0 },
        // The customer's bill, line by line, exactly as shown. Stored because every input can
        // move later (GST rate, platform fee), and a bill re-derived months on is not the bill
        // anyone agreed to.
        bill: { type: Mixed, default: null },
        // What restaurant commission is charged on: the food net of GST.
        commissionableAmount: { type: Number, min: 0 },
        pricesIncludeGst: { type: Boolean, default: false },
        gstInclusiveItemAmount: { type: Number, default: 0, min: 0 },
        // Who the packaging charge belongs to: 'RESTAURANT' or 'ADMIN'. The payout ledger reads it.
        packagingMode: { type: String, default: '', trim: true },
        netItemAmount: { type: Number, min: 0 },
        netPackagingFee: { type: Number, min: 0 },
        gstRate: { type: Number, min: 0, max: 100 },
        // These keep a 0 default because 0 is their true historical value: a legacy order had
        // none of the platform-fee GST, tip or round-off.
        platformFeeGst: { type: Number, default: 0, min: 0 },
        platformFeeGstRate: { type: Number, default: 0, min: 0, max: 100 },
        tip: { type: Number, default: 0, min: 0 }, // the rider's money: never taxed or commissioned
        roundOff: { type: Number, default: 0 }, // signed
        totalBeforeTip: { type: Number, min: 0 },
        total: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR' },
        // Which coupon paid for the discount. Declared so the strict schema does not drop it.
        couponCode: { type: String, default: null, trim: true },
        appliedCoupon: { type: Mixed, default: null },
    },
    { _id: false },
);

const paymentSchema = new mongoose.Schema(
    {
        method: { type: String, enum: ['cash', 'razorpay', 'razorpay_qr', 'wallet'], required: true },
        status: {
            type: String,
            enum: ['cod_pending', 'created', 'authorized', 'paid', 'failed', 'refunded', 'pending_qr'],
            default: 'cod_pending',
        },
        amountDue: { type: Number, min: 0 },
        razorpay: { orderId: { type: String }, paymentId: { type: String }, signature: { type: String } },
        qr: {
            qrId: { type: String },
            imageUrl: { type: String },
            paymentLinkId: { type: String },
            shortUrl: { type: String },
            status: { type: String },
            expiresAt: { type: Date },
        },
        refund: {
            status: { type: String, enum: ['none', 'pending', 'processed', 'failed'], default: 'none' },
            amount: { type: Number, default: 0 },
            refundId: { type: String, default: '' },
            processedAt: { type: Date },
        },
    },
    { _id: false },
);

const dispatchSchemaFor = (riderModel = 'FoodDeliveryPartner') => new mongoose.Schema(
    {
        modeAtCreation: { type: String, enum: ['auto'], default: 'auto' },
        status: { type: String, enum: ['unassigned', 'assigned', 'accepted', 'rejected', 'cancelled'], default: 'unassigned' },
        deliveryPartnerId: { type: ObjectId, ref: riderModel, default: null },
        assignedAt: { type: Date },
        acceptedAt: { type: Date },
        // Partners who were offered this order, to avoid repeats and track timeouts.
        offeredTo: [{
            partnerId: { type: ObjectId, ref: riderModel },
            at: { type: Date, default: Date.now },
            action: { type: String, enum: ['offered', 'rejected', 'timeout'], default: 'offered' },
        }],
        dispatchingAt: { type: Date },
        // 'manual' while an admin's pick is waiting on that rider: auto-dispatch leaves the
        // order alone until manualDeadlineAt, after which the expiry sweep hands it back.
        assignMode: { type: String, enum: ['auto', 'manual'], default: 'auto' },
        assignedBy: {
            adminId: { type: ObjectId, default: null },
            name: { type: String, default: '' },
            at: { type: Date, default: null },
        },
        manualDeadlineAt: { type: Date },
    },
    { _id: false },
);
const dispatchSchema = dispatchSchemaFor();


const deliveryStateSchema = new mongoose.Schema(
    {
        currentPhase: {
            type: String,
            enum: ['en_route_to_pickup', 'at_pickup', 'en_route_to_delivery', 'at_drop', 'delivered', 'completed'],
            default: 'en_route_to_pickup',
        },
        status: { type: String, default: '' },
        reachedPickupAt: { type: Date, default: null },
        // The kitchen tapped Ready after the rider had already arrived (the status is then past ready_for_pickup and does not move).
        kitchenReadyAt: { type: Date, default: null },
        reachedDropAt: { type: Date, default: null },
        pickedUpAt: { type: Date, default: null },
        deliveredAt: { type: Date, default: null },
        // The restaurant's bill, photographed by the rider at pickup (a link this server issued).
        billImageUrl: { type: String, default: '' },
    },
    { _id: false },
);

const statusHistorySchema = new mongoose.Schema(
    {
        at: { type: Date, default: Date.now },
        byRole: { type: String, enum: ['USER', 'RESTAURANT', 'DELIVERY_PARTNER', 'ADMIN', 'SYSTEM'] },
        byId: { type: ObjectId },
        from: { type: String },
        to: { type: String },
        note: { type: String, default: '' },
    },
    { _id: false },
);

const entityRatingSchema = new mongoose.Schema(
    {
        rating: { type: Number, min: 1, max: 5 },
        comment: { type: String, default: '', trim: true },
        ratedAt: { type: Date, default: Date.now },
        // The rated party's public answer to the rating (a restaurant replying to its review).
        reply: { type: String, default: '', trim: true, maxlength: 500 },
        repliedAt: { type: Date, default: null },
    },
    { _id: false },
);

const ratingsSchema = new mongoose.Schema(
    {
        restaurant: { type: entityRatingSchema, default: undefined },
        deliveryPartner: { type: entityRatingSchema, default: undefined },
        // The CUSTOMER, rated by the delivery partner after handover.
        customer: { type: entityRatingSchema, default: undefined },
    },
    { _id: false },
);

const deliveryVerificationSchema = new mongoose.Schema(
    { dropOtp: { required: { type: Boolean, default: false }, verified: { type: Boolean, default: false }, attempts: { type: Number, default: 0, min: 0 } } },
    { _id: false },
);

const isValidPoint = (loc) =>
    loc && Array.isArray(loc.coordinates) && loc.coordinates.length === 2
    && loc.coordinates.every((n) => typeof n === 'number' && Number.isFinite(n));

export const ORDER_ID_START = 10_000_000;

export const createOrderModel = ({ modelName, collection, idPrefix, customerModel = 'Customer', restaurantModel = 'FoodRestaurant', zoneModel = 'FoodZone', riderModel = 'FoodDeliveryPartner', addonModel = 'FoodAddon', extraFields = {} }) => {
    if (mongoose.models[modelName]) return mongoose.models[modelName];

    const orderSchema = new mongoose.Schema(
        {
            order_id: { type: String, unique: true, sparse: true, index: true },
            // Compatibility alias: satisfies a unique index `orderId_1` found in legacy deployments.
            orderId: { type: String, unique: true, sparse: true, index: true },
            userId: { type: ObjectId, ref: customerModel, required: true },
            restaurantId: { type: ObjectId, ref: restaurantModel, required: true },
            zoneId: { type: ObjectId, ref: zoneModel, index: true },
            transactionId: { type: ObjectId, ref: 'FoodTransaction', index: true },
            items: { type: [orderItemSchemaFor(addonModel)], required: true, validate: (v) => Array.isArray(v) && v.length > 0 },
            deliveryAddress: { type: deliveryAddressSchema, required: true },
            customerName: { type: String, default: '', trim: true },
            customerPhone: { type: String, default: '', trim: true },
            pricing: { type: pricingSchema, required: false },
            // Denormalized payment snapshot for fast reads and legacy clients. The authoritative
            // audit trail is the `payment_order_payments` collection (core/payments/orderPayment.js).
            payment: { type: paymentSchema, required: false },
            orderStatus: { type: String, enum: ALL_STATUSES, default: ORDER_STATUS.CREATED },
            dispatch: { type: dispatchSchemaFor(riderModel), default: () => ({}) },
            deliveryState: { type: deliveryStateSchema, default: () => ({}) },
            statusHistory: { type: [statusHistorySchema], default: [] },
            ratings: { type: ratingsSchema, default: () => ({}) },
            note: { type: String, default: '', trim: true },
            // Why and by whom an order ended without delivery; shown on the customer's order list.
            cancellationReason: { type: String, default: '', trim: true },
            cancelledBy: { type: String, enum: ['user', 'restaurant', 'admin', 'system', ''], default: '' },
            cancelledAt: { type: Date, default: null },
            // The cancellation policy this order was placed under: { version, hash, policy }. Copied at placing so a later
            // admin edit never changes this order (see core/settings/cancellationPolicy.js). Absent on older orders = shipped default.
            cancellationPolicy: { type: Mixed, default: null },
            // What the cancellation cost, in integer paise, written in the SAME update that cancels the order, plus when
            // its money (refund, fee, restaurant compensation) was fully settled: { ...breakdown, settledAt }.
            cancellationResult: { type: Mixed, default: null },
            // Set once the delivered order's money has been split in the ledger; the sweep skips these.
            settledAt: { type: Date, default: null },
            // The customer's pick off the admin-configured chip list, copied as text so a later
            // edit of an option never rewrites history on orders already placed with it.
            deliveryInstructions: { type: [String], default: [] },
            sendCutlery: { type: Boolean, default: true },
            deliveryFleet: { type: String, default: 'standard', trim: true },
            scheduledAt: { type: Date, default: null },
            // Normal or bulk, decided by the server at placement from the bulk setting in force THEN and copied here, so a later
            // change to the setting never reclassifies an order already placed.
            orderType: { type: String, enum: ['normal', 'bulk'], default: 'normal' },
            // Only on a bulk order (absent on a normal one). The order waits in `created` like any order; this records whether the
            // store must approve it, by when, and what became of that: pending | accepted | rejected | timeout | cancelled.
            bulk: {
                type: new mongoose.Schema({
                    approvalRequired: { type: Boolean, default: false },
                    approvalStatus: { type: String, enum: ['none', 'pending', 'accepted', 'rejected', 'timeout', 'cancelled'], default: 'none' },
                    approvalTimeoutMin: { type: Number, default: null },
                    approvalDeadline: { type: Date, default: null }, // null until the store can see the order (an online order is not visible until paid)
                    decidedAt: { type: Date, default: null },
                    reason: { type: String, default: '' }, // 'amount' | 'quantity': which line the order crossed
                    savings: { type: Number, default: 0 }, // what the slab prices took off, for the record
                    allowedVehicleTypes: { type: [String], default: [] }, // dispatch offers the order only to riders on these vehicles; empty = any
                    noRiderSince: { type: Date, default: null }, // set when dispatch found no rider on an allowed vehicle, cleared when one is offered: what the admin looks for
                }, { _id: false }),
                default: undefined,
            },
            riderBasePay: { type: Number, default: 0, min: 0 },
            riderSurgePay: { type: Number, default: 0, min: 0 },
            riderDeliveryFeeShare: { type: Number, default: 0, min: 0 },
            riderIncentivePay: { type: Number, default: 0, min: 0 },
            riderTotalPayout: { type: Number, default: 0, min: 0 },
            riderEarning: { type: Number, default: 0, min: 0 },
            // The hold before the restaurant sees a new order: when it ends, and when the order
            // was actually released to the restaurant.
            restaurantReleaseAt: { type: Date, default: null },
            restaurantReleasedAt: { type: Date, default: null },
            // Mirrors the ledger's platformNetProfit and can be negative: free delivery or a
            // platform-funded coupon costs the platform money, and a floor at 0 would hide it.
            platformProfit: { type: Number, default: 0 },
            // Where this order's coupon stands in the offer's usage count: `pending` for an online
            // order not yet paid, `counted` once it is, `released` after a cancellation.
            couponUsage: { type: String, enum: ['pending', 'counted', 'released'] },
            // Plain 4-digit handover OTP; cleared after a successful verify. Never selected by
            // default so it cannot leak to the rider through a whole-document response.
            deliveryOtp: { type: String, default: '', select: false },
            deliveryVerification: { type: deliveryVerificationSchema, default: () => ({}) },
            // How the rider proves the pickup, decided when the order was placed (see core/orders/pickupVerification.js). The method and
            // its progress are visible to the rider; the code and the QR token are not (select:false), only the restaurant can read them.
            pickupVerification: {
                method: { type: String, enum: ['otp', 'qr', 'image', 'direct'] },
                status: { type: String, enum: ['pending', 'verified'], default: 'pending' },
                source: { type: String, default: '' },
                disabled: { type: Boolean, default: false },
                attempts: { type: Number, default: 0, min: 0 },
                issuedAt: { type: Date, default: null },
                expiresAt: { type: Date, default: null },
                verifiedAt: { type: Date, default: null },
                verifiedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
                proofUrl: { type: String, default: '' },
            },
            pickupOtp: { type: String, default: undefined, select: false },
            pickupToken: { type: String, default: undefined, select: false },
            // Latest rider location for this order (GeoJSON Point).
            lastRiderLocation: { type: { type: String, enum: ['Point'] }, coordinates: { type: [Number] } },
            lastRiderLocationAt: { type: Date }, // when that fix was taken
            // PetPooja POS invoice data captured on a successful sync.
            ...extraFields,
            petpooja: {
                orderId: { type: String, default: '' },
                invoiceNo: { type: String, default: '' },
                invoiceUrl: { type: String, default: '' },
            },
        },
        { collection, timestamps: true },
    );

    orderSchema.index({ 'deliveryAddress.location': '2dsphere' });
    orderSchema.index({ lastRiderLocation: '2dsphere' });
    orderSchema.index({ userId: 1, createdAt: -1 });
    orderSchema.index({ restaurantId: 1, orderStatus: 1, createdAt: -1 });
    orderSchema.index({ restaurantId: 1, createdAt: -1 }); // the partner's order list (newest first, every status)
    orderSchema.index({ 'dispatch.deliveryPartnerId': 1, orderStatus: 1 });
    orderSchema.index({ 'dispatch.status': 1, orderStatus: 1 });
    orderSchema.index({ 'dispatch.status': 1, orderStatus: 1, updatedAt: -1 });
    orderSchema.index({ 'dispatch.deliveryPartnerId': 1, 'dispatch.status': 1, updatedAt: -1 });
    orderSchema.index({ 'dispatch.assignMode': 1, 'dispatch.status': 1, 'dispatch.manualDeadlineAt': 1 });
    orderSchema.index({ orderStatus: 1, 'bulk.approvalDeadline': 1 }, { sparse: true }); // the sweep for bulk orders the store never answered
    orderSchema.index({ 'payment.status': 1, createdAt: -1 });
    orderSchema.index({ 'payment.method': 1, createdAt: -1 });

    // A GeoJSON Point with no coordinates is rejected by the 2dsphere index ("Can't extract geo
    // keys"), which made order creation fail for any address lacking coordinates. type defaults
    // to 'Point' while coordinates does not, so drop the whole sub-object unless it is a valid pair.
    orderSchema.pre('save', function dropBadPoints(next) {
        if (this.deliveryAddress?.location && !isValidPoint(this.deliveryAddress.location)) this.deliveryAddress.location = undefined;
        if (this.lastRiderLocation && !isValidPoint(this.lastRiderLocation)) this.lastRiderLocation = undefined;
        next();
    });

    orderSchema.pre('save', async function assignOrderNumber(next) {
        try {
            if (!this.order_id) {
                this.order_id = `${idPrefix}-${await nextSequence(`order:${collection}`, { start: ORDER_ID_START })}`;
            }
            this.orderId = this.order_id;
            next();
        } catch (err) {
            next(err);
        }
    });

    return mongoose.model(modelName, orderSchema);
};

export const FoodOrder = createOrderModel({ modelName: 'FoodOrder', collection: 'food_orders', idPrefix: 'FOD' });
