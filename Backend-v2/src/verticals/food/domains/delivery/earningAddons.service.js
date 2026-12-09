import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { creditWallet } from '../../../../core/wallet/wallet.js';
import { postEntries, toPaise } from '../../../../core/ledger/ledger.js';
import { getPushService } from '../../../../core/notifications/push.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodDeliveryPartner } from './deliveryPartner.model.js';

/**
 * Earning add-ons: "deliver N orders between these dates, earn Rs X". Collections `food_earning_addons` and
 * `food_earning_addon_history`, fields as the old backend.
 *
 *   offer      admin-made; `maxRedemptions` caps how many riders can earn it (null = no cap); `currentRedemptions` counts
 *              the slots taken (a cancelled completion gives its slot back).
 *   history    one row per (offer, rider) that met the target: pending -> credited (money paid) or cancelled (admin said no).
 *
 * Flow: after every delivery (and when the admin presses "check"), a rider who has delivered `requiredOrders` orders
 * inside the offer's dates gets a PENDING row, if a slot is free. The admin credits it (keyed wallet credit + balanced
 * ledger posting, paid once however often it is clicked) or cancels it.
 *
 * Changed from the old code on purpose:
 *   - one row per (offer, rider) ever (unique index): a cancelled completion is final; the old check created it again;
 *   - the slot is taken with one conditional update, so the cap holds when many riders finish at once;
 *   - orders count by delivery time (the old check used order creation time, the rider screen used delivery time);
 *   - a date-only end date includes that whole day (IST); the old code ended the offer at midnight UTC before it.
 */
const offerSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, index: true },
        description: { type: String, trim: true, default: '' },
        requiredOrders: { type: Number, required: true, min: 1 },
        earningAmount: { type: Number, required: true, min: 0 },
        startDate: { type: Date, required: true, index: true },
        endDate: { type: Date, required: true, index: true },
        maxRedemptions: { type: Number, min: 1, default: null },
        currentRedemptions: { type: Number, default: 0, min: 0 },
        status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
    },
    { collection: 'food_earning_addons', timestamps: true },
);
offerSchema.index({ status: 1, startDate: 1, endDate: 1 });

const historySchema = new mongoose.Schema(
    {
        offerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodEarningAddon', required: true, index: true },
        deliveryPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner', required: true, index: true },
        ordersCompleted: { type: Number, default: 0 },
        ordersRequired: { type: Number, default: 0 },
        earningAmount: { type: Number, default: 0 },
        totalEarning: { type: Number, default: 0 },
        status: { type: String, enum: ['pending', 'credited', 'failed', 'cancelled'], default: 'pending', index: true },
        completedAt: { type: Date, default: Date.now, index: true },
        creditedAt: { type: Date },
        creditedNotes: { type: String, trim: true, default: '' },
        cancelledAt: { type: Date },
        cancelReason: { type: String, trim: true, default: '' },
    },
    { collection: 'food_earning_addon_history', timestamps: true },
);
historySchema.index({ deliveryPartnerId: 1, completedAt: -1 });
historySchema.index({ offerId: 1, deliveryPartnerId: 1 }, { unique: true });

export const FoodEarningAddon = mongoose.models.FoodEarningAddon || mongoose.model('FoodEarningAddon', offerSchema);
export const FoodEarningAddonHistory = mongoose.models.FoodEarningAddonHistory || mongoose.model('FoodEarningAddonHistory', historySchema);

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const slotFree = { $or: [{ maxRedemptions: null }, { $expr: { $lt: ['$currentRedemptions', '$maxRedemptions'] } }] };

