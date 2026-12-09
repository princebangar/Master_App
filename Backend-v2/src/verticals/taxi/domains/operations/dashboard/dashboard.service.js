import mongoose from 'mongoose';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { canonicalStatus, STATUS } from '../../people/drivers/driver.shared.js';
import { fromPaise } from '../../money/money.util.js';
import { TIMEZONE, bucketFormat, bucketsOf, mongoRange, todayRange } from './dashboard.time.js';

/**
 * The numbers behind the Taxi dashboard. Every figure comes from the database (nothing is estimated or invented) and every
 * query is bounded: an aggregation over an indexed range, or a count of a small snapshot.
 *
 * DEFINITIONS
 *   Ride counts      rides are counted in the period they were REQUESTED (`createdAt`, India time), whatever happened to them
 *                    afterwards. "total" = every ride requested; "completed" / "cancelled" / "ongoing" (accepted or under way) /
 *                    "searching" are the rides' state NOW. "scheduled" counts the rides booked for later that have not started being matched.
 *   Cancelled by     user (`cancelled_by: user`), noDriver (`cancelled_by: system` and reason `no_driver_available`: the search
 *                    ran out), admin, system (any other automatic cancel). `byDriver` is how many times a driver backed out of a
 *                    ride requested in the period (`driverCancelCount`): a driver cancel re-offers the ride, so it is rarely a
 *                    ride's final state, and `total` (cancelled rides) is NOT the sum of the categories.
 *   Cancellation rate  cancelled / total requested, in percent, one decimal; 0 when nothing was requested.
 *   Drivers          a snapshot of now (not date-limited), deleted accounts left out. approved / pending / declined (rejected) /
 *                    suspended by the account state; of the approved: online, available (online, not on a ride), busy (on a ride),
 *                    offline. Utilisation = busy / (available + busy) in percent: how much of the online fleet is earning.
 *   Passengers       `users` is shared with Food, so "total" is every customer who is not deleted (the same list as the Passengers
 *                    screen). new = registered in the period; activeRiders = distinct passengers who requested a ride in it.
 *   Money (finance readers only)  the money engine's own records: the finance earnings service for gross fare, commission, driver
 *                    earnings and platform net (rides count in the period their SETTLEMENT happened), the ledger for refunds. The
 *                    only thing computed here is HOW the settled fare was paid (cash / wallet / card), from the ride's `payment.paidVia`,
 *                    and the day buckets of the chart, which sum the same `settlement.fare`; a test checks both add up to the summary.
 *                    `netEarnings` is the platform's net (commission + recovered cancellation fees - promos); refunds are shown next
 *                    to it, not subtracted, because the ledger already carries what the platform funded.
 */
const rupees = (paise) => fromPaise(Math.round(paise || 0));
const pct = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
const iso = (d) => d.toISOString();
const withoutCancel = ({ cancel, ...rest }) => rest; // eslint-disable-line no-unused-vars

const NO_DRIVER = 'no_driver_available';
const LIVE_NOW = ['accepted', 'ongoing'];

