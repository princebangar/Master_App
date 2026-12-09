import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { creditWallet } from '../wallet/wallet.js';
import { postEntries, toPaise } from '../ledger/ledger.js';
import { getPushService } from '../notifications/push.js';
import { DriverIncentiveRule, DriverIncentiveCredit } from './incentive.models.js';

/**
 * Order-count incentive ladders: which ladder applies, how far the rider is on it, and paying each tier once.
 *
 * Ported from the old backend (core/incentives/services/incentiveService.js) for the segments a vertical plugs in. The
 * vertical supplies how to COUNT completed jobs and where the rider works now (core cannot read a vertical's orders):
 *
 *   createIncentives({ segment, ownerType, driverKeyOf, countCompleted, currentZoneOf })
 *
 * Rules (unchanged from the old code):
 *   - A day is the IST calendar day; a week is Monday 00:00 to Sunday 23:59:59.999 IST. Daily and weekly ladders are
 *     independent (a rider can be on both); the rider's card leads with the daily one.
 *   - Most specific wins: a ladder for the rider's zone beats the default (zone-less) ladder. The default ladder counts
 *     only jobs in zones WITHOUT a ladder of their own, so no job counts on two ladders and none is left uncounted.
 *   - A dated (limited-time) ladder beats the permanent one while it runs, and only jobs from its start count.
 *   - Every tier whose `toOrders` the rider has reached is paid, each at most once per period.
 *
 * Paying (changed on purpose): the reward goes to the rider's earnings wallet through a KEYED credit plus a balanced
 * ledger posting (platform pays rider), the same way an admin bonus does. The key is (rider, tier, period), so a retry
 * or two deliveries finishing together pay once. The old code wrote a separate bonus-transaction row instead.
 * The credit row is written after the money moves; a crash in between is healed by the next delivery (same key).
 */
const IST = 5.5 * 3600_000;
const pad = (n) => String(n).padStart(2, '0');

export const istDay = (at) => {
    const t = new Date(at.getTime() + IST);
    const [y, m, d] = [t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()];
    const start = Date.UTC(y, m, d) - IST;
    return { start: new Date(start), end: new Date(start + 86_400_000 - 1), periodKey: `${y}-${pad(m + 1)}-${pad(d)}` };
};
export const istWeek = (at) => {
    const t = new Date(at.getTime() + IST);
    const back = (t.getUTCDay() + 6) % 7; // days since Monday
    const start = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() - back) - IST;
    const monday = new Date(start + IST);
    return { start: new Date(start), end: new Date(start + 7 * 86_400_000 - 1), periodKey: `W${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}` };
};

/** The rule's window containing `at`, cut to its run dates. */
export const windowOf = (rule, at) => {
    const b = rule?.windowType === 'weekly' ? istWeek(at) : istDay(at);
    const s = rule?.startsAt ? new Date(rule.startsAt) : null;
    const e = rule?.endsAt ? new Date(rule.endsAt) : null;
    return { ...b, start: s && s > b.start ? s : b.start, end: e && e < b.end ? e : b.end };
};

/** Tiers ascending; a rule saved before tiers existed (targetOrders / rewardAmount) reads as a one-rung ladder. */
export const tiersOf = (rule) => {
    let tiers = [];
    if (Array.isArray(rule?.tiers) && rule.tiers.length) tiers = rule.tiers;
    else if (Number(rule?.targetOrders) > 0) tiers = [{ _id: rule._id, fromOrders: 1, toOrders: Number(rule.targetOrders), rewardAmount: Number(rule.rewardAmount) || 0 }];
    return [...tiers].sort((a, b) => a.toOrders - b.toOrders);
};

const asId = (v) => (v && mongoose.Types.ObjectId.isValid(String(v)) ? new mongoose.Types.ObjectId(String(v)) : null);

