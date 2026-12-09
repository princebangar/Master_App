import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { effectivePromoLimits } from '../../../../../core/promotions/promoLimits.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { PromoCode, PromoRedemption, PromoUserCounter } from './promo.models.js';
import { normalizeCode, refusalFor, computeDiscount, audienceOf, promoLocationIds, money2 } from './promo.rules.js';

/**
 * Using a promo code, safely.
 *
 *   evaluate   read only: is this code usable for this passenger on this fare, and what does it give. Throws a 400 with a message
 *              the passenger can read. Used by validate, the quote and the booking, so they cannot disagree.
 *   reserve    take ONE use at booking, atomically: a single conditional update on the code (`usage_count < limit`) and one on the
 *              passenger's counter (unique index + `uses_count < limit`). Two bookings for the last remaining use: one wins.
 *   release    give the use back when the ride never completes (cancelled, no driver, a booking that failed): idempotent, by the
 *              redemption's status moving reserved -> cancelled exactly once.
 *   consume    the ride completed: reserved -> applied (the use stays counted).
 *   reconcile  catch-up for a crash or a missed event: reservations whose ride ended are released or applied; a reservation with
 *              no ride at all after a while is released.
 *
 * Who pays: the PLATFORM. The ride's fare is the discounted amount; settlement (money/settlement.service.js) adds the discount
 * back into what the driver is paid on, so the driver's earnings and commission do not change and the platform absorbs it.
 */
const ORPHAN_AFTER_MS = 10 * 60_000;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const refuse = (r) => new ApiError(400, r.message, { code: r.reason });

