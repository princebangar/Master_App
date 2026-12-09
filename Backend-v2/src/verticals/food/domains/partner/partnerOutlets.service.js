import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { detectZoneId } from '../../../../core/zones/geo.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodOutlet } from '../restaurants/outlet.model.js';
import { FoodBrand } from '../restaurants/brand.model.js';
import { FoodZone } from '../admin/pricingConfig.models.js';
import { toOwnerRestaurant } from './partner.serializers.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';
import { parseWith } from './partner.validators.js';
import { outletFields, buildOutletDocument, nextOutletCode } from '../restaurants/outletForm.js';

/**
 * One owner, several outlets. An owner signs in once (the phone code or the web login) and lands on one outlet; from there they list their
 * outlets and SWITCH to another, getting a normal restaurant session for it. Everything after that is exactly the single-outlet portal: the
 * orders, menu, wallet and settings are the switched-to outlet's own.
 *
 * Who counts as the same owner: the same owner phone (the login identity of a restaurant). A brand groups outlets for the admin, but it never
 * lets one phone act for another's outlet: a restaurant the signed-in phone does not own cannot be switched to, whatever its brand.
 * Only an APPROVED, not-closed outlet can be switched to (a pending or rejected one has no portal to work in yet).
 *
 * The owner can also ADD an outlet, take one OFF, and set any approved outlet online / offline:
 *   add      a new outlet starts as `pending` and shows up in the admin's joining requests; it has no portal until an admin approves it.
 *            It carries the business (owner, tax papers, bank, brand) of the outlet the owner is on; only where it cooks is new.
 *   edit     an approved outlet is edited from its own portal (switch to it), with no approval: only a NEW outlet needs the admin.
 *   remove   closes the outlet (kept for orders and accounting). Not the one the owner is signed in to, not with open orders or money in the wallet.
 *   online   `isAcceptingOrders` stays in the owner's hands for every approved outlet, from the list, without switching.
 */
const oid = (v) => String(v);
const MAX_OUTLETS = 25;
const MAX_PENDING = 5;
const TERMINAL = [ORDER_STATUS.DELIVERED, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_ADMIN];
const text = (max, min = 0) => z.string().trim().min(min).max(max);
const num = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm').transform((v) => v.padStart(5, '0'));
const DAY = z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);

/**
 * What a new outlet needs from the owner: the shared outlet form (restaurants/outletForm.js), with the owner details, hours, radius and delivery
 * time optional here (they default to the outlet the owner is on) so an older app keeps working. The new app asks for all of them.
 */
const optional = (v) => v.optional();
const newOutletSchema = z.object({
    ...outletFields,
    ownerName: optional(outletFields.ownerName), ownerPhone: optional(outletFields.ownerPhone),
    openingTime: optional(outletFields.openingTime), closingTime: optional(outletFields.closingTime), openDays: z.array(DAY).max(7).optional(),
    deliveryRadiusKm: optional(outletFields.deliveryRadiusKm), estimatedDeliveryTimeMinutes: optional(outletFields.estimatedDeliveryTimeMinutes),
}).strip();

