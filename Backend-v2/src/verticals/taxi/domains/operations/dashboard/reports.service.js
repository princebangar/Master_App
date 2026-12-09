import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiVehicle } from '../../catalog/models/vehicle.models.js';
import { TaxiZone } from '../../catalog/models/geo.models.js';
import { fromPaise } from '../../money/money.util.js';
import { maskPhone, escapeRegex } from '../../money/finance/finance.util.js';
import { istDateKey, mongoRange, reportRange } from './dashboard.time.js';
import { REPORT_ROW_CAP, batched } from './reports.util.js';

/**
 * The four Taxi reports behind the panel's Reports menu. `prepare(key, query, who)` validates everything and returns what the
 * writer needs (headers, a row count for the cap, an async row source); nothing is written until all of it has passed.
 *
 *   user          every customer (the same list as Passengers), with how many rides they requested / completed / cancelled
 *   driver        every driver who is not deleted, with their state, vehicle, zone and ride counts
 *   driver-duty   approved drivers: state now, last seen, and the rides they handled in the period. ONLINE HOURS ARE NOT RECORDED
 *                 anywhere (the data only holds whether a driver is online now and when they last sent a location), so there is
 *                 no hours column; inventing one would be a made-up number
 *   finance       rides with their money from the settlement record (fare, commission, driver earnings, platform net, insurance,
 *                 cancellation fee) and a TOTAL row. Completed rides are dated by when they completed, cancelled ones by when
 *                 they were requested. owner and fleet-finance reports do not exist (owners and fleets are not built yet)
 *
 * PRIVACY. Phone numbers (and a customer's or driver's email) are masked unless the admin can read `taxi_users` / `taxi_drivers`;
 * documents, ID numbers, tokens and wallet balances never appear. The finance report has no phone numbers at all.
 */
const rupees = (paise) => fromPaise(Math.round(paise || 0));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const REPORT_KEYS = Object.freeze(['user', 'driver', 'driver-duty', 'finance']);
export const UNAVAILABLE = Object.freeze({ owner: 'Owner reports are not available yet: owners and fleets are not built.', 'fleet-finance': 'Fleet finance reports are not available yet: owners and fleets are not built.' });

/** The report catalogue the panel can read (`/reports/options`). */
export const reportCatalogue = ({ cap = REPORT_ROW_CAP } = {}) => ({
    formats: ['csv', 'excel'], dateOptions: ['today', 'yesterday', 'this_week', 'this_month', 'this_year', 'range'], rowCap: cap, timezone: 'Asia/Kolkata',
    reports: [
        { key: 'user', label: 'User Report', available: true, filters: ['status', 'date_option'], needs: ['taxi_reports'] },
        { key: 'driver', label: 'Driver Report', available: true, filters: ['transport_type', 'vehicle_type', 'approval_status', 'date_option'], needs: ['taxi_reports'] },
        { key: 'driver-duty', label: 'Driver Duty Report', available: true, filters: ['service_location_id', 'driver_id', 'status', 'date_option'], needs: ['taxi_reports'], note: 'Online hours are not recorded: the report shows each driver\'s state now, when they were last seen, and the rides they handled.' },
        { key: 'finance', label: 'Finance Report', available: true, filters: ['transport_type', 'vehicle_type', 'status', 'payment_type', 'date_option'], needs: ['taxi_reports', 'taxi_finance'] },
        { key: 'owner', label: 'Owner Report', available: false, reason: UNAVAILABLE.owner },
        { key: 'fleet-finance', label: 'Fleet Finance Report', available: false, reason: UNAVAILABLE['fleet-finance'] },
    ],
});

const tooMany = (n, cap) => new ApiError(413, `This report has ${n} rows and the limit is ${cap}. Narrow the date range or the filters.`);

