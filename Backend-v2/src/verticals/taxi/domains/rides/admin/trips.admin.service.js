import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { can } from '../../../../../core/identity/permissions.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiRide } from '../ride.model.js';
import { adminView, DRIVER_CARD_FIELDS } from '../ride.views.js';

/**
 * The admin's trip lists and detail (Ride Requests, Trips, Ongoing). Reads only; cancelling and reassigning go through
 * the ride engine (`adminCancelRide`, `adminReassignRide`), which moves the ride, frees the driver and publishes the events.
 *
 * Every list is bounded (limit <= 100) and filtered in the database. The rows carry BOTH the full admin view and the flat
 * keys the panel pages read (requestId, userName, driverName, transportType, tripStatus, paymentOption, date).
 * Phones are masked unless the admin may read the people (`taxi_users` for passengers, `taxi_drivers` for drivers); the trip
 * PIN is never part of an admin view.
 */
export const LIVE = ['searching', 'accepted', 'ongoing'];
const STATUSES = ['searching', 'accepted', 'ongoing', 'completed', 'cancelled'];
/** Panel tab -> ride statuses. `upcoming` is the rides booked for later (status `scheduled`). */
const TABS = { all: null, completed: ['completed'], cancelled: ['cancelled'], ongoing: ['ongoing'], accepted: ['accepted'], searching: ['searching'], 'on trip': ['ongoing'], upcoming: ['scheduled'] };

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oid = (v, label) => { if (!/^[a-f\d]{24}$/i.test(String(v))) throw ApiError.badRequest(`Invalid ${label}`); return new mongoose.Types.ObjectId(String(v)); };
const date = (v, label) => { const d = new Date(String(v)); if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`Invalid ${label}`); return d; };

export const maskPhone = (p) => { const s = String(p || ''); return s.length <= 4 ? s : `${'*'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`; };

/** Applies the masking rules to an admin view (a copy). */
export const maskedFor = (admin, view) => {
  if (!view) return view;
  const out = { ...view };
  if (out.user && !can(admin, 'taxi_users', 'read')) out.user = { ...out.user, phone: maskPhone(out.user.phone) };
  if (out.driver && !can(admin, 'taxi_drivers', 'read')) out.driver = { ...out.driver, phone: maskPhone(out.driver.phone) };
  return out;
};

const TRIP_STATUS = { searching: 'SEARCHING', accepted: 'ACCEPTED', ongoing: 'ONGOING', completed: 'COMPLETED', cancelled: 'CANCELLED' };
export const flatRow = (v) => ({
  ...v, id: v.id, requestId: v.request_id, date: v.createdAt, userName: v.user?.name || '--', driverName: v.driver?.name || '',
  transportType: v.transport_type || 'taxi', tripStatus: TRIP_STATUS[v.status] || String(v.status || '').toUpperCase(), paymentOption: String(v.paymentMethod || 'cash').toUpperCase(),
});

export const createTripsAdmin = ({ engine, Ride = TaxiRide }) => {
  /** The Mongo filter for a list request (everything the panel can filter by), without the status part. */
  const baseFilter = async (q = {}) => {
    const filter = {};
    if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: date(q.from, 'from date') } : {}), ...(q.to ? { $lte: date(q.to, 'to date') } : {}) };
    if (q.paymentMethod) filter.paymentMethod = String(q.paymentMethod).toLowerCase();
    if (q.driverId) filter.driverId = oid(q.driverId, 'driver id');
    if (q.userId) filter.userId = oid(q.userId, 'passenger id');
    if (q.vehicleTypeId) filter.vehicleTypeId = oid(q.vehicleTypeId, 'vehicle type id');
    if (q.zoneId) filter.zoneId = oid(q.zoneId, 'zone id');
    const term = String(q.search || '').trim().slice(0, 60);
    if (term) {
      const re = new RegExp(esc(term), 'i');
      const [users, drivers] = await Promise.all([
        Customer.find({ $or: [{ name: re }, { phone: re }] }).select('_id').limit(50).lean(),
        TaxiDriver.find({ deletedAt: null, $or: [{ name: re }, { phone: re }] }).select('_id').limit(50).lean(),
      ]);
      // a parcel is also found by the sender's or the receiver's number or name
      filter.$or = [{ request_id: new RegExp(`^${esc(term)}`, 'i') }, { userId: { $in: users.map((u) => u._id) } }, { driverId: { $in: drivers.map((d) => d._id) } }, { 'parcel.senderMobile': re }, { 'parcel.receiverMobile': re }, { 'parcel.receiverName': re }, { 'parcel.senderName': re }];
    }
    return filter;
  };

  const statusesFor = ({ tab = 'all', status } = {}, only = null) => {
    let list = status ? [String(status).toLowerCase()] : TABS[String(tab || 'all').toLowerCase()] ?? null;
    if (status && !STATUSES.includes(list[0])) throw ApiError.badRequest('Unknown status');
    if (only) list = list ? list.filter((s) => only.includes(s)) : only;
    return list;
  };

  /** One page of rides + counts per status for the same filter (the panel cards). `only` limits the list to those statuses. */
  const list = async (q = {}, { only = null, kind = null } = {}) => {
    const limit = Math.min(Math.max(Number.parseInt(q.limit, 10) || 10, 1), 100);
    const page = Math.min(Math.max(Number.parseInt(q.page, 10) || 1, 1), 100_000);
    // the passenger lists show passenger rides only and the Deliveries list parcels only (a parcel is a ride with serviceType 'parcel')
    const base = { ...(await baseFilter(q)), ...(kind === 'parcel' ? { serviceType: 'parcel' } : kind === 'ride' ? { serviceType: { $ne: 'parcel' } } : {}) };
    const statuses = statusesFor(q, only);
    const filter = { ...base, ...(statuses ? { status: { $in: statuses } } : only ? { status: { $in: only } } : {}) };

    const [rows, total, grouped] = await Promise.all([
      statuses && !statuses.length ? [] : Ride.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).maxTimeMS(8000).lean(),
      statuses && !statuses.length ? 0 : Ride.countDocuments(filter).maxTimeMS(8000),
      Ride.aggregate([{ $match: { ...base, ...(only ? { status: { $in: only } } : {}) } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).option({ maxTimeMS: 8000 }),
    ]);
    const stats = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const g of grouped) if (g._id in stats) stats[g._id] = g.n;
    stats.all = Object.values(stats).reduce((a, b) => a + b, 0);

    const [users, drivers] = await Promise.all([
      Customer.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean(),
      TaxiDriver.find({ _id: { $in: rows.map((r) => r.driverId).filter(Boolean) } }).select(DRIVER_CARD_FIELDS).lean(),
    ]);
    const u = new Map(users.map((x) => [String(x._id), x])); const d = new Map(drivers.map((x) => [String(x._id), x]));
    const results = rows.map((r) => flatRow(adminView(r, { passenger: u.get(String(r.userId)), driver: d.get(String(r.driverId)) })));
    return { results, total, page, limit, stats };
  };

  const detail = (rideId) => engine.rides.getRideForAdmin(rideId);

  return { list, detail, baseFilter };
};
