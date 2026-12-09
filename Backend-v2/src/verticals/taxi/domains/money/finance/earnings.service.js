import mongoose from 'mongoose';
import { LedgerEntry } from '../../../../../core/ledger/ledger.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiZone } from '../../catalog/models/geo.models.js';
import { TaxiVehicle } from '../../catalog/models/vehicle.models.js';
import { ACCOUNT, KIND, fromPaise } from '../money.util.js';
import { WITHDRAWAL_ACCOUNT, WITHDRAWAL_KIND, maskPhone, escapeRegex } from './finance.util.js';

/**
 * What the platform earned, from the records the money engine wrote (never from the client, never estimated).
 *
 * DEFINITIONS (all from a ride's `settlement`, written once, in integer paise, when the ride was settled; shown in rupees):
 *   grossFare         the final fare the passenger paid (agreed fare + waiting + extras + recovered fee + insurance)
 *   adminCommission   the commission the platform kept from the driver: the rule's % or flat amount on (fare - recovered fee - insurance - surge)
 *   driverEarnings    what the driver kept: gross - commission, where gross = fare - recovered fee - insurance
 *   platformNet       commission + recovered cancellation fee - platform-funded promo  (= fare - driverEarnings - insurance)
 *   insurance         premiums collected for the insurer (a pass-through)
 *   byCash / byOnline the commission on cash rides / on online and wallet-paid rides
 *   cashCollected     the fare drivers collected in cash; onlineCollected the fare the platform collected
 * Worked example: a Rs 200 ride, 10% commission, no surge, no fee, no insurance: gross 200, commission 20, driverEarnings 180, platformNet 20.
 *
 * From the LEDGER (kind and account, between the dates): refunds given back, cancellation fees paid to drivers, driver cancel fees,
 * withdrawals paid out (`taxi_bank`), and money still held for waiting withdrawals (`taxi_withdrawal`).
 * Rides count in the range their SETTLEMENT happened in (`settledAt`), which is when the money moved.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);

const DAY_MS = 86_400_000;
/** A date filter from the panel ("2026-10-01") as a half-open [from, to+1 day) range; a bad value is ignored. */
export const rangeOf = ({ from, to } = {}) => {
    const r = {};
    const f = Date.parse(String(from || ''));
    const t = Date.parse(String(to || ''));
    if (!Number.isNaN(f)) r.$gte = new Date(f);
    if (!Number.isNaN(t)) r.$lt = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? t + DAY_MS : t);
    return r;
};

const rupees = (paise) => fromPaise(Math.round(paise || 0));
const sumDoc = {
    trips: { $sum: 1 },
    gross: { $sum: '$settlement.fare' }, commission: { $sum: '$settlement.commission' }, earnings: { $sum: '$settlement.earnings' },
    platform: { $sum: '$settlement.platform' }, insurance: { $sum: '$settlement.insurance' },
    commissionCash: { $sum: { $cond: [{ $eq: ['$settlement.method', 'cash'] }, '$settlement.commission', 0] } },
    commissionOnline: { $sum: { $cond: [{ $eq: ['$settlement.method', 'cash'] }, 0, '$settlement.commission'] } },
    cashFare: { $sum: { $cond: [{ $eq: ['$settlement.method', 'cash'] }, '$settlement.fare', 0] } },
    onlineFare: { $sum: { $cond: [{ $eq: ['$settlement.method', 'cash'] }, 0, '$settlement.fare'] } },
};
const rowOf = (g) => ({
    trips: g.trips, grossFare: rupees(g.gross), adminCommission: rupees(g.commission), driverEarnings: rupees(g.earnings), platformNet: rupees(g.platform), insurance: rupees(g.insurance),
    byCash: rupees(g.commissionCash), byOnline: rupees(g.commissionOnline), cashCollected: rupees(g.cashFare), onlineCollected: rupees(g.onlineFare),
    averageCommission: g.trips ? rupees(g.commission / g.trips) : 0,
});
const ZERO = { trips: 0, gross: 0, commission: 0, earnings: 0, platform: 0, insurance: 0, commissionCash: 0, commissionOnline: 0, cashFare: 0, onlineFare: 0 };

