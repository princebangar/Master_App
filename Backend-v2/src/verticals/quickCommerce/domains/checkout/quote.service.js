import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { settings as defaultSettings } from '../../../../core/settings/resolver.js';
import { mapSettings } from '../../../../core/settings/mapSettings.js';
import { computeBill, normalizeTip, DEFAULT_PLATFORM_FEE_GST_RATE } from '../../../../core/pricing/bill.js';
import { priceDelivery, pickSlab, bandFee, slabRiderEarning, riderIncentive } from '../../../../core/pricing/delivery.js';
import { qualifiesForFreeDelivery, resolveEffectiveFreeDeliveryRule } from '../../../../core/pricing/freeDelivery.js';
import { resolveEarningSlabs, resolveIncentive, resolveDeliveryFormula } from '../../../../core/pricing/earnings.js';
import { withMasterFees } from '../../../../core/pricing/platformFees.js';
import { resolvePromoCeiling, tighten } from '../../../../core/promotions/promoLimits.js';
import { createDistanceResolver } from '../../../../core/tracking/distance.js';
import { extractCoords, detectZoneId } from '../../../../core/zones/geo.js';
import { resolveSavedAddress } from '../../../../core/customers/address.service.js';
import { QCOrder } from '../orders/order.model.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCItem } from '../menu/food.model.js';
import { assertCombosOrderable } from '../menu/comboService.js';
import { QCAddon } from '../menu/addon.model.js';
import { QCFeeSettings } from '../admin/feeSettings.model.js';
import { QCZone, QCDeliverySurgeZone, QCDeliveryCommissionRule, QCServiceRadiusSettings } from '../admin/pricingConfig.models.js';
import { QCOffer } from '../offers/offers.models.js';
import { evaluateCoupon, normalizeCouponCode, ORDER_STATUSES_NOT_COUNTED_FOR_COUPONS } from '../offers/couponRules.js';
import { applyBogoToItems } from '../offers/bogo.service.js';
import { resolveFreebieForOrder } from '../offers/freebie.service.js';
import { resolveBulkSetting } from '../../../../core/orders/bulkResolve.js';
import { classifyOrder } from '../../../../core/orders/bulkSetting.js';
import { priceLine } from '../../../../core/pricing/bulkSlabs.js';
import { assertOrderQuantity, resolveCeiling, resolveOrderQuantityRules } from '../menu/quantityRules.js';
import { assertQCAvailableNow } from '../menu/availability.js';
import { loadSellableAddons, normalizeRequestedAddonIds, resolveLineAddons } from '../menu/addons.js';
import { computeQCPackagingFee, normalizePackagingConfig, resolveItemPackagingAmount, resolveItemPackagingUnits, PACKAGING_MODES } from '../menu/packaging.js';
import { resolveEffectiveServiceRadius, judgeServiceRadius, normalizeServiceRadiusSettings } from '../restaurants/serviceRadius.js';
import { QCCategory } from '../menu/category.model.js';

/**
 * The food quote: everything a customer is shown before "Place order", and exactly what the order is
 * created from. Ported from the old order-pricing service, rule for rule; see the comments on each step
 * for what each one protects.
 *
 * THE GOLDEN RULE. The server prices; the client's totals are never read. Item prices, add-on prices,
 * packaging, free-delivery flags, quantity limits and availability all come from the database. A client
 * posting price 1 for an expensive dish is charged what the menu says.
 *
 * Every external dependency is injectable so each branch can be tested.
 */

/** A cart with more distinct lines than this is not a cart. Stops a crafted request fanning out into queries. */
export const MAX_ORDER_LINES = 50;

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v ?? ''));

