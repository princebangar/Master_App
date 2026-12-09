import { fixTime, tooOld } from '../../../../core/tracking/locationRules.js';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { TaxiRide, TaxiCancellationDue, ACTIVE_STATUSES } from './ride.model.js';
import { moveRide, canMove, LIVE } from './ride.state.js';
import { computeWaitingCharge, money } from './fare.js';
import { distanceBetweenMeters, toLatLng } from './trip.js';
import { driverView } from './ride.views.js';
import { config } from '../../../../platform/config/env.js';

/**
 * The driver's side of a trip once a ride is theirs: arrive at pickup, start with the passenger's PIN, arrive at the
 * drop, complete; plus their location and their own rides.
 *
 * Money rules (ported from the old backend, which learned them the hard way):
 *   - NOTHING money-like is taken from the driver's app. Fare, baseFare, waiting, time, distance, additional charge in the
 *     request body are ignored: completing a Rs 118 ride with additionalCharge 500 once billed the rider Rs 918.
 *   - The final fare = the agreed fare frozen at booking + waiting measured here from the ride's own timestamps and the
 *     frozen rule + any admin-added extra + a cancellation fee the passenger still owed (added once) + the insurance
 *     premium (only on a ride that ran). It never reads the live fare rule.
 *   - The trip PIN is checked HERE; the driver's view of a ride does not carry it. 5 wrong tries lock the start.
 *   - Marking "arrived at pickup" needs the driver within 500 m of the pickup (the old backend moved the status anyway and
 *     only withheld the timestamp; here the move itself is refused, so a driver cannot start the waiting clock from home).
 */
export const ARRIVAL_RADIUS_METERS = 500;
export const MAX_OTP_ATTEMPTS = 5;
export const MAX_DELIVERY_OTP_ATTEMPTS = 5;
const MIN_LOCATION_INTERVAL_MS = 1000; // (fixTime / tooOld: core/tracking/locationRules.js)
const ZONE_RECHECK_METERS = 200;

const STATUS_ALIAS = { accepted: LIVE.ACCEPTED, arriving: LIVE.ARRIVING, started: LIVE.STARTED, ongoing: LIVE.STARTED, arrived: LIVE.ARRIVED, completed: LIVE.COMPLETED };

const sameCode = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