export const createReports = ({ now = Date.now, cap = REPORT_ROW_CAP } = {}) => {
    const stamp = () => istDateKey(now());

    /** Ride counts per id (passenger or driver) in one grouped query for a whole batch: no query per row. */
    const rideStats = async (field, ids, match = {}) => {
        const rows = await TaxiRide.aggregate([
            { $match: { [field]: { $in: ids }, ...match } },
            { $group: { _id: `$${field}`, total: { $sum: 1 }, completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } }, ongoing: { $sum: { $cond: [{ $in: ['$status', ['accepted', 'ongoing']] }, 1, 0] } }, last: { $max: '$createdAt' } } },
        ]);
        return new Map(rows.map((r) => [String(r._id), r]));
    };
    const namesOf = async (Model, ids) => new Map((await Model.find({ _id: { $in: ids.filter(Boolean) } }).select('name').lean()).map((d) => [String(d._id), d.name]));

    /** A vehicle-type NAME (the panel's select sends names) as the ids it stands for. */
    const vehicleIds = async (name) => (name ? (await TaxiVehicle.find({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') }).select('_id').lean()).map((v) => v._id) : null);
    /** The panel's transport_type: bike = two-wheelers, taxi = everything else, both / all / empty = no limit. */
    const transportFilter = (t, cls) => {
        if (t === 'bike') return cls ? { $or: [{ [cls]: 'two_wheeler' }, { vehicleIconType: 'bike' }] } : { vehicleIconType: 'bike' };
        if (t === 'taxi') return cls ? { [cls]: { $ne: 'two_wheeler' }, vehicleIconType: { $ne: 'bike' } } : { vehicleIconType: { $ne: 'bike' } };
        return null;
    };

    // ------------------------------------------------------------------------------------------------ user
    const user = async (q, who) => {
        const range = reportRange(q, now());
        const filter = { deletedAt: null, ...(range ? { createdAt: mongoRange(range) } : {}) };
        if (q.status === 'active') Object.assign(filter, { isActive: { $ne: false }, active: { $ne: false } });
        else if (q.status === 'inactive') filter.$and = [{ $or: [{ isActive: false }, { active: false }] }];
        const count = await Customer.countDocuments(filter);
        if (count > cap) throw tooMany(count, cap);
        return {
            filename: `user_report_${stamp()}`, count, notes: [],
            headers: ['User ID', 'Name', 'Phone', 'Email', 'Status', 'Registered (IST)', 'Rides requested', 'Completed', 'Cancelled', 'Last ride (IST)'],
            rows: async function* rows() {
                for await (const docs of batched(Customer.find(filter).sort({ createdAt: 1, _id: 1 }).select('name phone email isActive active createdAt').lean().cursor({ batchSize: 500 }))) {
                    const stats = await rideStats('userId', docs.map((d) => d._id));
                    for (const c of docs) {
                        const s = stats.get(String(c._id));
                        yield [String(c._id), c.name || '', who.users ? c.phone || '' : maskPhone(c.phone), who.users ? c.email || '' : '', c.isActive === false || c.active === false ? 'Inactive' : 'Active', c.createdAt, s?.total || 0, s?.completed || 0, s?.cancelled || 0, s?.last || ''];
                    }
                }
            },
        };
    };

    // ------------------------------------------------------------------------------------------------ driver
    const approvalFilter = (v) => ({
        approved: { status: 'approved', approve: { $ne: false } },
        pending: { $or: [{ status: 'pending' }, { status: 'approved', approve: false }] },
        disapproved: { status: { $in: ['rejected', 'disapproved', 'inactive'] } },
        rejected: { status: { $in: ['rejected', 'disapproved', 'inactive'] } },
        suspended: { status: 'suspended' },
    }[v] || null);

    const driver = async (q, who) => {
        const range = reportRange(q, now());
        const and = [{ deletedAt: null }];
        if (range) and.push({ createdAt: mongoRange(range) });
        const a = approvalFilter(q.approval_status); if (a) and.push(a);
        const t = transportFilter(q.transport_type, 'driverClass'); if (t) and.push(t);
        if (q.vehicle_type) { const ids = await vehicleIds(q.vehicle_type); and.push({ $or: [{ vehicleTypeId: { $in: ids } }, { vehicleType: new RegExp(`^${escapeRegex(q.vehicle_type)}$`, 'i') }] }); }
        const filter = { $and: and };
        const count = await TaxiDriver.countDocuments(filter);
        if (count > cap) throw tooMany(count, cap);
        const [vehicles, zones] = await Promise.all([TaxiVehicle.find({}).select('name').lean(), TaxiZone.find({}).select('name').lean()]);
        const vName = new Map(vehicles.map((v) => [String(v._id), v.name])); const zName = new Map(zones.map((z) => [String(z._id), z.name]));
        return {
            filename: `driver_report_${stamp()}`, count, notes: [],
            headers: ['Driver ID', 'Name', 'Phone', 'Email', 'Status', 'Vehicle type', 'Vehicle number', 'Zone', 'Online now', 'Rating', 'Rides accepted', 'Completed', 'Cancelled', 'Joined (IST)'],
            rows: async function* rows() {
                for await (const docs of batched(TaxiDriver.find(filter).sort({ createdAt: 1, _id: 1 }).select('name phone email status approve vehicleTypeId vehicleType vehicleNumber zoneId isOnline rating createdAt').lean().cursor({ batchSize: 500 }))) {
                    const stats = await rideStats('driverId', docs.map((d) => d._id));
                    for (const d of docs) {
                        const s = stats.get(String(d._id));
                        const state = d.status === 'approved' && d.approve === false ? 'pending' : (d.status === 'inactive' || d.status === 'disapproved' ? 'rejected' : d.status || 'pending');
                        yield [String(d._id), d.name || '', who.drivers ? d.phone || '' : maskPhone(d.phone), who.drivers ? d.email || '' : '', state, vName.get(String(d.vehicleTypeId)) || d.vehicleType || '', d.vehicleNumber || '', zName.get(String(d.zoneId)) || '', d.isOnline ? 'Yes' : 'No', d.rating || 0, s?.total || 0, s?.completed || 0, s?.cancelled || 0, d.createdAt];
                    }
                }
            },
        };
    };

    // ------------------------------------------------------------------------------------------------ driver duty
    const driverDuty = async (q, who) => {
        const range = reportRange(q, now());
        const filter = { deletedAt: null, status: 'approved', approve: { $ne: false } };
        if (q.driver_id) { if (!isId(q.driver_id)) throw ApiError.badRequest('Invalid driver'); filter._id = oid(q.driver_id); }
        if (q.service_location_id) { if (!isId(q.service_location_id)) throw ApiError.badRequest('Invalid service location'); filter.service_location_id = oid(q.service_location_id); }
        const rideMatch = { ...(range ? { createdAt: mongoRange(range) } : {}), ...(q.status ? { status: q.status } : {}) };
        const count = await TaxiDriver.countDocuments(filter);
        if (count > cap) throw tooMany(count, cap);
        return {
            filename: `driver_duty_report_${stamp()}`, count,
            notes: ['Online hours are not recorded, so this report has no duty-hours column. It shows each driver\'s state now, when they were last seen, and the rides they handled in the period.'],
            headers: ['Driver ID', 'Name', 'Phone', 'State now', 'Last seen (IST)', 'Rides in period', 'Completed', 'Cancelled', 'Ongoing'],
            rows: async function* rows() {
                for await (const docs of batched(TaxiDriver.find(filter).sort({ name: 1, _id: 1 }).select('name phone isOnline isOnRide activeAssignments lastLocationAt').lean().cursor({ batchSize: 500 }))) {
                    const stats = await rideStats('driverId', docs.map((d) => d._id), rideMatch);
                    for (const d of docs) {
                        const s = stats.get(String(d._id));
                        const busy = d.isOnRide || (d.activeAssignments || []).length > 0;
                        yield [String(d._id), d.name || '', who.drivers ? d.phone || '' : maskPhone(d.phone), busy ? 'On a ride' : (d.isOnline ? 'Online' : 'Offline'), d.lastLocationAt || '', s?.total || 0, s?.completed || 0, s?.cancelled || 0, s?.ongoing || 0];
                    }
                }
            },
        };
    };

    // ------------------------------------------------------------------------------------------------ finance
    const finance = async (q) => {
        const range = reportRange(q, now());
        const status = q.status === 'cancelled' ? 'cancelled' : 'completed';
        const dateField = status === 'completed' ? 'completedAt' : 'createdAt';
        const and = [{ status }];
        if (range) and.push({ [dateField]: mongoRange(range) });
        if (q.payment_type === 'cash' || q.payment_type === 'online') and.push({ paymentMethod: q.payment_type });
        // The finance page's dropdown lists the platform's transport types (taxi, delivery, pooling, both); a ride carries its own. Rides saved before the field existed are taxi.
        const tt = String(q.transport_type || '');
        if (tt === 'taxi') and.push({ transport_type: { $in: ['taxi', null] } });
        else if (tt === 'delivery' || tt === 'pooling') and.push({ transport_type: tt });
        else { const t = transportFilter(tt, null); if (t) and.push(t); } // bike
        if (q.vehicle_type) and.push({ vehicleTypeId: { $in: await vehicleIds(q.vehicle_type) } });
        const filter = { $and: and };
        const count = await TaxiRide.countDocuments(filter);
        if (count > cap) throw tooMany(count, cap);
        const [vehicles, zones] = await Promise.all([TaxiVehicle.find({}).select('name').lean(), TaxiZone.find({}).select('name').lean()]);
        const vName = new Map(vehicles.map((v) => [String(v._id), v.name])); const zName = new Map(zones.map((z) => [String(z._id), z.name]));
        const done = status === 'completed';
        return {
            filename: `finance_report_${stamp()}`, count, notes: [],
            headers: ['Request ID', 'Date (IST)', 'Status', 'Passenger', 'Driver', 'Vehicle type', 'Zone', 'Payment', 'Fare (Rs)', 'Commission (Rs)', 'Driver earnings (Rs)', 'Platform net (Rs)', 'Insurance (Rs)', 'Cancellation fee (Rs)', 'Settled'],
            rows: async function* rows() {
                const tot = { fare: 0, commission: 0, earnings: 0, platform: 0, insurance: 0, fee: 0 }; // paise: summed as integers, shown once
                for await (const docs of batched(TaxiRide.find(filter).sort({ [dateField]: 1, _id: 1 }).select('request_id userId driverId vehicleTypeId zoneId paymentMethod status fare completedAt createdAt settlement settledAt cancellation_charge').lean().cursor({ batchSize: 500 }))) {
                    const [users, drivers] = await Promise.all([namesOf(Customer, docs.map((d) => d.userId)), namesOf(TaxiDriver, docs.map((d) => d.driverId))]);
                    for (const r of docs) {
                        const s = r.settlement;
                        // cancelled ride: the fee charged on it; completed ride: an earlier cancellation fee recovered out of this fare (part of platform net)
                        const feePaise = done ? (s?.recovered || 0) : Math.round((r.cancellation_charge || 0) * 100);
                        if (s) { tot.fare += s.fare; tot.commission += s.commission; tot.earnings += s.earnings; tot.platform += s.platform; tot.insurance += s.insurance || 0; }
                        tot.fee += feePaise;
                        yield [r.request_id, r[dateField], status, users.get(String(r.userId)) || '', drivers.get(String(r.driverId)) || '', vName.get(String(r.vehicleTypeId)) || '', zName.get(String(r.zoneId)) || '', r.paymentMethod || '',
                            s ? rupees(s.fare) : (done ? r.fare || 0 : ''), s ? rupees(s.commission) : '', s ? rupees(s.earnings) : '', s ? rupees(s.platform) : '', s ? rupees(s.insurance || 0) : '', done && !s ? '' : rupees(feePaise), s ? 'Yes' : (done ? 'No' : '')];
                    }
                }
                yield ['TOTAL', '', '', '', '', '', '', '', rupees(tot.fare), rupees(tot.commission), rupees(tot.earnings), rupees(tot.platform), rupees(tot.insurance), rupees(tot.fee), ''];
            },
        };
    };

    const builders = { user, driver, 'driver-duty': driverDuty, finance };
    /** Validate and plan one report; throws a 400/413 before anything is written. */
    const prepare = (key, query, who) => builders[key](query, who);
    return { prepare, catalogue: () => reportCatalogue({ cap }), cap };
};