export const createDashboardService = ({ money, now = Date.now } = {}) => {
    const earnings = money?.finance?.earnings;
    const withdrawals = money?.finance?.withdrawals;

    /** Ride counts and the cancel breakdown of the rides requested in `range`: one small grouped aggregation. */
    const tripCounts = async (range) => {
        const rows = await TaxiRide.aggregate([
            { $match: { createdAt: mongoRange(range) } },
            { $group: { _id: { status: '$status', by: '$cancelled_by', noDriver: { $eq: ['$cancellation_reason', NO_DRIVER] } }, n: { $sum: 1 }, driverCancels: { $sum: '$driverCancelCount' } } },
        ]);
        const out = { total: 0, completed: 0, cancelled: 0, ongoing: 0, searching: 0, scheduled: 0, cancel: { byUser: 0, byDriver: 0, noDriver: 0, byAdmin: 0, bySystem: 0 } };
        for (const r of rows) {
            const { status, by, noDriver } = r._id;
            out.total += r.n;
            out.cancel.byDriver += r.driverCancels || 0;
            if (status === 'completed') out.completed += r.n;
            else if (status === 'searching') out.searching += r.n;
            else if (status === 'scheduled') out.scheduled += r.n;
            else if (LIVE_NOW.includes(status)) out.ongoing += r.n;
            else if (status === 'cancelled') {
                out.cancelled += r.n;
                if (by === 'user') out.cancel.byUser += r.n;
                else if (by === 'admin') out.cancel.byAdmin += r.n;
                else if (by === 'system' && noDriver) out.cancel.noDriver += r.n;
                else out.cancel.bySystem += r.n;
            }
        }
        return out;
    };

    /** Requested / completed / cancelled rides and cancellations per bucket (day, or month for a long range), zero-filled. */
    const rideSeries = async (range) => {
        const rows = await TaxiRide.aggregate([
            { $match: { createdAt: mongoRange(range) } },
            { $group: {
                _id: { b: { $dateToString: { format: bucketFormat(range), date: '$createdAt', timezone: TIMEZONE } } },
                requested: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
                cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
                byUser: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'cancelled'] }, { $eq: ['$cancelled_by', 'user'] }] }, 1, 0] } },
                noDriver: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'cancelled'] }, { $eq: ['$cancellation_reason', NO_DRIVER] }] }, 1, 0] } },
                byDriver: { $sum: '$driverCancelCount' },
            } },
        ]);
        const by = new Map(rows.map((r) => [r._id.b, r]));
        return bucketsOf(range).map(({ key, label }) => {
            const r = by.get(key);
            return { key, label, requested: r?.requested || 0, completed: r?.completed || 0, cancelled: r?.cancelled || 0, total: r?.cancelled || 0, byUser: r?.byUser || 0, byDriver: r?.byDriver || 0, noDriver: r?.noDriver || 0 };
        });
    };

    /** Drivers now: account states, and who is working. One grouped read of a snapshot. */
    const driverCounts = async () => {
        const rows = await TaxiDriver.aggregate([
            { $match: { deletedAt: null } },
            { $group: {
                _id: { status: '$status', approve: '$approve', online: '$isOnline', busy: { $or: [{ $eq: ['$isOnRide', true] }, { $gt: [{ $size: { $ifNull: ['$activeAssignments', []] } }, 0] }] } },
                n: { $sum: 1 },
            } },
        ]);
        const o = { total: 0, approved: 0, pending: 0, declined: 0, suspended: 0, online: 0, available: 0, busy: 0, offline: 0 };
        for (const r of rows) {
            const state = canonicalStatus({ status: r._id.status, approve: r._id.approve });
            o.total += r.n;
            if (state === STATUS.APPROVED) {
                o.approved += r.n;
                if (r._id.busy) o.busy += r.n; // on a ride: working whatever the online flag says
                else if (r._id.online) o.available += r.n;
                else o.offline += r.n;
                if (r._id.online || r._id.busy) o.online += r.n;
            } else if (state === STATUS.PENDING) o.pending += r.n;
            else if (state === STATUS.SUSPENDED) o.suspended += r.n;
            else o.declined += r.n;
        }
        return { ...o, utilisation: pct(o.busy, o.busy + o.available) };
    };

    const passengerCounts = async (range) => {
        const live = { deletedAt: null };
        const [total, inactive, fresh, riders] = await Promise.all([
            Customer.countDocuments(live),
            Customer.countDocuments({ ...live, $or: [{ isActive: false }, { active: false }] }),
            Customer.countDocuments({ ...live, createdAt: mongoRange(range) }),
            TaxiRide.aggregate([{ $match: { createdAt: mongoRange(range) } }, { $group: { _id: '$userId' } }, { $count: 'n' }]),
        ]);
        return { total, active: total - inactive, inactive, new: fresh, activeRiders: riders[0]?.n || 0 };
    };

    /** The SOS alerts waiting for an admin. The model belongs to the safety slice and may not be registered: no model, no alerts. */
    const sosAlerts = async () => {
        const Sos = mongoose.models.TaxiSosAlert;
        const empty = { total: 0, pending: 0, assigned: 0, closed: 0, items: [], available: false };
        if (!Sos) return empty;
        try {
            const rows = await Sos.aggregate([{ $group: { _id: { $toLower: { $ifNull: ['$status', ''] } }, n: { $sum: 1 } } }]);
            const n = (...names) => rows.filter((r) => names.includes(r._id)).reduce((s, r) => s + r.n, 0);
            const pending = n('active', 'pending', 'open', 'notified'); const assigned = n('assigned', 'acknowledged'); const closed = n('resolved', 'closed');
            const items = (await Sos.find({ status: { $in: ['active', 'pending', 'open', 'notified', 'assigned', 'acknowledged'] } }).sort({ createdAt: -1 }).limit(5).select('status createdAt rideId role').lean())
                .map((a) => ({ id: String(a._id), status: a.status, role: a.role || '', rideId: a.rideId ? String(a.rideId) : null, createdAt: a.createdAt }));
            return { total: pending + assigned, pending, assigned, closed, items, available: true };
        } catch { return empty; }
    };

    /** The last few rides requested, for the activity list. Names only: no phone numbers on the dashboard. */
    const recentRides = async (limit = 10) => {
        const rows = await TaxiRide.find({}).sort({ createdAt: -1, _id: -1 }).limit(limit).select('request_id userId driverId status fare pickupAddress dropAddress createdAt').lean();
        const [users, drivers] = await Promise.all([
            Customer.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name').lean(),
            TaxiDriver.find({ _id: { $in: rows.map((r) => r.driverId).filter(Boolean) } }).select('name').lean(),
        ]);
        const u = new Map(users.map((x) => [String(x._id), x.name])); const d = new Map(drivers.map((x) => [String(x._id), x.name]));
        return rows.map((r) => ({
            id: String(r._id), requestId: r.request_id, status: r.status, fare: r.fare, pickupAddress: r.pickupAddress || '', dropAddress: r.dropAddress || '',
            passenger: u.get(String(r.userId)) || '', driver: r.driverId ? (d.get(String(r.driverId)) || '') : '', at: r.createdAt,
        }));
    };

    /** How the settled fare was paid (cash, wallet, card), and the settled fare per bucket: both from `settlement.fare` and `payment.paidVia`. */
    const settledSplit = async (range) => {
        const match = { settledAt: mongoRange(range), settlement: { $ne: null } };
        const [how, series] = await Promise.all([
            TaxiRide.aggregate([{ $match: match }, { $group: { _id: { method: '$settlement.method', via: '$payment.paidVia' }, fare: { $sum: '$settlement.fare' } } }]),
            TaxiRide.aggregate([{ $match: match }, { $group: { _id: { $dateToString: { format: bucketFormat(range), date: '$settledAt', timezone: TIMEZONE } }, fare: { $sum: '$settlement.fare' } } }]),
        ]);
        let cash = 0; let wallet = 0; let card = 0;
        for (const r of how) {
            if (r._id.method === 'cash') cash += r.fare; else if (r._id.via === 'wallet') wallet += r.fare; else card += r.fare;
        }
        const by = new Map(series.map((r) => [r._id, r.fare]));
        return { cash, wallet, card, chart: bucketsOf(range).map(({ key, label }) => ({ key, label, amount: rupees(by.get(key) || 0) })) };
    };

    /** The page's earnings block for a range, in the keys MainDashboard reads (rupees). */
    const earningsFor = async (range, { chart = false } = {}) => {
        const q = { from: iso(range.from), to: iso(range.to) }; // instants: the finance range reads them exactly, IST day edges included
        const [sum, split, led] = await Promise.all([earnings.summary(q, { ledger: false }), settledSplit(range), earnings.ledgerTotals(q)]);
        const out = {
            total: sum.grossFare, by_cash: rupees(split.cash), by_wallet: rupees(split.wallet), by_card: rupees(split.card),
            admin_commission: sum.adminCommission, driver_earnings: sum.driverEarnings, platform_net: sum.platformNet, insurance: sum.insurance,
            net_earnings: sum.platformNet, refunds: led.refunds, trips: sum.trips,
        };
        if (chart) out.chart = split.chart;
        return out;
    };

    /** What needs an admin's attention now. Money-related ones only for finance readers. */
    const alerts = async ({ finance, sos }) => {
        const stuckBefore = new Date(now() - 120_000);
        const out = { stuckSearching: await TaxiRide.countDocuments({ status: 'searching', 'dispatch.searchExpiresAt': { $lt: stuckBefore } }), sos: sos.total };
        if (finance) {
            const w = await withdrawals.listFlat({ status: 'pending', page: 1, limit: 1 });
            const t = Object.values(w.totals || {});
            out.pendingWithdrawals = { count: t.reduce((s, x) => s + x.count, 0), amount: Math.round(t.reduce((s, x) => s + x.amount, 0) * 100) / 100 };
            out.unsettledRides = await TaxiRide.countDocuments({ status: 'completed', settledAt: null });
        }
        return out;
    };

    /** The whole dashboard: one object, in the keys of the old API (todayTrips, overallTrips, todayEarnings ...) plus the new ones. */
    const data = async ({ range, finance }) => {
        const today = todayRange(now());
        const [todayT, overallT, series, drivers, passengers, sos, recent, live] = await Promise.all([
            tripCounts(today), tripCounts(range), rideSeries(range), driverCounts(), passengerCounts(range), sosAlerts(), recentRides(10),
            TaxiRide.aggregate([{ $match: { status: { $in: ['searching', 'accepted', 'ongoing'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ]);
        const alertBlock = await alerts({ finance, sos });
        const liveNow = { searching: 0, accepted: 0, ongoing: 0 };
        for (const r of live) liveNow[r._id] = r.n;

        const body = {
            range: { from: range.fromKey, to: range.toKey, days: range.days, bucket: range.bucket, timezone: TIMEZONE },
            financeVisible: Boolean(finance),
            totalDrivers: drivers, totalUsers: passengers.total, passengers,
            notifiedSos: sos,
            todayTrips: withoutCancel(todayT), overallTrips: withoutCancel(overallT),
            live: liveNow, cancellationRate: pct(overallT.cancelled, overallT.total), utilisation: drivers.utilisation,
            cancelChart: { total: overallT.cancelled, ...overallT.cancel, chart: series.map(({ key, label, total, byUser, byDriver, noDriver }) => ({ key, label, total, byUser, byDriver, noDriver })) },
            trend: series.map(({ key, label, requested, completed, cancelled }) => ({ key, label, requested, completed, cancelled })),
            recent, alerts: alertBlock,
        };
        if (finance) {
            const [t, o] = await Promise.all([earningsFor(today), earningsFor(range, { chart: true })]);
            body.todayEarnings = t; body.overallEarnings = o;
            body.trend = body.trend.map((p, i) => ({ ...p, grossFare: o.chart[i]?.amount ?? 0 }));
        }
        return body;
    };

    /** Just the cancellation block (the old /cancel-chart): the same numbers as `data().cancelChart`. */
    const cancelChart = async ({ range }) => {
        const [c, series] = await Promise.all([tripCounts(range), rideSeries(range)]);
        return { total: c.cancelled, ...c.cancel, chart: series.map(({ key, label, total, byUser, byDriver, noDriver }) => ({ key, label, total, byUser, byDriver, noDriver })) };
    };

    return { data, cancelChart, earningsFor, tripCounts, driverCounts, passengerCounts, sosAlerts };
};