export const createQuoteService = ({
    settings = defaultSettings,
    distance = createDistanceResolver({ getApiKey: () => mapSettings.getDistanceMatrixApiKey() }),
    Order = QCOrder,
    now = () => new Date(),
} = {}) => {
    /**
     * Resolve the order lines against the restaurant's LIVE menu and return copies carrying
     * SERVER-authoritative prices and names, after checking ownership, availability, variant and quantity.
     */
    const resolveAuthoritativeItems = async (restaurantId, items, { ceiling = resolveCeiling(), applySlabs = false } = {}) => {
        const list = Array.isArray(items) ? items : [];
        if (!list.length) throw ApiError.badRequest('Order must contain at least one item');
        if (list.length > MAX_ORDER_LINES) throw ApiError.badRequest(`An order can have at most ${MAX_ORDER_LINES} different items`);

        const ids = [...new Set(list.map((it) => String(it?.itemId || '')).filter(Boolean))].filter(isId);
        if (!ids.length) throw ApiError.badRequest('Invalid order items');

        const menuItems = await QCItem.find({ _id: { $in: ids }, restaurantId }).lean();
        // A dish in a deactivated category (or a deactivated parent) cannot be bought, even from an old cart.
        const catIds = [...new Set(menuItems.map((m) => m.categoryId && String(m.categoryId)).filter(Boolean))];
        if (catIds.length) {
            const cats = await QCCategory.find({ _id: { $in: catIds } }).select('isActive parentId').lean();
            const parentIds = [...new Set(cats.map((c) => c.parentId && String(c.parentId)).filter(Boolean))];
            const parents = parentIds.length ? await QCCategory.find({ _id: { $in: parentIds }, isActive: false }).select('_id').lean() : [];
            const off = new Set([...cats.filter((c) => c.isActive === false).map((c) => String(c._id)), ...cats.filter((c) => parents.some((p) => String(p._id) === String(c.parentId))).map((c) => String(c._id))]);
            const hidden = menuItems.find((m) => m.categoryId && off.has(String(m.categoryId)));
            if (hidden) throw ApiError.badRequest(`"${hidden.name}" is currently unavailable`, { code: 'ITEM_UNAVAILABLE', details: { itemId: String(hidden._id) } });
        }
        const byId = new Map(menuItems.map((m) => [String(m._id), m]));
        // A combo is sold only while every dish inside it can be made (read from the live menu, never the request).
        await assertCombosOrderable(menuItems.filter((m) => m.isActive !== false && m.approvalStatus === 'approved'));

        // Add-ons for every line, in one query, validated per line below. Loaded from the PUBLISHED records,
        // so the price charged is the approved one and never what the client sent.
        const requestedAddonsByLine = list.map((it) => normalizeRequestedAddonIds(it));
        const addonsById = await loadSellableAddons(QCAddon, restaurantId, [...new Set(requestedAddonsByLine.flat())]);

        return list.map((it, index) => {
            const menu = byId.get(String(it?.itemId || ''));
            if (!menu) throw ApiError.badRequest('One or more items are not available at this restaurant');
            if (menu.isActive === false || menu.isAvailable === false || menu.approvalStatus !== 'approved') {
                throw ApiError.badRequest(`"${menu.name}" is currently unavailable`, { code: 'ITEM_UNAVAILABLE', details: { itemId: String(menu._id) } });
            }
            // Per-item serving window (breakfast only until 11:30), against the restaurant's wall clock.
            assertQCAvailableNow(menu, now());

            let price = Number(menu.price);
            let variantName = '';
            let chosenVariant = null;
            // A dish switched off variants keeps them stored but sells at its base price. A variantId can
            // still arrive (a cart line added before the toggle flipped) and is ignored, so a stale cart is
            // charged the base price instead of failing at checkout. A row from before the flag existed has
            // it undefined, which does NOT mean off.
            const sellsByVariants = menu.variantsEnabled !== false;
            const chosenVariantId = sellsByVariants ? (it?.variantId || null) : null;
            if (chosenVariantId) {
                const variant = (menu.variants || []).find((v) => String(v._id) === String(chosenVariantId));
                if (!variant) throw ApiError.badRequest(`Selected option for "${menu.name}" is not available`);
                // A size is billed at its OWN price exactly as the menu shows it. (It used to take the variant
                // price less the dish's discountPercent, which came off twice under formulation pricing: every
                // size at one restaurant was billed 16.67% under its menu price.)
                price = Number(variant.price);
                variantName = variant.name;
                chosenVariant = variant;
            }

            // Judged on the size actually chosen: a family pack capped at two must not be judged by the dish's cap of ten.
            const quantity = assertOrderQuantity(
                it?.quantity,
                resolveOrderQuantityRules(menu, ceiling, chosenVariantId),
                variantName ? `${menu.name} (${variantName})` : menu.name,
            );

            const { addons, addonsTotal } = resolveLineAddons(menu, requestedAddonsByLine[index], addonsById, chosenVariantId);

            // Bulk slab price, only while bulk orders are switched on for this order. The slab and the normal price both come from
            // the stored size, never the request; a request cannot name its own price or slab. `normalPrice` is kept so the cart can
            // show what was saved, and so a later change to the slabs does not rewrite what this quote charged.
            let normalPrice = price;
            let bulkSlab = null;
            const slabs = chosenVariant ? chosenVariant.bulkSlabs : menu.bulkSlabs; // a sized product has them per size, an unsized one on the product
            if (applySlabs && Array.isArray(slabs) && slabs.length) {
                const line = priceLine(slabs, price, quantity);
                price = line.unitPrice;
                bulkSlab = line.slab;
            }

            return {
                ...it,
                itemId: menu._id,
                name: menu.name,
                image: menu.image || '', // the item photo, from the menu, so the customer's order screens can show it
                price,
                normalPrice,
                bulkSlab,
                quantity,
                variantName: variantName || it?.variantName || '',
                foodPackagingCharge: resolveItemPackagingAmount(menu), // per unit, from the DB item, never client input
                foodPackagingUnits: resolveItemPackagingUnits(menu),
                // Read from the menu, never the request: a client that could send this would waive its own delivery fee.
                freeDelivery: menu.freeDelivery === true,
                priceIncludesGst: typeof menu.priceIncludesGst === 'boolean' ? menu.priceIncludesGst : undefined,
                addons,
                addonsTotal,
                // The product's return rule as it stands now; from the menu, never the request.
                isReturnable: menu.isReturnable === true,
                returnDays: menu.isReturnable === true ? Number(menu.returnDays) || 0 : 0,
                // A combo carries its parts so the kitchen knows what to make; from the menu, never the request.
                isCombo: menu.isCombo === true,
                comboComponents: menu.isCombo === true
                    ? (menu.comboComponents || []).map((c) => ({
                        itemId: String(c.itemId || ''),
                        variantId: c.variantId ? String(c.variantId) : '',
                        quantity: Number(c.quantity) || 1,
                        name: c.nameSnapshot || '',
                        variantName: c.variantNameSnapshot || '',
                        listUnitPrice: Number(c.listUnitPrice) || 0,
                        allocatedLineTotal: Number(c.allocatedLineTotal) || 0,
                    }))
                    : [],
            };
        });
    };

    /**
     * The address an order is going to, in whatever shape the caller sent it. The web sends the whole object;
     * the app sends `deliveryAddressId` (one of the customer's saved addresses). Only the first used to be
     * read, so every cart priced from the app arrived with no coordinates, silently charging the base distance
     * slab and making free-delivery-by-radius impossible. The id is looked up in THIS customer's addresses, so
     * it cannot price against someone else's location. With none given, the default address is used: quoting a
     * flat base fee that placement then contradicts is worse than quoting the address the customer almost
     * certainly means.
     */
    const resolveDeliveryAddress = async (userId, dto = {}) => {
        const inline = dto?.address || dto?.deliveryAddress || null;
        if (extractCoords(inline)) return inline;
        const wantedId = String(dto?.deliveryAddressId || inline?._id || inline?.id || '').trim();
        const saved = await resolveSavedAddress(userId, wantedId);
        if (!saved) return inline;
        // Merge rather than replace: a caller that sent a partial address plus an id keeps what it sent.
        return { ...(inline || {}), ...saved };
    };

    const resolveOrderZoneId = (zones, dto, restaurant) => {
        const detected = detectZoneId(zones, extractCoords(dto?.address || dto?.deliveryAddress));
        if (detected) return detected;
        if (isId(dto?.zoneId)) return String(dto.zoneId);
        if (isId(restaurant?.zoneId)) return String(restaurant.zoneId);
        return null;
    };

    const loadServiceRadiusSettings = async () => {
        try {
            return normalizeServiceRadiusSettings(await QCServiceRadiusSettings.findOne({ key: 'default' }).lean());
        } catch (err) {
            logger.warn(`quote: service radius settings unreadable, using the default ceiling: ${err.message}`);
            return normalizeServiceRadiusSettings(null);
        }
    };

    /** Evaluate the coupon with real usage counts (only orders that actually happened count). */
    const evaluateCouponFor = async ({ code, userId, restaurantId, subtotal }) => {
        const offer = await QCOffer.findOne({ couponCode: code }).lean();
        if (!offer) return evaluateCoupon({ offer: null });

        // The same ceiling the claim applies, so a quote never shows a discount that placing the order would refuse.
        const ceiling = await resolvePromoCeiling({ vertical: 'quickCommerce', settings });
        const usageLimit = tighten(offer.usageLimit, ceiling.total);
        const perUserLimit = tighten(offer.perUserLimit, ceiling.perUser);

        // Per-user and first-order limits count only orders that HAPPENED: paid or cash, and not cancelled. An
        // online checkout abandoned at the payment sheet leaves an order behind in pending_payment for good, and
        // counting it let one failed payment spend a first-order coupon.
        let perUserUsed = 0;
        let previousOrders = 0;
        if (userId && isId(userId)) {
            const counted = { userId: new mongoose.Types.ObjectId(String(userId)), orderStatus: { $nin: ORDER_STATUSES_NOT_COUNTED_FOR_COUPONS } };
            if (perUserLimit !== null) {
                perUserUsed = await Order.countDocuments({
                    ...counted,
                    // The second branch covers orders saved before appliedCoupon was stored.
                    $or: [{ 'pricing.appliedCoupon.code': code }, { 'pricing.couponCode': code, 'pricing.discount': { $gt: 0 } }],
                });
            }
            if (offer.customerScope === 'first-time' || offer.isFirstOrderOnly === true) previousOrders = await Order.countDocuments(counted);
        }
        return evaluateCoupon({ offer, restaurantId, subtotal, now: now(), usageLimit, perUserLimit, perUserUsed, previousOrders });
    };

    /**
     * Price an order. Returns { items, pricing }; `items` are the lines the price was computed from (with any
     * BOGO split and freebie), because the caller must save THOSE, not the lines it sent.
     */
    const calculateOrderPricing = async (userId, rawDto) => {
        if (!rawDto || typeof rawDto !== 'object') throw ApiError.badRequest('Order details are required');
        let dto = { ...rawDto };

        if (!isId(dto.restaurantId)) throw ApiError.badRequest('Restaurant not found');
        const restaurant = await QCSeller.findById(dto.restaurantId)
            .select('status zoneId location freeDeliveryRule priceIncludesGst serviceRadiusKm').lean();
        if (!restaurant) throw ApiError.badRequest('Restaurant not found');
        if (restaurant.status !== 'approved') throw ApiError.badRequest('Restaurant not available');

        // Resolve the address BEFORE anything measures a distance, and write it back so the zone lookup, the
        // distance slab and the free-delivery radius all judge the same address.
        const resolvedAddress = await resolveDeliveryAddress(userId, dto);
        if (resolvedAddress) dto = { ...dto, address: resolvedAddress, deliveryAddress: resolvedAddress };

        // One read of the active fee settings: it supplies the packaging rules, the quantity ceiling, the
        // delivery rules and (unless Master overrides them) the platform fee.
        const feeDoc = await QCFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();

        // Zones, loaded once for detection and for the serviceability check below. Resolved BEFORE the items now: the bulk setting
        // can be switched per zone, and whether slab prices apply depends on it.
        const zones = await QCZone.find({ isActive: true }).select('_id coordinates boundary_mode circle_center circle_radius_meters isActive').lean();
        // Resolved once, before pricing: the platform fee, the delivery formula, the incentive and the surge are
        // all scoped by zone and must agree on which zone this order is in.
        const orderZoneId = resolveOrderZoneId(zones, dto, restaurant);

        // Bulk orders: off unless an admin turned them on for this store / zone / service. Slab prices apply only while it is on.
        const bulkSetting = await resolveBulkSetting({ settings, vertical: 'quickCommerce', zoneId: orderZoneId, restaurantId: dto.restaurantId });

        // Prices from the live menu, never from the client.
        const resolvedItems = await resolveAuthoritativeItems(dto.restaurantId, dto.items, { ceiling: resolveCeiling(feeDoc?.maxOrderQuantityCeiling), applySlabs: bulkSetting.enabled });

        // Buy-one-get-one is applied BEFORE the subtotal, as a split into a paid and a zero-priced half, so the
        // free units are simply absent from the sum: commission (taken on the subtotal) stays off food the
        // restaurant gave away, and the POS payload (price x quantity per line) agrees with what we charged.
        // Server-side because free units are EARNED by quantity, not chosen: a client asking for a free dish
        // gets only what its own order qualifies for.
        const { items, bogo } = await applyBogoToItems(dto.restaurantId, resolvedItems, now());

        // Add-ons are priced per unit, so they scale with quantity exactly as the item price does. Add-ons and
        // packaging ride along on a free BOGO unit at their real values: only the item price was given away.
        const lineValue = (it) => ((Number(it.price) || 0) + (Number(it.addonsTotal) || 0)) * (Number(it.quantity) || 1);
        const subtotal = items.reduce((sum, it) => sum + lineValue(it), 0);

        // Is this a bulk order, and what did the slabs save? Judged on the lines the customer asked for (before BOGO split them) and
        // on the subtotal after slab prices. Display and handling only: the slab saving is already out of `subtotal`.
        const bulkClass = classifyOrder(bulkSetting, { subtotal, lines: resolvedItems });
        const bulkSavings = round2(resolvedItems.reduce((sum, it) => sum + Math.max(0, (Number(it.normalPrice) || 0) - (Number(it.price) || 0)) * (Number(it.quantity) || 0), 0));

        // How much of the subtotal is priced inclusive of GST: per dish (a restaurant may price some items one
        // way and some the other). A dish that never answered inherits the restaurant's setting, and a
        // restaurant that never answered is exclusive, which is what every menu did before.
        const restaurantDefaultIncludesGst = restaurant.priceIncludesGst === true;
        const lineIncludesGst = (it) => (typeof it?.priceIncludesGst === 'boolean' ? it.priceIncludesGst : restaurantDefaultIncludesGst);
        const gstInclusiveItemAmount = items.reduce((sum, it) => (lineIncludesGst(it) ? sum + lineValue(it) : sum), 0);

        // Spend-threshold reward, resolved AFTER the subtotal and appended WITHOUT changing it: counting the
        // reward toward the amount that earned it would let a zero-priced line push an order over a threshold it
        // never reached. Reaching a tier only UNLOCKS it; `claimFreebie` is the customer's own choice to take it.
        const { line: freebieLine, tier: freebieTier, nextTier: freebieNextTier } = await resolveFreebieForOrder(dto.restaurantId, subtotal, Boolean(dto.claimFreebie));
        if (freebieLine) items.push(freebieLine);

        // Master's platform fee and GST rate when set, this zone's own when one is set there.
        const feeSettings = await withMasterFees('quickCommerce', feeDoc || {
            platformFee: 0,
            deliveryFeeComputationMode: 'distance_order_value',
            gstRate: 0,
            deliveryPartnerIncentiveRule: { isEnabled: false, minOrderAmount: 0, incentivePercent: 0 },
        }, { zoneId: orderZoneId, settings });

        // The mode decides who keeps the packaging money, which decides whether an inclusive restaurant's GST
        // setting reaches that line and whether the payout ledger credits it to the restaurant.
        const { packagingFee, packagingMode } = computeQCPackagingFee({ items, config: normalizePackagingConfig(feeDoc) });
        const packagingBelongsToRestaurant = packagingMode === PACKAGING_MODES.RESTAURANT;
        const configuredPlatformFee = Number(feeSettings.platformFee);
        const platformFee = !Number.isFinite(configuredPlatformFee) || configuredPlatformFee < 0 ? 0 : round2(configuredPlatformFee);

        const incentiveRule = await resolveIncentive({ vertical: 'quickCommerce', zoneId: orderZoneId, legacy: feeSettings.deliveryPartnerIncentiveRule || null, settings });

        // ---- delivery fee and the rider's pay --------------------------------------------------------------
        const mode = String(feeSettings.deliveryFeeComputationMode || '');
        let deliveryFee = 0;
        let deliveryFeeBreakdown = null;
        let adminDeliveryCommissionEnabled = false;
        let adminDeliveryCommissionPercent = 0;
        let adminDeliveryCommissionAmount = 0;
        let riderDeliveryEarningAfterAdminCommission = 0;
        // The free-delivery radius rule is judged on the SAME road distance the slab was priced from. Re-measuring,
        // or falling back to a straight line here, would charge a hill-road fee and then assess a crow-flies
        // radius. Null means never measured.
        let measuredDistanceKm = null;

        const deliveryFormula = await resolveDeliveryFormula({ vertical: 'quickCommerce', zoneId: orderZoneId, settings });
        const restCoords = extractCoords(restaurant);
        const customerCoords = extractCoords(dto.address || dto.deliveryAddress);

        // NOTE: the stored `deliveryFeeRanges` ("order value range" mode) are edited in the admin panel but were
        // never read by the old pricing, and still are not: in that mode the delivery fee is 0 unless a Master
        // formula is set. Kept as it was so no live price changes; flagged in the migration notes.
        if (mode === 'distance_order_value' || deliveryFormula) {
            let distanceKm = 0;
            let distanceSource = 'unknown';
            let slab = null;

            const loadLegacySlabs = () => QCDeliveryCommissionRule.find({ status: { $ne: false } }).lean();
            const slabsFor = async () => (await resolveEarningSlabs({ vertical: 'quickCommerce', zoneId: orderZoneId, loadLegacy: loadLegacySlabs, settings })).slabs;
            // `_id` is preserved on the chosen band so the per-band admin delivery commission (keyed by it) still matches.
            const pick = async (km) => { const band = pickSlab(await slabsFor(), km); return band ? { ...band, _id: band.distanceRuleId || band._id || null } : null; };

            if (restCoords && customerCoords) {
                // Road distance, not straight line: the rider follows the road, and on hills the two differ by 2x.
                const measured = await distance.resolveDeliveryDistanceKm({ lat: restCoords[1], lng: restCoords[0] }, { lat: customerCoords[1], lng: customerCoords[0] });
                distanceKm = measured.km;
                distanceSource = measured.source;
                measuredDistanceKm = measured.km;
                if (!deliveryFormula) slab = await pick(distanceKm);
            } else {
                // No coordinates: price the base slab. Worth shouting about: every order from this restaurant
                // prices at the nearest slab whatever the real trip, and free delivery can never apply.
                if (!deliveryFormula) slab = await pick(0);
                if (!restCoords) logger.warn(`[pricing] Restaurant ${dto.restaurantId} has no coordinates: charging the base distance slab, and free delivery cannot apply.`);
            }

            if (deliveryFormula) {
                const priced = priceDelivery(deliveryFormula.formula, distanceKm);
                deliveryFee = priced.customerFee;
                // The rider's pay is set directly: no share of the fee, no commission.
                riderDeliveryEarningAfterAdminCommission = priced.riderPay;
                deliveryFeeBreakdown = {
                    source: 'delivery_formula', formulaLevel: deliveryFormula.level, formulaSource: deliveryFormula.source,
                    distanceKm: priced.distanceKm, distanceSource, appliedDeliveryFee: priced.customerFee, riderPay: priced.riderPay,
                    platformKeeps: priced.platformKeeps, band: priced.band, orderValue: subtotal,
                    basePayout: 0, // the rider's base pay is already inside riderPay
                    adminDeliveryCommissionPercent: 0, adminDeliveryCommissionAmount: 0,
                    riderDeliveryEarningAfterAdminCommission: priced.riderPay,
                };
            } else if (slab) {
                const commissionRow = (Array.isArray(feeSettings.distanceSlabAdminDeliveryCommission) ? feeSettings.distanceSlabAdminDeliveryCommission : [])
                    .find((r) => String(r.distanceRuleId) === String(slab._id));
                const minDistance = Number(slab.minDistance || 0);
                const isBaseSlab = minDistance <= 0;
                const charged = bandFee(slab, distanceKm);
                deliveryFee = charged.fee;

                adminDeliveryCommissionEnabled = commissionRow?.isEnabled === true;
                const earning = slabRiderEarning(deliveryFee, adminDeliveryCommissionEnabled ? commissionRow?.adminDeliveryCommissionPercent : 0);
                adminDeliveryCommissionPercent = earning.adminDeliveryCommissionPercent;
                adminDeliveryCommissionAmount = earning.adminDeliveryCommissionAmount;
                riderDeliveryEarningAfterAdminCommission = earning.riderEarning;
                deliveryFeeBreakdown = {
                    source: 'distance_slab',
                    distanceKm: round2(distanceKm),
                    distanceSource, // recorded so a disputed fee can be traced to how it was measured
                    distanceRuleId: String(slab._id),
                    distanceRange: { minDistance, maxDistance: slab.maxDistance == null ? null : Number(slab.maxDistance) },
                    orderValue: subtotal,
                    appliedDeliveryFee: Number(deliveryFee || 0),
                    feeComputation: isBaseSlab ? 'base_slab_commission_per_km_source' : 'commission_per_km_x_total_distance',
                    userDeliveryFee: round2(slab.userDeliveryFee || 0),
                    basePayout: round2(slab.basePayout || 0),
                    commissionPerKm: Number(slab.commissionPerKm || 0),
                    // What the band charges, and what the distance past it added.
                    extraPerKm: Number(slab.extraPerKm || 0),
                    extraDistanceKm: charged.extraKm,
                    extraDistanceAmount: charged.extra,
                    adminDeliveryCommissionPercent, adminDeliveryCommissionAmount, riderDeliveryEarningAfterAdminCommission,
                    feeSource: isBaseSlab ? 'distance_base_slab' : 'distance_non_base_slab',
                };
            }
        }

        // ---- is this address deliverable? --------------------------------------------------------------------
        // Not thrown from here: the cart quote has to come back so the app can show WHY, and order placement
        // refuses on `serviceability.deliverable === false`.
        let serviceability = { applies: false, deliverable: true, radiusKm: null, distanceKm: measuredDistanceKm, reason: '' };

        // The restaurant's own delivery radius, or the platform default, for every restaurant with a map pin. One
        // without a pin cannot be measured, and refusing it for that would stop it trading; the zone check still holds.
        if (restCoords) {
            const effective = resolveEffectiveServiceRadius({ restaurantRadiusKm: restaurant.serviceRadiusKm, settings: await loadServiceRadiusSettings() });
            if (measuredDistanceKm === null && customerCoords) {
                const measured = await distance.resolveDeliveryDistanceKm({ lat: restCoords[1], lng: restCoords[0] }, { lat: customerCoords[1], lng: customerCoords[0] });
                if (measured.source !== 'unknown') measuredDistanceKm = measured.km;
            }
            serviceability = judgeServiceRadius({ radiusKm: effective.radiusKm, distanceKm: measuredDistanceKm, measured: measuredDistanceKm !== null });
        }

        // The restaurant's zone: the radius is optional and most restaurants never set one, so without this nothing
        // stopped an Indore restaurant taking an order to Palampur (six such orders reached production in a week).
        // An address with no saved location is let through (refusing it would block customers over data they never
        // entered), and so is every address on a platform that has drawn no food zones yet (otherwise a new site
        // could take no orders until someone found the zone screen).
        if (serviceability.deliverable !== false && customerCoords && zones.length) {
            const addressZoneId = detectZoneId(zones, customerCoords);
            const restaurantZoneId = restaurant.zoneId ? String(restaurant.zoneId) : '';
            if (!addressZoneId) {
                serviceability = { ...serviceability, deliverable: false, code: 'OUTSIDE_ALL_ZONES', reason: "We don't deliver to this address yet." };
            } else if (restaurantZoneId && restaurantZoneId !== addressZoneId) {
                serviceability = { ...serviceability, deliverable: false, code: 'OUTSIDE_RESTAURANT_ZONE', reason: "This restaurant doesn't deliver to your selected address. Please choose a restaurant near you." };
            }
        }

        // ---- free delivery -------------------------------------------------------------------------------
        // A dish flagged free-delivery waives the fee only when the WHOLE order is made of them: waiving at any one
        // would make the flag a loophole (add the cheapest such dish to any basket). The rider is still paid; only
        // what the customer is charged is waived. The spend-threshold reward is left out of the check: it was not
        // ordered, so it has no say in how the order ships.
        const orderedMenuItems = items.filter((line) => !line?.isFreebie);
        const allItemsShipFree = orderedMenuItems.length > 0 && orderedMenuItems.every((line) => line?.freeDelivery === true);

        // Platform-funded free delivery (close enough AND spending enough), evaluated before the all-items waiver so
        // that whichever applies, the fee is waived once and the breakdown records which rule did it.
        if (deliveryFee > 0 && !allItemsShipFree) {
            try {
                const { rule, source } = resolveEffectiveFreeDeliveryRule({ restaurant: restaurant.freeDeliveryRule, platform: feeSettings.freeDeliveryRule });
                if (qualifiesForFreeDelivery({ rule, distanceKm: measuredDistanceKm, subtotal })) {
                    const waived = deliveryFee;
                    deliveryFee = 0;
                    deliveryFeeBreakdown = {
                        ...(deliveryFeeBreakdown || {}),
                        freeDeliveryApplied: true, freeDeliveryReason: 'distance_and_order_value', freeDeliverySource: source,
                        freeDeliveryRule: { maxDistanceKm: rule.maxDistanceKm, minOrderAmount: rule.minOrderAmount, distanceKm: measuredDistanceKm },
                        waivedDeliveryFee: waived, appliedDeliveryFee: 0,
                    };
                }
            } catch (err) {
                // A broken rule must never block an order; the fee simply stands.
                logger.error(`Free delivery rule evaluation failed: ${err?.message || err}`);
            }
        }
        if (allItemsShipFree && deliveryFee > 0) {
            const waived = deliveryFee;
            deliveryFee = 0;
            deliveryFeeBreakdown = { ...(deliveryFeeBreakdown || {}), freeDeliveryApplied: true, waivedDeliveryFee: waived, appliedDeliveryFee: 0 };
        }

        const incentive = riderIncentive(incentiveRule, subtotal);

        const gstRate = Number(feeSettings.gstRate);
        const validGstRate = !Number.isFinite(gstRate) || gstRate < 0 ? 0 : gstRate;

        // ---- coupon ----------------------------------------------------------------------------------------
        const codeRaw = normalizeCouponCode(dto.couponCode);
        let discount = 0;
        let appliedCoupon = null;
        let discountFundedByPlatform = false;
        let couponRejectedReason = null;
        if (codeRaw && bulkClass.bulk) {
            // A bulk order already carries the seller's own bulk discount; a coupon on top would be a second discount on the same goods.
            // Refused here at quote time, and order placement prices through this same function, so it cannot be slipped in later.
            couponRejectedReason = 'Coupons cannot be used on bulk orders';
        } else if (codeRaw) {
            const verdict = await evaluateCouponFor({ code: codeRaw, userId, restaurantId: dto.restaurantId, subtotal });
            if (verdict.allowed) {
                discount = verdict.discount;
                appliedCoupon = { code: codeRaw, discount };
                discountFundedByPlatform = verdict.fundedByPlatform;
            } else {
                couponRejectedReason = verdict.reason;
            }
        }

        // ---- surge -----------------------------------------------------------------------------------------
        let surgeAmount = 0;
        if (orderZoneId) {
            const surge = await QCDeliverySurgeZone.findOne({ zoneId: orderZoneId }).lean();
            if (surge?.isEnabled) surgeAmount = round2(Number(surge.surgeAmount || 0));
        }

        // ---- the bill, built in one place so the printed lines reconcile with the printed total ---------------
        const platformFeeGstRaw = feeSettings.platformFeeGstRate;
        const bill = computeBill({
            itemAmount: subtotal,
            discountFundedByPlatform,
            packagingFee,
            deliveryFee,
            platformFee,
            surgeAmount,
            discount,
            tip: normalizeTip(dto.tip ?? dto.tipAmount),
            gstRate: validGstRate,
            // `Number(null)` and `Number('')` are both 0, and 0 is finite: an admin who cleared this field would
            // silently stop the platform fee being taxed at all. Absence is tested before the number.
            platformFeeGstRate: platformFeeGstRaw !== null && platformFeeGstRaw !== undefined && platformFeeGstRaw !== '' && Number.isFinite(Number(platformFeeGstRaw))
                ? Number(platformFeeGstRaw)
                : DEFAULT_PLATFORM_FEE_GST_RATE,
            pricesIncludeGst: restaurantDefaultIncludesGst,
            gstInclusiveItemAmount,
            packagingBelongsToRestaurant,
        });

        return {
            // The lines this pricing was computed from, including any freebie. Returned rather than mutated onto the
            // caller's dto: createOrder passes a copy, so a mutation would be invisible to it and the reward would be
            // priced but never saved on the order.
            items,
            pricing: {
                subtotal,
                // Kept under their old names so every reader that predates the bill (the app's summary, the order
                // record, the POS payload) keeps working.
                tax: bill.gstOnItems,
                packagingFee,
                deliveryFee,
                deliveryFeeBreakdown,
                // How far the rider goes, road distance, restaurant to door. Its own field (not dug out of the
                // breakdown, which only carries a distance for slab pricing). Null, never 0, when unmeasured: zero is
                // a real answer (the customer is at the restaurant).
                distanceKm: measuredDistanceKm == null ? null : round2(measuredDistanceKm),
                // Whether this restaurant delivers here at all. Order placement refuses on `deliverable: false`.
                serviceability,
                adminDeliveryCommissionEnabled,
                adminDeliveryCommissionPercent,
                adminDeliveryCommissionAmount,
                riderDeliveryEarningAfterAdminCommission,
                deliveryPartnerIncentiveEnabled: incentive.enabled,
                deliveryPartnerIncentivePercent: incentive.percent,
                deliveryPartnerIncentiveAmount: incentive.amount,
                deliveryPartnerIncentiveEligible: incentive.eligible,
                platformFee,
                surgeAmount,
                discount,
                // Carried so the settled bill at order creation taxes the same value the quote did.
                discountFundedByPlatform,
                total: bill.grandTotal,
                bill,
                // What restaurant commission is charged on: the food net of GST (the tax inside an inclusive price is
                // collected for the government, so a commission on it would be a cut of tax). `subtotal` keeps its old
                // meaning, the listed food total, because minimums and thresholds are measured on what the customer
                // thinks they spend.
                commissionableAmount: bill.commissionBase,
                pricesIncludeGst: bill.pricesIncludeGst,
                gstInclusiveItemAmount: bill.gstInclusiveItemAmount,
                packagingMode: packagingMode || '',
                netItemAmount: bill.netItemAmount,
                netPackagingFee: bill.netPackagingFee,
                gstRate: bill.gstRate,
                platformFeeGst: bill.platformFeeGst,
                platformFeeGstRate: bill.platformFeeGstRate,
                tip: bill.tip,
                roundOff: bill.roundOff,
                totalBeforeTip: bill.totalBeforeTip,
                currency: 'INR',
                couponCode: appliedCoupon?.code || codeRaw || null,
                appliedCoupon,
                couponRejectedReason: appliedCoupon ? null : couponRejectedReason,
                // BOGO, for the cart banner and the summary. DISPLAY ONLY: the saving is already out of `subtotal`
                // (the free units were split onto zero-priced lines before it was summed), so subtracting it from the
                // total as well would take the discount twice.
                bogo: { totalFreeUnits: bogo.totalFreeUnits, savings: bogo.savings, lines: bogo.lines, next: bogo.next },
                // Bulk orders: `orderType` is what the order will be created as, `savings` what the slab prices took off (already out of
                // `subtotal`, display only). `enabled: false` means bulk is off here and nothing below applies.
                bulk: {
                    enabled: bulkSetting.enabled,
                    orderType: bulkClass.bulk ? 'bulk' : 'normal',
                    reason: bulkClass.reason,
                    savings: bulkSavings,
                    requiresApproval: bulkClass.bulk && bulkSetting.requiresApproval,
                    approvalTimeoutMin: bulkSetting.approvalTimeoutMin,
                    allowedVehicleTypes: bulkSetting.allowedVehicleTypes,
                    minAmount: bulkSetting.minAmount,
                    minQuantity: bulkSetting.minQuantity,
                },
                // The spend-threshold reward: `earned` is what this order qualified for, `next` the nearest tier not yet
                // reached ("add Rs.40 more for a free Gulab Jamun"). Both come from the same resolution the order uses,
                // so the cart cannot promise something the order would not give.
                freebie: {
                    earned: freebieTier
                        ? { minOrderValue: freebieTier.minOrderValue, rewardType: freebieTier.rewardType, name: freebieTier.rewardName || '', claimed: Boolean(freebieLine) }
                        : null,
                    next: freebieNextTier
                        ? { minOrderValue: freebieNextTier.minOrderValue, amountAway: freebieNextTier.amountAway, rewardType: freebieNextTier.rewardType, name: freebieNextTier.rewardName || '' }
                        : null,
                },
            },
        };
    };

    return { resolveAuthoritativeItems, resolveDeliveryAddress, resolveOrderZoneId, calculateOrderPricing };
};

export const quoteService = createQuoteService();