export const createPromoService = ({ now = Date.now, settings, log = logger } = {}) => {
    const at = () => new Date(now());

    const evaluate = async ({ userId, code, fare, context = {} }) => {
        const normalized = normalizeCode(code);
        if (!normalized) throw refuse({ reason: 'CODE_REQUIRED', message: 'Enter a promo code.' });
        const fareTotal = typeof fare === 'object' && fare !== null ? Number(fare.total) : Number(fare);
        if (!Number.isFinite(fareTotal) || fareTotal < 0) throw refuse({ reason: 'INVALID_FARE', message: 'The fare is not valid for a promo code.' });
        const when = context.at ? new Date(context.at) : at();

        const promo = await PromoCode.findOne({ code: normalized }).lean();
        const refusal = refusalFor({ promo, userId, fareTotal, context, now: when });
        if (refusal) throw refuse(refusal);

        if (audienceOf(promo) === 'new_users' && (await TaxiRide.exists({ userId: oid(userId), status: 'completed' }))) throw refuse({ reason: 'NEW_USERS_ONLY', message: 'This promo code is only for your first ride.' });

        const limits = await effectivePromoLimits({ vertical: 'taxi', ownPerUser: promo.uses_per_user, ownTotal: promo.max_uses_total, ...(settings ? { settings } : {}) });
        const counter = await PromoUserCounter.findOne({ promo_id: promo._id, user_id: oid(userId) }).lean();
        if (limits.total !== null && Number(promo.usage_count || 0) >= limits.total) throw refuse({ reason: 'MAX_USES_REACHED', message: 'This promo code has been fully used.' });
        if (limits.perUser !== null && Number(counter?.uses_count || 0) >= limits.perUser) throw refuse({ reason: 'USER_MAX_USES_REACHED', message: 'You have already used this promo code.' });

        const { discount, payable } = computeDiscount({ promo, fareTotal, used: counter?.cumulative_discount_amount || 0 });
        if (discount <= 0) throw refuse({ reason: 'NO_DISCOUNT', message: 'This promo code gives no discount on this fare.' });
        return { applied: true, promo, promoId: String(promo._id), code: promo.code, fareTotal: money2(fareTotal), discount, payable, limits, cumulativeCap: Number(promo.cumulative_max_discount_amount || 0) };
    };

    /** What a passenger may see about an evaluation. */
    const publicView = (ev) => ({
        applied: true, promoId: ev.promoId, code: ev.code, discount: ev.discount, payable: ev.payable,
        discount_type: ev.promo.discount_type || 'percentage', discount_percentage: Number(ev.promo.discount_percentage || 0), discount_amount: Number(ev.promo.discount_amount || 0),
        maximum_discount_amount: Number(ev.promo.maximum_discount_amount || 0),
    });

    const rollbackGlobal = (promoId) => PromoCode.updateOne({ _id: promoId, usage_count: { $gt: 0 } }, { $inc: { usage_count: -1 } });

    /** Take one use for `rideId`. The ride may not exist yet: the caller creates it with this id right after. */
    const reserve = async ({ evaluation, userId, rideId, idempotencyKey = '', context = {} }) => {
        const { promo, discount, limits } = evaluation;
        const uid = oid(userId); const rid = oid(rideId);

        // 1. The code's total limit and its switch, in ONE conditional update: this is the line two parallel bookings race on.
        const taken = await PromoCode.findOneAndUpdate(
            { _id: promo._id, active: true, to_date: { $gte: context.at ? new Date(context.at) : at() }, ...(limits.total !== null ? { usage_count: { $lt: limits.total } } : {}) },
            { $inc: { usage_count: 1 } }, { new: true },
        ).lean();
        if (!taken) throw refuse({ reason: 'MAX_USES_REACHED', message: 'This promo code is no longer available.' });

        // 2. The passenger's own limit: a unique (promo, user) counter that only moves while it is under the limit.
        const cap = Number(promo.cumulative_max_discount_amount || 0);
        const under = {
            promo_id: promo._id, user_id: uid,
            ...(limits.perUser !== null ? { uses_count: { $lt: limits.perUser } } : {}),
            ...(cap > 0 ? { cumulative_discount_amount: { $lte: money2(cap - discount) } } : {}),
        };
        try {
            await PromoUserCounter.updateOne(under, { $inc: { uses_count: 1, cumulative_discount_amount: discount } }, { upsert: true });
        } catch (err) {
            await rollbackGlobal(promo._id);
            if (err?.code === 11000) throw refuse({ reason: 'USER_MAX_USES_REACHED', message: 'You have already used this promo code.' });
            throw err;
        }

        // 3. The record. A failure here gives both uses back.
        try {
            await PromoRedemption.create({
                promo_id: promo._id, code: promo.code, user_id: uid, ride_id: rid, service_location_id: context.serviceLocationId || null, transport_type: 'taxi',
                fare_before_discount: evaluation.fareTotal, discount_amount: discount, fare_after_discount: evaluation.payable,
                discount_percentage_snapshot: Number(promo.discount_percentage || 0), maximum_discount_amount_snapshot: Number(promo.maximum_discount_amount || 0),
                cumulative_max_discount_amount_snapshot: cap, uses_per_user_snapshot: Number(promo.uses_per_user || 0), max_uses_total_snapshot: Number(promo.max_uses_total || 0),
                status: 'reserved', idempotency_key: String(idempotencyKey || '').slice(0, 100),
            });
        } catch (err) {
            await giveBack({ promoId: promo._id, userId: uid, discount });
            throw err;
        }
        return { promoId: String(promo._id), code: promo.code, discount };
    };

    const giveBack = async ({ promoId, userId, discount }) => {
        await rollbackGlobal(promoId);
        await PromoUserCounter.updateOne({ promo_id: promoId, user_id: userId, uses_count: { $gt: 0 } }, [{
            $set: { uses_count: { $subtract: ['$uses_count', 1] }, cumulative_discount_amount: { $max: [0, { $round: [{ $subtract: ['$cumulative_discount_amount', discount] }, 2] }] } },
        }]);
    };

    /** The ride will not complete: give the use back. Safe to call any number of times. */
    const release = async ({ rideId }) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) return { released: false };
        const row = await PromoRedemption.findOneAndUpdate({ ride_id: oid(rideId), status: 'reserved' }, { $set: { status: 'cancelled' } }, { new: true }).lean();
        if (!row) return { released: false };
        await giveBack({ promoId: row.promo_id, userId: row.user_id, discount: row.discount_amount });
        return { released: true, promoId: String(row.promo_id) };
    };

    /** The ride completed: the use stays. */
    const consume = async ({ rideId }) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) return { applied: false };
        const r = await PromoRedemption.updateOne({ ride_id: oid(rideId), status: 'reserved' }, { $set: { status: 'applied' } });
        return { applied: r.modifiedCount > 0 };
    };

    const reconcile = async ({ limit = 100 } = {}) => {
        const rows = await PromoRedemption.find({ status: 'reserved' }).sort({ createdAt: 1 }).limit(limit).select('ride_id createdAt').lean();
        if (!rows.length) return { released: 0, applied: 0 };
        const rides = new Map((await TaxiRide.find({ _id: { $in: rows.map((r) => r.ride_id) } }).select('status').lean()).map((r) => [String(r._id), r.status]));
        let released = 0; let applied = 0;
        for (const row of rows) {
            const st = rides.get(String(row.ride_id));
            try {
                if (st === 'completed') { if ((await consume({ rideId: row.ride_id })).applied) applied += 1; } else if (st === 'cancelled') { if ((await release({ rideId: row.ride_id })).released) released += 1; } else if (!st && at().getTime() - new Date(row.createdAt).getTime() > ORPHAN_AFTER_MS) { if ((await release({ rideId: row.ride_id })).released) released += 1; }
            } catch (err) { log.warn(`promo reconcile ${row.ride_id}: ${err?.message}`); }
        }
        return { released, applied };
    };

    /** Codes this passenger can use right now in a place (the "available offers" list). Each already passes `refusalFor` and the limits. */
    const availableFor = async ({ userId, serviceLocationId = null, vehicleTypeId = null, paymentMethod = null, fareTotal = null, limit = 50 }) => {
        const when = at();
        const filter = { active: true, from_date: { $lte: when }, to_date: { $gte: when } };
        const rows = await PromoCode.find(filter).sort({ createdAt: -1 }).limit(Math.min(Math.max(limit, 1), 100) * 3).lean();
        const uid = oid(userId);
        const counters = new Map((await PromoUserCounter.find({ user_id: uid, promo_id: { $in: rows.map((r) => r._id) } }).lean()).map((c) => [String(c.promo_id), c]));
        const completed = rows.some((r) => audienceOf(r) === 'new_users') ? Boolean(await TaxiRide.exists({ userId: uid, status: 'completed' })) : false;
        const out = [];
        for (const promo of rows) {
            // Only what is known now decides: the ride's zone (and the vehicle, until one is chosen) is judged by the quote and the booking.
            const no = refusalFor({ promo, userId, fareTotal: fareTotal ?? Number.MAX_SAFE_INTEGER, context: { serviceLocationId, vehicleTypeId, paymentMethod, zoneId: null }, now: when });
            if (no && no.reason !== 'ZONE_MISMATCH' && !(no.reason === 'VEHICLE_MISMATCH' && !vehicleTypeId)) continue;
            if (audienceOf(promo) === 'new_users' && completed) continue;
            const limits = await effectivePromoLimits({ vertical: 'taxi', ownPerUser: promo.uses_per_user, ownTotal: promo.max_uses_total, ...(settings ? { settings } : {}) });
            if (limits.total !== null && Number(promo.usage_count || 0) >= limits.total) continue;
            if (limits.perUser !== null && Number(counters.get(String(promo._id))?.uses_count || 0) >= limits.perUser) continue;
            out.push(promo);
            if (out.length >= limit) break;
        }
        return out;
    };
    return { evaluate, publicView, reserve, release, consume, reconcile, availableFor, promoLocationIds };
};