export const createLifecycle = ({ now = Date.now, events, dispatch, fare }) => {
    const at = () => new Date(now());

    const ownedRide = async (rideId, driverId) => {
        if (!mongoose.Types.ObjectId.isValid(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        if (!ride.driverId || String(ride.driverId) !== String(driverId)) throw ApiError.forbidden('This ride is not assigned to you.');
        return ride;
    };
    const viewFor = async (ride) => driverView(ride, ride.liveStatus === LIVE.SEARCHING ? null : await Customer.findById(ride.userId).select('name phone').lean());

    /** Recover the cancellation dues a passenger still owes: marks them recovered BY THIS RIDE (idempotent), returns the sum. */
    const takeDues = async (ride) => {
        await TaxiCancellationDue.updateMany({ userId: ride.userId, status: 'pending' }, { $set: { status: 'recovered', recoveredByRideId: ride._id } });
        const rows = await TaxiCancellationDue.find({ recoveredByRideId: ride._id }).select('amount').lean();
        return money(rows.reduce((sum, r) => sum + r.amount, 0));
    };
    const giveBackDues = (rideId) => TaxiCancellationDue.updateMany({ recoveredByRideId: rideId, status: 'recovered' }, { $set: { status: 'pending', recoveredByRideId: null } });

    /** The fare lines of a finished (or finishing) ride, from the frozen snapshot only. */
    const finalFare = (ride, { recoveredDue, waiting }) => {
        const snap = ride.fareSnapshot || {};
        // the fare agreed at booking (the price the passenger chose), plus whatever they added while the ride was still searching
        const agreed = money(snap.agreed_fare != null ? Number(snap.agreed_fare) + Math.max(0, Number(ride.fareBoost) || 0) : (ride.baseFare ?? ride.fare ?? 0));
        const insurance = money(snap.insurance?.premium || 0);
        const additional = money(Math.max(0, ride.additionalCharge || 0));
        return { baseFare: agreed, waitingChargeAmount: waiting, timeChargeAmount: 0, distanceChargeAmount: 0, recovered_cancellation_due: recoveredDue, insurance_fee: insurance, fare: money(agreed + waiting + additional + recoveredDue + insurance) };
    };
    const waitingOf = (ride, startedAt) => computeWaitingCharge({ arrivedAt: ride.arrivedAt, startedAt: startedAt || ride.startedAt, ratePerMinute: ride.fareSnapshot?.rule?.waiting_charge, freeMinutes: ride.fareSnapshot?.rule?.free_waiting_before });

    const publish = (before, moved) => {
        const base = { rideId: String(moved._id), userId: String(moved.userId), driverId: moved.driverId ? String(moved.driverId) : null };
        events.emit('ride.status', { ...base, from: before.liveStatus, to: moved.liveStatus, status: moved.status, liveStatus: moved.liveStatus, ride: moved });
        if (moved.liveStatus === LIVE.COMPLETED) events.emit('ride.completed', { ...base, fare: moved.fare, ride: moved });
    };

    const updateStatus = async ({ rideId, driverId, status, otp }) => {
        const target = STATUS_ALIAS[String(status || '').trim().toLowerCase()];
        if (!target) throw ApiError.badRequest('Unsupported ride status');
        const ride = await ownedRide(rideId, driverId);
        if (ride.liveStatus === target) return { ride: await viewFor(ride), replayed: true }; // a repeated tap (or duplicate completion) gets the first result
        if (!canMove(ride.liveStatus, target) || target === LIVE.ACCEPTED) throw ApiError.conflict(`Ride cannot move from ${ride.liveStatus} to ${target}`);

        const t = at();
        const where = { driverId };
        let set = {}; let takenDues = false;

        if (target === LIVE.ARRIVING) {
            const driver = await TaxiDriver.findById(driverId).select('location').lean();
            const here = toLatLng(driver?.location?.coordinates); const pickup = toLatLng(ride.pickupLocation?.coordinates);
            if (!here || !pickup || (here.lat === 0 && here.lng === 0) || distanceBetweenMeters(here, pickup) > ARRIVAL_RADIUS_METERS) throw ApiError.badRequest('You are not at the pickup location yet.');
            set = { arrivedAt: t };
        } else if (target === LIVE.STARTED) {
            if (!config.otp?.relaxedLimits && (ride.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) throw ApiError.tooMany('Too many wrong PIN attempts. Ask support to help you start this ride.');
            if (ride.otp) {
                if (!String(otp || '').trim()) throw ApiError.badRequest('OTP is required to start the ride');
                if (!sameCode(ride.otp, String(otp).trim())) {
                    await TaxiRide.updateOne({ _id: ride._id, liveStatus: { $in: [LIVE.ACCEPTED, LIVE.ARRIVING] } }, { $inc: { otpAttempts: 1 } });
                    throw ApiError.badRequest('Invalid OTP code');
                }
            }
            set = { startedAt: t, waitingChargeAmount: waitingOf(ride, t) };
        } else if (target === LIVE.ARRIVED || target === LIVE.COMPLETED) {
            // A parcel is handed over only against the DELIVERY code the sender shared with the receiver (checked here, never sent to the driver).
            if (target === LIVE.COMPLETED && ride.serviceType === 'parcel' && ride.deliveryOtp) {
                if (!config.otp?.relaxedLimits && (ride.deliveryOtpAttempts || 0) >= MAX_DELIVERY_OTP_ATTEMPTS) throw ApiError.tooMany('Too many wrong delivery codes. Ask support to help you complete this delivery.');
                if (!String(otp || '').trim()) throw ApiError.badRequest('Delivery code is required to complete the delivery');
                if (!sameCode(ride.deliveryOtp, String(otp).trim())) {
                    await TaxiRide.updateOne({ _id: ride._id, liveStatus: { $in: [LIVE.STARTED, LIVE.ARRIVED] } }, { $inc: { deliveryOtpAttempts: 1 } });
                    throw ApiError.badRequest('Invalid delivery code');
                }
            }
            const recoveredDue = ride.recovered_cancellation_due > 0 ? ride.recovered_cancellation_due : (takenDues = true, await takeDues(ride));
            set = { ...finalFare(ride, { recoveredDue, waiting: ride.waitingChargeAmount || waitingOf(ride) }), ...(target === LIVE.ARRIVED ? { destinationArrivedAt: t } : { completedAt: t, ...(ride.destinationArrivedAt ? {} : { destinationArrivedAt: t }) }) };
        }

        const moved = await moveRide({ rideId: ride._id, to: target, where, set, actor: { role: 'driver', id: driverId }, at: t });
        if (!moved) {
            if (takenDues) await giveBackDues(ride._id);
            const cur = await TaxiRide.findById(ride._id).lean();
            if (cur && String(cur.driverId) === String(driverId) && cur.liveStatus === target) return { ride: await viewFor(cur), replayed: true }; // lost a race to the same move
            throw ApiError.conflict(`Ride cannot move from ${cur?.liveStatus || ride.liveStatus} to ${target}`);
        }
        if (target === LIVE.COMPLETED) await dispatch.releaseDriver(driverId, ride._id);
        publish(ride, moved);
        return { ride: await viewFor(moved), replayed: false };
    };

    /**
     * The driver's position. Writes are throttled (one per second per driver, decided in the database). The zone is
     * re-detected only when the driver moved a fair distance, so a stream of pings does not hit the zone index each time.
     * While the driver is on a ride the ride keeps the last position and `ride.location` is published for the passenger.
     */
    /** A fix from the app's background location service. True while this driver still wants positions (online, or holding a job). */
    const backgroundLocation = async (driverId, { latitude, longitude, heading, accuracy, ageMs }) => {
        const d = await TaxiDriver.findOne({ _id: driverId, deletedAt: null }).select('approve status isOnline activeAssignments').lean();
        if (!d || !d.approve || d.status !== 'approved') return false;
        if (!d.isOnline && !(d.activeAssignments || []).some((a) => a.jobType === 'taxiRide')) return false;
        await updateLocation({ driverId, coordinates: { lat: latitude, lng: longitude }, heading: heading ?? null, accuracy: accuracy ?? null, ageMs });
        return true;
    };

    const updateLocation = async ({ driverId, coordinates, heading = null, accuracy = null, ageMs = 0 }) => {
        const p = toLatLng(coordinates);
        if (!p || (p.lat === 0 && p.lng === 0)) throw ApiError.badRequest('A valid location is required');
        if (tooOld(ageMs)) return { saved: false, throttled: false, stale: true };
        const t = fixTime(at(), ageMs); // when the fix was taken: an old one never passes as new, nor replaces a newer one
        const before = await TaxiDriver.findOneAndUpdate(
            { _id: driverId, deletedAt: null, $or: [{ lastLocationAt: null }, { lastLocationAt: { $lte: new Date(t.getTime() - MIN_LOCATION_INTERVAL_MS) } }] },
            { $set: { location: { type: 'Point', coordinates: [p.lng, p.lat] }, lastLocationAt: t, locationAccuracy: Number.isFinite(Number(accuracy)) && accuracy !== null && Number(accuracy) >= 0 ? Math.round(Number(accuracy)) : null } },
            { new: false, projection: 'location zoneId activeAssignments' },
        ).lean();
        if (!before) return { saved: false, throttled: true };
        const prev = toLatLng(before.location?.coordinates);
        if (!before.zoneId || !prev || distanceBetweenMeters(prev, p) >= ZONE_RECHECK_METERS) {
            const zone = await fare.zoneAt(p);
            await TaxiDriver.updateOne({ _id: driverId }, { $set: { zoneId: zone?._id || null } });
        }
        const rideId = (before.activeAssignments || []).find((a) => a.jobType === 'taxiRide')?.jobId;
        if (rideId) {
            const ride = await TaxiRide.findOneAndUpdate({ _id: rideId, driverId, status: { $in: ['accepted', 'ongoing'] } }, { $set: { lastDriverLocation: { type: 'Point', coordinates: [p.lng, p.lat] }, lastDriverLocationAt: t } }, { new: true, projection: 'userId' }).lean();
            if (ride) events.emit('ride.location', { rideId: String(rideId), userId: String(ride.userId), driverId: String(driverId), coordinates: [p.lng, p.lat], heading, at: t });
        }
        return { saved: true, throttled: false };
    };

    const getRideForDriver = async (rideId, driverId) => viewFor(await ownedRide(rideId, driverId));
    const activeRideForDriver = async (driverId) => {
        const ride = await TaxiRide.findOne({ driverId, status: { $in: ACTIVE_STATUSES.filter((s) => s !== 'searching') } }).sort({ updatedAt: -1 }).lean();
        return ride ? { ...(await viewFor(ride)), rideId: String(ride._id) } : null;
    };
    const listForDriver = async (driverId, { page = 1, limit = 20, category = 'all' } = {}) => {
        const cat = { ongoing: ['accepted', 'ongoing'], completed: ['completed'], cancelled: ['cancelled'] }[category];
        const filter = { driverId, ...(cat ? { status: { $in: cat } } : {}) };
        const [rows, total] = await Promise.all([TaxiRide.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), TaxiRide.countDocuments(filter)]);
        const users = new Map((await Customer.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean()).map((u) => [String(u._id), u]));
        return { results: rows.map((r) => driverView(r, users.get(String(r.userId)))), total, page, limit };
    };

    return { updateStatus, updateLocation, backgroundLocation, getRideForDriver, activeRideForDriver, listForDriver, takeDues, finalFare, viewFor };
};