export const createEarningAddons = ({
    Offer = FoodEarningAddon, History = FoodEarningAddonHistory, Order = FoodOrder, Partner = FoodDeliveryPartner,
    now = () => new Date(), push = () => getPushService(), log = logger,
} = {}) => {
    const running = (at) => ({ status: 'active', startDate: { $lte: at }, endDate: { $gte: at } });
    const delivered = (partnerId, offer) => ({
        'dispatch.deliveryPartnerId': oid(partnerId), orderStatus: ORDER_STATUS.DELIVERED, 'deliveryState.deliveredAt': { $gte: offer.startDate, $lte: offer.endDate },
    });
    const notify = (partnerId, spec) => Promise.resolve().then(() => push().deliver({ type: 'DELIVERY_PARTNER', id: partnerId }, spec)).catch((e) => log.warn(`earning add-on push failed: ${e.message}`));

    // ------------------------------------------------------------------------------------------------- admin: offers
    const view = (a, at = now()) => {
        const expired = a.endDate && at > new Date(a.endDate);
        const live = a.status === 'active' && at >= new Date(a.startDate) && !expired;
        return { ...a, id: String(a._id), isValid: live, isFull: a.maxRedemptions != null && a.currentRedemptions >= a.maxRedemptions, status: expired ? 'expired' : a.status };
    };
    const list = async () => {
        const rows = await Offer.find({}).sort({ createdAt: -1 }).limit(500).lean();
        const at = now();
        return rows.map((a) => view(a, at));
    };
    const load = async (id) => {
        if (!isId(String(id))) throw ApiError.badRequest('Invalid offer id');
        const a = await Offer.findById(oid(id)).lean();
        if (!a) throw ApiError.notFound('Earning add-on not found');
        return a;
    };
    const create = async (b) => view((await Offer.create({ ...b, currentRedemptions: 0, status: 'active' })).toObject());
    /** Edits the terms. A cap below the slots already taken stops new completions; it never undoes earned ones. */
    const update = async (id, b) => {
        const before = await load(id);
        const a = await Offer.findOneAndUpdate({ _id: before._id }, { $set: b }, { new: true, runValidators: true }).lean();
        return { before, offer: view(a) };
    };
    const setStatus = async (id, status) => {
        const before = await load(id);
        const a = await Offer.findOneAndUpdate({ _id: before._id }, { $set: { status } }, { new: true }).lean();
        return { before, offer: view(a) };
    };
    /** Refused while a completion waits for a decision (it would lose its offer); credited history stays. */
    const remove = async (id) => {
        const before = await load(id);
        if (await History.exists({ offerId: before._id, status: 'pending' })) throw ApiError.conflict('Credit or cancel the pending completions of this offer first.', { code: 'PENDING_COMPLETIONS' });
        await Offer.deleteOne({ _id: before._id });
        return { before, id: String(before._id) };
    };

    // ------------------------------------------------------------------------------------------------- completions
    /** One rider, one running offer: record the completion if the target is met and a slot is free. Returns true when recorded. */
    const recordIfDone = async (partnerId, offer) => {
        if (await History.exists({ offerId: offer._id, deliveryPartnerId: oid(partnerId) })) return false;
        const count = await Order.countDocuments(delivered(partnerId, offer));
        if (count < offer.requiredOrders) return false;
        let row;
        try {
            row = await History.create({
                offerId: offer._id, deliveryPartnerId: oid(partnerId), ordersCompleted: count, ordersRequired: offer.requiredOrders,
                earningAmount: offer.earningAmount, totalEarning: offer.earningAmount, status: 'pending', completedAt: now(),
            });
        } catch (err) {
            if (err?.code === 11000) return false; // another check recorded it a moment ago
            throw err;
        }
        const slot = await Offer.updateOne({ _id: offer._id, ...slotFree }, { $inc: { currentRedemptions: 1 } });
        if (!slot.modifiedCount) { await History.deleteOne({ _id: row._id }); return false; } // the cap was reached meanwhile
        notify(partnerId, { title: 'Target reached!', message: `You completed "${offer.title}". Rs ${offer.earningAmount} will be credited after review.`, category: 'earnings', dedupeKey: `earning-addon-done:${row._id}` });
        return true;
    };

    /** After a delivery (never throws) or from the admin's "check": one rider, or 'all' riders who delivered during a running offer. */
    const check = async (who) => {
        const at = now();
        const offers = await Offer.find({ ...running(at), ...slotFree }).lean();
        let found = 0;
        for (const offer of offers) {
            const ids = who === 'all'
                ? await Order.distinct('dispatch.deliveryPartnerId', { orderStatus: ORDER_STATUS.DELIVERED, 'deliveryState.deliveredAt': { $gte: offer.startDate, $lte: offer.endDate } })
                : [who];
            for (const pid of ids.filter(Boolean)) {
                try { if (await recordIfDone(pid, offer)) found += 1; } catch (err) { log.warn(`earning add-on check failed for ${pid}: ${err.message}`); }
            }
        }
        return { completionsFound: found };
    };

    const historyList = async ({ search, status, page, limit }) => {
        const filter = {};
        if (status) filter.status = status;
        if (search) {
            const [pids, offerIds] = await Promise.all([
                Partner.find({ $or: [{ name: search }, { phone: search }, { email: search }] }).distinct('_id'),
                Offer.find({ title: search }).distinct('_id'),
            ]);
            filter.$or = [{ deliveryPartnerId: { $in: pids } }, { offerId: { $in: offerIds } }];
        }
        const skip = (page - 1) * limit;
        const [rows, total] = await Promise.all([
            History.find(filter).sort({ completedAt: -1, createdAt: -1 }).skip(skip).limit(limit)
                .populate({ path: 'deliveryPartnerId', select: 'name phone email' }).populate({ path: 'offerId', select: 'title requiredOrders earningAmount' }).lean(),
            History.countDocuments(filter),
        ]);
        const history = rows.map((h, i) => {
            const p = h.deliveryPartnerId?._id ? h.deliveryPartnerId : null;
            const pid = p ? String(p._id) : String(h.deliveryPartnerId || '');
            return {
                _id: h._id, id: String(h._id), sl: skip + i + 1,
                deliveryPartnerId: pid, deliveryId: pid ? `DP-${pid.slice(-8).toUpperCase()}` : null, deliveryman: p?.name || '', deliveryPhone: p?.phone || 'N/A',
                offerId: h.offerId?._id ? String(h.offerId._id) : String(h.offerId || ''), offerTitle: h.offerId?.title || '(deleted offer)',
                ordersCompleted: h.ordersCompleted ?? 0, ordersRequired: h.ordersRequired ?? 0, earningAmount: h.earningAmount ?? 0, totalEarning: h.totalEarning ?? h.earningAmount ?? 0,
                status: h.status, date: h.completedAt || h.createdAt, completedAt: h.completedAt || h.createdAt,
                creditedAt: h.creditedAt || null, creditedNotes: h.creditedNotes || '', cancelledAt: h.cancelledAt || null, cancelReason: h.cancelReason || '',
            };
        });
        return { history, total };
    };

    const loadRow = async (id) => {
        if (!isId(String(id))) throw ApiError.badRequest('Invalid history id');
        const h = await History.findById(oid(id)).populate({ path: 'offerId', select: 'title' }).lean();
        if (!h) throw ApiError.notFound('Completion not found');
        return h;
    };

    /** The money: keyed by the history row, so a second click, a retry, or a crash halfway pay once. */
    const pay = async (h) => {
        const paise = toPaise(h.earningAmount);
        if (paise <= 0) return;
        const key = `earning-addon:${h._id}`;
        await creditWallet('DELIVERY_PARTNER', h.deliveryPartnerId, paise, { key, reason: `Earning add-on: ${h.offerId?.title || 'offer reward'}` });
        await postEntries(key, 'rider.earning_addon', [
            { account: 'platform', accountId: null, direction: 'debit', amountPaise: paise },
            { account: 'rider', accountId: oid(h.deliveryPartnerId), direction: 'credit', amountPaise: paise },
        ], { meta: { historyId: String(h._id), offerId: String(h.offerId?._id || h.offerId) } });
    };

    /**
     * pending -> credited in one conditional update, then pay. A row already credited is paid again by key (a no-op when the
     * money moved; heals a crash between the two steps). A payment error puts the row back to pending.
     */
    const credit = async (id, notes = '') => {
        const h = await loadRow(id);
        if (h.status === 'cancelled') throw ApiError.conflict('This completion was cancelled.', { code: 'CANCELLED' });
        if (h.status === 'credited') { await pay(h); return { row: h, changed: false }; }
        const claimed = await History.findOneAndUpdate({ _id: h._id, status: 'pending' }, { $set: { status: 'credited', creditedAt: now(), creditedNotes: notes } }, { new: true }).populate({ path: 'offerId', select: 'title' }).lean();
        if (!claimed) return credit(id, notes); // someone decided a moment ago: answer from the new state
        try {
            await pay(claimed);
        } catch (err) {
            await History.updateOne({ _id: h._id, status: 'credited' }, { $set: { status: 'pending' }, $unset: { creditedAt: '' } }).catch(() => {});
            throw err;
        }
        notify(claimed.deliveryPartnerId, { title: 'Reward credited!', message: `Rs ${claimed.earningAmount} for "${claimed.offerId?.title || 'your target'}" is in your pocket.`, category: 'earnings', dedupeKey: `earning-addon:${claimed._id}` });
        return { row: claimed, changed: true };
    };

    /** pending -> cancelled; the slot goes back to the offer. Final for this rider and offer. */
    const cancel = async (id, reason = '') => {
        const h = await loadRow(id);
        if (h.status === 'credited') throw ApiError.conflict('This completion was already credited.', { code: 'CREDITED' });
        const r = await History.findOneAndUpdate({ _id: h._id, status: 'pending' }, { $set: { status: 'cancelled', cancelledAt: now(), cancelReason: reason } }, { new: true }).populate({ path: 'offerId', select: 'title' }).lean();
        if (!r) {
            const cur = await loadRow(id);
            if (cur.status === 'credited') throw ApiError.conflict('This completion was already credited.', { code: 'CREDITED' });
            return { row: cur, changed: false };
        }
        await Offer.updateOne({ _id: r.offerId?._id || r.offerId, currentRedemptions: { $gt: 0 } }, { $inc: { currentRedemptions: -1 } });
        notify(r.deliveryPartnerId, { title: 'Reward not approved', message: `"${r.offerId?.title || 'Your target'}" was not approved${reason ? `: ${reason}` : '.'}`, category: 'earnings', dedupeKey: `earning-addon-cancel:${r._id}` });
        return { row: r, changed: true };
    };

    // ------------------------------------------------------------------------------------------------- rider view
    /** Running offers with the rider's progress (old shape: { activeOffer, offers }), plus what happened to their completion. */
    const activeFor = async (partnerId) => {
        const at = now();
        const [offers, mine] = await Promise.all([
            Offer.find(running(at)).sort({ endDate: 1, createdAt: 1 }).limit(20).lean(),
            History.find({ deliveryPartnerId: oid(partnerId) }).select('offerId status').lean(),
        ]);
        const byOffer = new Map(mine.map((h) => [String(h.offerId), h.status]));
        const out = [];
        for (const a of offers) {
            const reward = byOffer.get(String(a._id)) || null;
            const full = a.maxRedemptions != null && a.currentRedemptions >= a.maxRedemptions;
            if (full && !reward) continue; // nothing left to earn for this rider
            const match = delivered(partnerId, a);
            const [currentOrders, agg] = await Promise.all([
                Order.countDocuments(match),
                Order.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: { $ifNull: ['$riderTotalPayout', 0] } } } }]),
            ]);
            out.push({
                id: a._id, title: a.title || 'Earnings Guarantee', description: a.description || '',
                targetAmount: Number(a.earningAmount) || 0, targetOrders: Number(a.requiredOrders) || 0,
                currentOrders, currentEarnings: Math.round((Number(agg[0]?.total) || 0) * 100) / 100,
                progress: Math.min(1, currentOrders / Math.max(1, a.requiredOrders)),
                startDate: a.startDate, endDate: a.endDate, validTill: new Date(a.endDate).toISOString(), isLive: true,
                achieved: currentOrders >= a.requiredOrders, rewardStatus: reward, // null | pending | credited | cancelled
            });
        }
        return { activeOffer: out[0] || null, offers: out };
    };

    return { list, create, update, setStatus, remove, check, historyList, credit, cancel, activeFor };
};