export const createIncentives = ({
    segment, ownerType, driverKeyOf, countCompleted, currentZoneOf,
    Rule = DriverIncentiveRule, Credit = DriverIncentiveCredit, now = () => new Date(), push = () => getPushService(), log = logger,
}) => {
    const running = (at) => ({
        $and: [{ $or: [{ startsAt: null }, { startsAt: { $lte: at } }] }, { $or: [{ endsAt: null }, { endsAt: { $gte: at } }] }],
    });

    /** The ladder a job in `zoneId` climbs in this window type, and which jobs count on it. */
    const ladderFor = async (zoneId, windowType, at) => {
        const z = asId(zoneId);
        for (const zone of z ? [z, null] : [null]) {
            const live = await Rule.find({ segment, windowType, isActive: true, zoneId: zone, vehicleTypeId: null, ...running(at) }).sort({ createdAt: -1 }).limit(5).lean();
            const rule = live.find((r) => r.startsAt || r.endsAt) || live[0];
            if (!rule) continue;
            const scope = zone
                ? { onlyZone: zone }
                : { excludeZones: await Rule.distinct('zoneId', { segment, windowType, isActive: true, zoneId: { $ne: null }, ...running(at) }) };
            return { rule, scope };
        }
        return { rule: null, scope: {} };
    };

    const payTier = async ({ ownerId, driverKey, rule, tier, completed, periodKey }) => {
        const paise = toPaise(tier.rewardAmount);
        const key = `incentive:${ownerId}:${tier._id}:${periodKey}`;
        const label = `${rule.title || 'Incentive'}: ${tier.fromOrders}-${tier.toOrders} orders`;
        if (paise > 0) {
            await creditWallet(ownerType, ownerId, paise, { key, reason: label });
            await postEntries(key, 'rider.incentive', [
                { account: 'platform', accountId: null, direction: 'debit', amountPaise: paise },
                { account: 'rider', accountId: asId(ownerId), direction: 'credit', amountPaise: paise },
            ], { meta: { ruleId: String(rule._id), tierId: String(tier._id), periodKey, completed } });
        }
        const row = await Credit.updateOne(
            { driverKey, tierId: tier._id, periodKey },
            { $setOnInsert: { driverKey, ruleId: rule._id, tierId: tier._id, segment, periodKey, completedOrders: completed, rewardAmount: tier.rewardAmount, creditedVia: 'delivery_wallet' } },
            { upsert: true },
        ).catch((e) => { if (e?.code === 11000) return { upsertedCount: 0 }; throw e; });
        if (row.upsertedCount && paise > 0) {
            Promise.resolve().then(() => push().deliver({ type: ownerType, id: ownerId }, {
                title: 'Incentive unlocked!', message: `You completed ${tier.toOrders} orders and earned Rs ${tier.rewardAmount}.`,
                category: 'earnings', dedupeKey: key,
            })).catch((e) => log.warn(`incentive push failed: ${e.message}`));
        }
        return Boolean(row.upsertedCount);
    };

    /**
     * Called after one of the rider's jobs completes. Pays every tier now due in the daily and the weekly ladder.
     * Never throws: an incentive must not fail the delivery that triggered it.
     */
    const onCompleted = async (ownerId, { zoneId = null } = {}) => {
        const at = now();
        const driverKey = driverKeyOf(ownerId);
        let paid = 0;
        for (const windowType of ['daily', 'weekly']) {
            try {
                const { rule, scope } = await ladderFor(zoneId, windowType, at);
                const tiers = tiersOf(rule);
                if (!tiers.length) continue;
                const w = windowOf(rule, at);
                const completed = await countCompleted(ownerId, w, scope);
                const done = new Set((await Credit.find({ driverKey, ruleId: rule._id, periodKey: w.periodKey }).select('tierId').lean()).map((c) => String(c.tierId)));
                for (const tier of tiers.filter((t) => completed >= t.toOrders && !done.has(String(t._id)))) {
                    if (await payTier({ ownerId, driverKey, rule, tier, completed, periodKey: w.periodKey })) paid += 1;
                }
            } catch (err) {
                log.warn(`incentive credit failed for ${ownerId} (${windowType}): ${err.message}`);
            }
        }
        return { paid };
    };

    /** The rider's home-screen card: the daily ladder if one runs, else the weekly one; null when none applies. */
    const current = async (ownerId) => {
        const at = now();
        const zoneId = currentZoneOf ? await currentZoneOf(ownerId) : null;
        let { rule, scope } = await ladderFor(zoneId, 'daily', at);
        if (!rule) ({ rule, scope } = await ladderFor(zoneId, 'weekly', at));
        const tiers = tiersOf(rule);
        if (!tiers.length) return null;
        const w = windowOf(rule, at);
        const completed = await countCompleted(ownerId, w, scope);
        const credited = new Set((await Credit.find({ driverKey: driverKeyOf(ownerId), ruleId: rule._id, periodKey: w.periodKey }).select('tierId').lean()).map((c) => String(c.tierId)));
        const last = tiers.at(-1);
        const total = Math.round(tiers.reduce((s, t) => s + Number(t.rewardAmount || 0), 0) * 100) / 100;
        return {
            id: String(rule._id),
            segment,
            windowType: rule.windowType || 'daily',
            title: rule.title || `Complete ${last.toOrders} orders, get Rs ${total}`,
            tiers: tiers.map((t) => ({
                id: String(t._id), fromOrders: t.fromOrders, toOrders: t.toOrders, rewardAmount: t.rewardAmount,
                achieved: completed >= t.toOrders, credited: credited.has(String(t._id)),
            })),
            completedOrders: completed,
            targetOrders: last.toOrders,
            totalRewardAmount: total,
            expiresAt: w.end.toISOString(),
        };
    };

    return { onCompleted, current, ladderFor };
};

/** Mongo filter narrowing a count of orders (which carry `zoneId`) to a ladder's zones. */
export const zoneFilterOf = (scope = {}) => {
    if (scope.onlyZone) return { zoneId: scope.onlyZone };
    if (scope.excludeZones?.length) return { zoneId: { $nin: scope.excludeZones } };
    return {};
};