export const createPartnerOutlets = ({ sessions = defaultSessions, Restaurant = FoodRestaurant, Brand = FoodBrand, Order = FoodOrder, Outlet = FoodOutlet, Zone = FoodZone, now = () => new Date() } = {}) => {
    const mine = async (restaurantId) => {
        const me = await Restaurant.findOne({ _id: restaurantId, deletedAt: null }).lean();
        if (!me) throw ApiError.unauthorized('Restaurant not found');
        const peers = me.ownerPhoneLast10 ? await Restaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null }).sort({ outletName: 1, restaurantName: 1 }).lean() : [me];
        return { me, peers };
    };

    /** The card picture of each outlet: its first outlet photo, else its logo, else the restaurant's own picture. */
    const pictures = async (rows) => {
        const saved = rows.length ? await Outlet.find({ restaurantId: { $in: rows.map((o) => o._id) }, isPrimary: true }).select('restaurantId images logo').lean() : [];
        const by = new Map(saved.map((x) => [oid(x.restaurantId), x]));
        return new Map(rows.map((o) => { const x = by.get(oid(o._id)); return [oid(o._id), x?.images?.[0] || o.galleryImages?.[0] || o.coverImage || x?.logo || o.profileImage || '']; })); // real photos first, the round logo only when there is no photo
    };

    const view = (o, current, brands, pics = new Map()) => ({
        image: pics.get(oid(o._id)) || '', reviewStatus: o.outletReview?.status === 'pending' || o.outletReview?.status === 'rejected' ? o.outletReview.status : null,
        reviewRejectionReason: o.outletReview?.status === 'rejected' ? o.outletReview.rejectionReason || '' : '', rejectionReason: o.status === 'rejected' ? o.rejectionReason || '' : '',
        id: oid(o._id), name: o.restaurantName, outletName: o.outletName || '', outletCode: o.outletCode || '', isActive: o.isActive !== false, brandId: o.brandId ? oid(o.brandId) : null, brandName: o.brandId ? (brands.get(oid(o.brandId)) || '') : '',
        status: o.status, isAcceptingOrders: o.isAcceptingOrders !== false, city: o.city || o.location?.city || '', area: o.area || o.location?.area || '',
        profileImage: o.profileImage || '', current: oid(o._id) === oid(current), canSwitch: o.status === 'approved',
    });
    const brandNames = async (rows) => {
        const ids = [...new Set(rows.map((o) => (o.brandId ? oid(o.brandId) : '')).filter(Boolean))];
        return new Map((ids.length ? await Brand.find({ _id: { $in: ids } }).select('name').lean() : []).map((b) => [oid(b._id), b.name]));
    };

    /** The signed-in owner's outlets (every restaurant on their phone), with the current one marked. */
    const list = async (restaurantId) => {
        const { me, peers } = await mine(restaurantId);
        const [brands, pics] = await Promise.all([brandNames(peers), pictures(peers)]);
        return { current: oid(me._id), outlets: peers.map((o) => view(o, me._id, brands, pics)) };
    };

    /** Sign in to another outlet of the same owner. Returns what a login returns: tokens and the outlet. */
    const switchTo = async (restaurantId, targetId) => {
        const { me, peers } = await mine(restaurantId);
        const target = peers.find((o) => oid(o._id) === oid(targetId));
        if (!target) throw ApiError.forbidden('That outlet is not on your account');
        if (target.status !== 'approved') throw ApiError.conflict('That outlet is not approved yet, so it has no portal to open.', { code: 'OUTLET_NOT_APPROVED' });
        if (oid(target._id) === oid(me._id)) return { switched: false, ...(await list(restaurantId)) };
        const tokens = await sessions.issue({ userId: target._id, role: 'RESTAURANT' });
        const user = toOwnerRestaurant(target);
        return { switched: true, ...tokens, user, restaurant: user };
    };

    /** A glance across all of the owner's outlets: orders today / in the last 30 days, revenue, and what is waiting right now. */
    const summary = async (restaurantId) => {
        const { me, peers } = await mine(restaurantId);
        const ids = peers.map((o) => o._id);
        const [brands, pics] = await Promise.all([brandNames(peers), pictures(peers)]);
        const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
        const since = new Date(Date.now() - 30 * 86_400_000);
        const rows = await Order.aggregate([
            { $match: { restaurantId: { $in: ids }, orderStatus: { $ne: 'pending_payment' }, createdAt: { $gte: since } } },
            { $group: { _id: '$restaurantId', orders30: { $sum: 1 }, ordersToday: { $sum: { $cond: [{ $gte: ['$createdAt', startOfToday] }, 1, 0] } },
                revenue30: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } },
                revenueToday: { $sum: { $cond: [{ $and: [{ $eq: ['$orderStatus', 'delivered'] }, { $gte: ['$createdAt', startOfToday] }] }, '$pricing.total', 0] } },
                waiting: { $sum: { $cond: [{ $in: ['$orderStatus', ['created', 'confirmed', 'preparing']] }, 1, 0] } } } },
        ]);
        const by = new Map(rows.map((x) => [oid(x._id), x]));
        const r2 = (n) => Math.round((n || 0) * 100) / 100;
        const outlets = peers.map((o) => { const x = by.get(oid(o._id)) || {}; return { ...view(o, me._id, brands, pics), ordersToday: x.ordersToday || 0, revenueToday: r2(x.revenueToday), orders30: x.orders30 || 0, revenue30: r2(x.revenue30), waiting: x.waiting || 0 }; });
        const sum = (k) => outlets.reduce((a, x) => a + x[k], 0);
        return { current: oid(me._id), outlets, totals: { outlets: outlets.length, open: outlets.filter((o) => o.status === 'approved' && o.isAcceptingOrders).length, ordersToday: sum('ordersToday'), revenueToday: r2(sum('revenueToday')), orders30: sum('orders30'), revenue30: r2(sum('revenue30')), waiting: sum('waiting') } };
    };

    /** The owner's own outlet by id (any of the restaurants on their phone), or a 403. */
    const owned = async (restaurantId, targetId) => {
        const { me, peers } = await mine(restaurantId);
        const target = peers.find((o) => oid(o._id) === oid(targetId));
        if (!target) throw ApiError.forbidden('That outlet is not on your account');
        return { me, peers, target };
    };

    /** Add an outlet: a new restaurant record on the same owner, waiting (`pending`) for the admin. Returns the fresh list. */
    const create = async (restaurantId, body) => {
        const f = parseWith(newOutletSchema, body);
        const { me, peers } = await mine(restaurantId);
        // The owner's login number is what ties outlets to one owner, so a new outlet keeps it; the name and email may differ (a manager, say).
        if (f.ownerPhone && String(f.ownerPhone).replace(/\D/g, '').slice(-10) !== me.ownerPhoneLast10) {
            throw ApiError.badRequest('The owner phone must be the number you sign in with. Use "Outlet contact number" for a different number.', { code: 'OWNER_PHONE_LOCKED' });
        }
        if (peers.length >= MAX_OUTLETS) throw ApiError.conflict(`You can have at most ${MAX_OUTLETS} outlets.`, { code: 'TOO_MANY_OUTLETS' });
        if (peers.filter((o) => o.status === 'pending').length >= MAX_PENDING) throw ApiError.conflict('Wait for your pending outlets to be approved before adding more.', { code: 'TOO_MANY_PENDING' });

        const zones = await Zone.find({ isActive: true }).lean();
        const covering = detectZoneId(zones, [f.longitude, f.latitude]);
        if (!covering) throw ApiError.badRequest('No approved zone covers this location. Add your zone under Zones and wait for the admin to approve it.', { code: 'OUT_OF_SERVICE' });
        if (f.zoneId && String(f.zoneId) !== String(covering)) throw ApiError.badRequest('The map pin is outside the zone you chose.', { code: 'PIN_OUTSIDE_ZONE' });
        const zoneId = covering;

        let brand = me.brandId ? await Brand.findOne({ _id: me.brandId, deletedAt: null }).lean() : null;
        if (brand?.status === 'inactive') throw ApiError.conflict('Your restaurant is inactive. Contact support.', { code: 'BRAND_INACTIVE' });
        const base = brand?.name || (me.outletName && me.restaurantName.endsWith(` - ${me.outletName}`) ? me.restaurantName.slice(0, -(me.outletName.length + 3)) : me.restaurantName);
        try {
            // The first extra outlet turns a standalone restaurant into a brand (named after it), with today's outlet as its first outlet.
            if (!brand) {
                brand = (await Brand.create({ name: base, ownerName: me.ownerName, ownerPhone: me.ownerPhone, ownerEmail: me.ownerEmail || '' })).toObject();
                await Restaurant.updateOne({ _id: me._id }, { $set: { brandId: brand._id, outletName: me.outletName || 'Main outlet', outletCode: me.outletCode || await nextOutletCode() } });
            } else if (!me.outletCode) {
                await Restaurant.updateOne({ _id: me._id }, { $set: { outletCode: await nextOutletCode() } });
            }
            const form = {
                ...f, ownerName: f.ownerName || me.ownerName, ownerPhone: me.ownerPhone, ownerEmail: f.ownerEmail ?? me.ownerEmail,
                openingTime: f.openingTime || me.openingTime, closingTime: f.closingTime || me.closingTime, openDays: f.openDays || [],
                deliveryRadiusKm: f.deliveryRadiusKm ?? me.serviceRadiusKm ?? undefined,
                estimatedDeliveryTimeMinutes: f.estimatedDeliveryTimeMinutes ?? me.estimatedDeliveryTimeMinutes,
            };
            const doc = buildOutletDocument({ form, brand, sibling: me, zoneId, outletCode: await nextOutletCode() });
            if (form.deliveryRadiusKm === undefined) { delete doc.serviceRadiusKm; delete doc.serviceRadiusUpdatedBy; } else doc.serviceRadiusUpdatedBy = 'restaurant';
            if (form.estimatedDeliveryTimeMinutes === undefined) { delete doc.estimatedDeliveryTimeMinutes; delete doc.estimatedDeliveryTime; }
            const saved = await Restaurant.create({ ...doc, status: 'pending' });
            await tellAdmins('outlet', { name: saved.restaurantName, zoneId, entityId: saved._id });
            return { created: oid(saved._id), ...(await list(restaurantId)) };
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('You already have an outlet with this name.', { code: 'OUTLET_EXISTS' });
            throw err;
        }
    };

    /** Take an outlet off the account. Kept in the database for its orders and accounting; it can no longer sign in or be listed. */
    const remove = async (restaurantId, targetId) => {
        const { me, target } = await owned(restaurantId, targetId);
        if (oid(target._id) === oid(me._id)) throw ApiError.conflict('Open another outlet first, then remove this one.', { code: 'CURRENT_OUTLET' });
        if (await Order.exists({ restaurantId: target._id, orderStatus: { $nin: TERMINAL } })) throw ApiError.conflict('This outlet has open orders. Finish or reject them first.', { code: 'OPEN_ORDERS' });
        if (target.status === 'approved') {
            const waiting = await PayoutRequest.exists({ ownerType: 'RESTAURANT', ownerId: target._id, status: { $in: ['pending', 'approved'] } });
            if ((await getBalancePaise('RESTAURANT', target._id)) > 0 || waiting) throw ApiError.conflict("Withdraw this outlet's balance (and wait for pending withdrawals) before removing it.", { code: 'BALANCE_REMAINS' });
        }
        const done = await Restaurant.updateOne({ _id: target._id, deletedAt: null }, { $set: { deletedAt: now(), isAcceptingOrders: false } });
        if (!done.modifiedCount) throw ApiError.notFound('Outlet not found');
        await Outlet.updateMany({ restaurantId: target._id, deletedAt: null }, { $set: { deletedAt: now(), isPrimary: false } });
        await sessions.revokeAll(target._id, 'RESTAURANT');
        return { removed: oid(target._id), ...(await list(restaurantId)) };
    };

    /** Online / offline for any APPROVED outlet of the owner, without switching to it. Approval never decides this: the owner does. */
    const setAccepting = async (restaurantId, targetId, value) => {
        if (typeof value !== 'boolean') throw ApiError.badRequest('isAcceptingOrders must be true or false');
        const { target } = await owned(restaurantId, targetId);
        if (target.status !== 'approved') throw ApiError.conflict('This outlet is not approved yet.', { code: 'OUTLET_NOT_APPROVED' });
        if (value && target.isActive === false) throw ApiError.conflict('This outlet was made inactive by the admin, so it cannot go online.', { code: 'OUTLET_INACTIVE' });
        await Restaurant.updateOne({ _id: target._id, deletedAt: null }, { $set: { isAcceptingOrders: value } });
        return { id: oid(target._id), isAcceptingOrders: value };
    };

    /** Throws unless `targetId` is one of the signed-in owner's outlets. */
    const owns = async (restaurantId, targetId) => { await owned(restaurantId, targetId); return oid(targetId); };

    return { list, switchTo, summary, create, remove, setAccepting, owns };
};