export const createEarnings = () => {
    /** The ride filter shared by the summary, the breakdowns and the list. Search matches the trip number only (rider/driver names are joined below). */
    const rideFilter = async ({ from, to, zone, vehicle, riderType, paymentMethod, search } = {}) => {
        const f = { settledAt: { $ne: null }, settlement: { $ne: null } };
        const range = rangeOf({ from, to });
        if (Object.keys(range).length) f.settledAt = { ...range };
        if (isId(zone)) f.zoneId = oid(zone);
        if (isId(vehicle)) f.vehicleTypeId = oid(vehicle);
        if (riderType) f.serviceType = String(riderType).slice(0, 30);
        if (paymentMethod === 'cash' || paymentMethod === 'online') f.paymentMethod = paymentMethod;
        const q = String(search || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            const [users, drivers] = await Promise.all([
                Customer.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(200).lean(),
                TaxiDriver.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(200).lean(),
            ]);
            f.$or = [{ request_id: rx }, { userId: { $in: users.map((u) => u._id) } }, { driverId: { $in: drivers.map((d) => d._id) } }];
        }
        return f;
    };

    const group = async (filter, by) => (await TaxiRide.aggregate([{ $match: filter }, { $group: { _id: by, ...sumDoc } }, { $sort: { commission: -1 } }, { $limit: 50 }]));

    /** The headline numbers (and, with `ledger`, the money that moved outside rides). */
    const summary = async (query = {}, { ledger = true } = {}) => {
        const filter = await rideFilter(query);
        const [g] = await TaxiRide.aggregate([{ $match: filter }, { $group: { _id: null, ...sumDoc } }]);
        const base = rowOf(g || ZERO);
        const out = { ...base, totalTrips: base.trips };
        if (ledger) out.ledger = await ledgerTotals(query);
        return out;
    };

    const ledgerTotals = async ({ from, to } = {}) => {
        const range = rangeOf({ from, to });
        const at = Object.keys(range).length ? { createdAt: range } : {};
        const rows = await LedgerEntry.aggregate([
            { $match: { ...at, kind: { $in: [KIND.REFUND, KIND.CANCEL_FEE, KIND.DRIVER_CANCEL, WITHDRAWAL_KIND.PAID, KIND.TOPUP, KIND.ADJUST] } } },
            { $group: { _id: { kind: '$kind', account: '$account', direction: '$direction' }, total: { $sum: '$amountPaise' } } },
        ]);
        const get = (kind, account, direction) => rows.find((r) => r._id.kind === kind && r._id.account === account && r._id.direction === direction)?.total || 0;
        const [held] = await LedgerEntry.aggregate([{ $match: { account: WITHDRAWAL_ACCOUNT } }, { $group: { _id: null, net: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', { $multiply: ['$amountPaise', -1] }] } } } }]);
        return {
            refunds: rupees(get(KIND.REFUND, ACCOUNT.GATEWAY, 'credit') + get(KIND.REFUND, ACCOUNT.CUSTOMER_WALLET, 'credit')),
            cancellationFeesToDrivers: rupees(get(KIND.CANCEL_FEE, ACCOUNT.DRIVER, 'credit')),
            driverCancelFees: rupees(get(KIND.DRIVER_CANCEL, ACCOUNT.DRIVER, 'debit')),
            driverTopups: rupees(get(KIND.TOPUP, ACCOUNT.DRIVER, 'credit')),
            payoutsPaid: rupees(get(WITHDRAWAL_KIND.PAID, ACCOUNT.BANK, 'credit')),
            payoutsHeld: rupees(held?.net || 0),
        };
    };

    /** Zone / vehicle / rider-type breakdowns, in the keys the panel's cards read. */
    const breakdowns = async (query = {}) => {
        const filter = await rideFilter(query);
        const [zones, vehicles, types] = await Promise.all([group(filter, '$zoneId'), group(filter, '$vehicleTypeId'), group(filter, '$serviceType')]);
        const names = async (Model, ids) => new Map((await Model.find({ _id: { $in: ids.filter(Boolean) } }).select('name').lean()).map((d) => [String(d._id), d.name]));
        const [zn, vn] = await Promise.all([names(TaxiZone, zones.map((z) => z._id)), names(TaxiVehicle, vehicles.map((v) => v._id))]);
        const shape = (rows, label) => rows.map((g) => ({ key: String(g._id ?? 'none'), label: label(g._id), ...rowOf(g) }));
        return {
            zones: shape(zones, (id) => zn.get(String(id)) || 'No zone'),
            vehicles: shape(vehicles, (id) => vn.get(String(id)) || 'Unknown vehicle'),
            riderTypes: shape(types, (t) => (t ? String(t).replace(/_/g, ' ') : 'ride')),
        };
    };

    /** One page of settled rides, newest settlement first, with the people and place names. */
    const list = async (query = {}, { page = 1, limit = 10, phoneMasked = { user: false, driver: false } } = {}) => {
        const lim = Math.min(Math.max(Math.floor(Number(limit)) || 10, 1), 100);
        const pg = Math.min(Math.max(Math.floor(Number(page)) || 1, 1), 1_000_000);
        const filter = await rideFilter(query);
        const [rows, total] = await Promise.all([
            TaxiRide.find(filter).sort({ settledAt: -1, _id: -1 }).skip((pg - 1) * lim).limit(lim).select('request_id userId driverId zoneId vehicleTypeId serviceType paymentMethod settlement settledAt completedAt').lean(),
            TaxiRide.countDocuments(filter),
        ]);
        const [users, drivers, zones, vehicles] = await Promise.all([
            Customer.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean(),
            TaxiDriver.find({ _id: { $in: rows.map((r) => r.driverId).filter(Boolean) } }).select('name phone').lean(),
            TaxiZone.find({ _id: { $in: rows.map((r) => r.zoneId).filter(Boolean) } }).select('name').lean(),
            TaxiVehicle.find({ _id: { $in: rows.map((r) => r.vehicleTypeId).filter(Boolean) } }).select('name').lean(),
        ]);
        const by = (list) => new Map(list.map((d) => [String(d._id), d]));
        const [u, d, z, v] = [by(users), by(drivers), by(zones), by(vehicles)];
        const results = rows.map((r) => {
            const usr = u.get(String(r.userId)); const drv = d.get(String(r.driverId));
            return {
                id: String(r._id), requestId: r.request_id, completedAt: r.completedAt || r.settledAt, settledAt: r.settledAt,
                userName: usr?.name || '--', userPhone: phoneMasked.user ? maskPhone(usr?.phone) : (usr?.phone || ''), driverName: drv?.name || '--', driverPhone: phoneMasked.driver ? maskPhone(drv?.phone) : (drv?.phone || ''),
                zoneName: z.get(String(r.zoneId))?.name || '--', vehicleName: v.get(String(r.vehicleTypeId))?.name || '--', riderType: r.serviceType || 'ride', paymentMethod: r.settlement?.method === 'cash' ? 'cash' : 'online',
                grossFare: rupees(r.settlement.fare), adminCommission: rupees(r.settlement.commission), driverEarnings: rupees(r.settlement.earnings), platformNet: rupees(r.settlement.platform),
            };
        });
        return { results, total, page: pg, limit: lim };
    };

    /** Settled-fare per day for a chart (bounded to 92 days). */
    const daily = async (query = {}) => {
        const filter = await rideFilter(query);
        const rows = await TaxiRide.aggregate([
            { $match: filter }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$settledAt' } }, gross: { $sum: '$settlement.fare' }, commission: { $sum: '$settlement.commission' }, trips: { $sum: 1 } } },
            { $sort: { _id: -1 } }, { $limit: 92 },
        ]);
        return rows.reverse().map((r) => ({ date: r._id, trips: r.trips, grossFare: rupees(r.gross), adminCommission: rupees(r.commission) }));
    };

    return { summary, breakdowns, list, daily, ledgerTotals, rangeOf };
};
