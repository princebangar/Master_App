import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { TaxiRide, TaxiRideOffer } from './ride.model.js';
import { moveRide, explainRefusal, LIVE } from './ride.state.js';
import { distanceBetweenMeters, toLatLng } from './trip.js';

/**
 * Finding a driver, in the database (never in memory: a restart loses nothing).
 *
 *   dispatchRide(rideId)   one ROUND: offer the ride to the nearest eligible drivers (one, or up to five in broadcast mode)
 *                          inside a radius that grows 0.5x per round up to 3x the configured one. The round number is
 *                          claimed with a conditional update, so two workers never run the same round.
 *   sweep()                the recurring job (every few seconds): expire offers, start the next round for rides that
 *                          have no live offer, end searches that ran out of time (`no_driver_available`), and release
 *                          rides stuck accepted for hours.
 *   acceptRide / rejectRide    the driver's answer. ACCEPT RACE: the ride is claimed by ONE conditional update (status
 *                          searching AND no driver yet), after the driver is claimed by another; the loser is told 409
 *                          and its claims are undone, so exactly one of N simultaneous accepts wins.
 *   driverCancelRide       before the trip starts: the ride goes back to searching and is dispatched again.
 *
 * Eligible driver: approved, online, not on a ride, with a fresh location (default 2 minutes) inside the pickup zone,
 * a matching vehicle type, taxi work mode, and `canGoOnline` true (documents, vehicle). Nearest first; drivers never
 * offered this ride come before drivers whose earlier offer merely expired; a driver who rejected is never offered it again.
 */
const BROADCAST_FANOUT = 5;
const CANDIDATE_POOL = 40;
export const LOCATION_FRESH_MS = 90_000; // a driver's position older than this is not trusted (the driver app sends one at least every 30 s while online)
export const GPS_UNUSABLE_M = 500; // a position this vague (a cell tower, not a GPS fix) says nothing about where the driver is: never used
export const ROUND_RETRY_MS = 2_000; // the least time between two rounds of one search (the sweep runs every 2 s)
export const SEARCH_HARD_CAP_MS = 30 * 60_000; // an unmatched search never lives longer than the old backend's 30 minutes
export const STALE_ACCEPTED_MS = 2 * 3600_000;
// Scheduled rides: how far ahead a pickup may be booked, how many a passenger may hold, when the search starts (before the pickup time), and how long
// after the pickup time a ride that could not start (its passenger was on another ride) is kept before it is given up.
export const SCHEDULE_MIN_LEAD_MS = 30 * 60_000;
export const SCHEDULE_MAX_AHEAD_MS = 7 * 24 * 3600_000;
export const SCHEDULE_MAX_PER_USER = 5;
export const SCHEDULE_RELEASE_LEAD_MS = 10 * 60_000;
export const SCHEDULE_GIVE_UP_MS = 20 * 60_000;

/**
 * How far from the pickup a search looks, `elapsedMs` after it began: it starts at `initialKm` and grows evenly to `maxKm` over `expandMs` (0 = the whole radius
 * at once). The nearest eligible driver is always asked first (the database orders by distance), so growing the radius never puts a far driver ahead of a near
 * one: a driver 2 km away is asked long before the search ever reaches 15 km.
 */
export const radiusAt = (elapsedMs, { initialKm, maxKm, expandMs }) => {
    const max = Math.max(initialKm, maxKm);
    if (!(expandMs > 0)) return max;
    const f = Math.min(1, Math.max(0, elapsedMs / expandMs));
    return Math.round((initialKm + (max - initialKm) * f) * 10) / 10;
};

// When Google gives no road time for a driver, his time is estimated from the straight line: x1.4 for roads, 25 km/h in the city (what the passenger map uses too).
const estimatedEtaSeconds = (straightMeters) => (straightMeters * 1.4) / (25_000 / 3600);

export const createDispatch = ({ now = Date.now, events, settings, canGoOnline, eta = null, log = logger, freshMs = LOCATION_FRESH_MS }) => {
    const at = () => new Date(now());

    /** Free a driver: off the ride, and not busy if nothing else is assigned. */
    const releaseDriver = async (driverId, rideId) => {
        if (!driverId) return;
        await TaxiDriver.updateOne({ _id: driverId }, { $pull: { activeAssignments: { jobId: rideId } } });
        await TaxiDriver.updateOne({ _id: driverId, 'activeAssignments.0': { $exists: false } }, { $set: { isOnRide: false } });
    };

    const closeOffers = async (rideId, reason, { exceptDriverId = null } = {}) => {
        const open = await TaxiRideOffer.find({ rideId, status: 'offered', ...(exceptDriverId ? { driverId: { $ne: exceptDriverId } } : {}) }).select('driverId').lean();
        if (!open.length) return [];
        await TaxiRideOffer.updateMany({ _id: { $in: open.map((o) => o._id) }, status: 'offered' }, { $set: { status: 'closed', respondedAt: at() } });
        const driverIds = open.map((o) => String(o.driverId));
        events.emit('ride.offer_closed', { rideId: String(rideId), driverIds, reason });
        return driverIds;
    };

    /** `crossZone` (the admin's switch, on by default): the driver's own zone does not matter, only the distance from the pickup. Off: same zone only, as before. */
    const eligibleFilter = (ride, { crossZone = true } = {}) => {
        const vehicleIds = (ride.vehicleTypeIds?.length ? ride.vehicleTypeIds : [ride.vehicleTypeId]).filter(Boolean);
        return {
            deletedAt: null, approve: true, status: 'approved', isOnline: true, isOnRide: { $ne: true }, 'activeAssignments.0': { $exists: false },
            // a parcel goes to drivers who carry parcels (and have not limited themselves to taxi work); an outstation trip to drivers who switched Outstation on; a passenger ride to taxi drivers
            ...(ride.serviceType === 'parcel' ? { serviceCapabilities: 'parcel', workMode: { $in: ['all', 'delivery'] } }
                : ride.serviceType === 'outstation' ? { serviceCapabilities: 'outstation', workMode: { $in: ['all', 'taxi'] } }
                    : { serviceCapabilities: 'taxi', workMode: { $in: ['all', 'taxi'] } }),
            lastLocationAt: { $gte: new Date(now() - freshMs) },
            $or: [{ locationAccuracy: null }, { locationAccuracy: { $lte: GPS_UNUSABLE_M } }], // not known (an older app) counts as good
            ...(ride.zoneId && !crossZone ? { zoneId: ride.zoneId } : {}),
            ...(vehicleIds.length ? { vehicleTypeId: { $in: vehicleIds } } : {}),
        };
    };

    const nearbyDrivers = (ride, radiusKm, limit = CANDIDATE_POOL, opts = {}) => TaxiDriver.find({
        ...eligibleFilter(ride, opts),
        location: { $near: { $geometry: { type: 'Point', coordinates: ride.pickupLocation.coordinates }, $maxDistance: radiusKm * 1000 } },
    }).select('_id name vehicleNumber vehicleTypeId location locationAccuracy documents status approve vehicleMake driverClass').limit(limit).lean();

    /** Nearest first by the database's own ordering; the distance is recomputed here for the offer card. */
    const distanceTo = (ride, driver) => {
        const a = toLatLng(driver.location?.coordinates); const b = toLatLng(ride.pickupLocation.coordinates);
        return a && b ? distanceBetweenMeters(a, b) : 0;
    };

    const dispatchRide = async (rideId) => {
        const ride = await TaxiRide.findById(rideId).lean();
        if (!ride || ride.liveStatus !== LIVE.SEARCHING) return { offered: 0, reason: 'not_searching' };
        const cfg = await settings.transportRide();
        const round = (ride.dispatch?.round || 0) + 1;
        const startedAt = ride.dispatch?.searchStartedAt || ride.createdAt || at();
        const radiusKm = radiusAt(now() - new Date(startedAt).getTime(), { initialKm: cfg.searchRadiusKm, maxKm: cfg.maxRadiusKm ?? cfg.searchRadiusKm, expandMs: (cfg.expandSeconds ?? 0) * 1000 });
        const claimed = await TaxiRide.findOneAndUpdate(
            { _id: ride._id, status: 'searching', 'dispatch.round': ride.dispatch?.round || 0 },
            { $set: { 'dispatch.round': round, 'dispatch.lastRoundAt': at(), 'dispatch.radiusKm': radiusKm, 'dispatch.mode': cfg.dispatchMode } },
            { new: true },
        ).lean();
        if (!claimed) return { offered: 0, reason: 'round_taken' };

        const prior = await TaxiRideOffer.find({ rideId: ride._id }).select('driverId status').lean();
        const blocked = new Set(prior.filter((o) => ['rejected', 'accepted', 'offered'].includes(o.status)).map((o) => String(o.driverId)));
        const expiredBefore = new Set(prior.filter((o) => o.status === 'expired').map((o) => String(o.driverId)));
        const pool = (await nearbyDrivers(claimed, radiusKm, CANDIDATE_POOL, { crossZone: cfg.crossZone })).filter((d) => !blocked.has(String(d._id)));
        // A vague GPS fix (worse than the admin's limit) is asked only after the drivers with a good one; one whose offer lapsed before after those who were never asked.
        const vague = (d) => (cfg.maxGpsAccuracyM > 0 && Number(d.locationAccuracy) > cfg.maxGpsAccuracyM ? 1 : 0);
        const missed = (d) => (expiredBefore.has(String(d._id)) ? 1 : 0);
        pool.sort((a, b) => (vague(a) - vague(b)) || (missed(a) - missed(b))); // stable: nearest-first within each group

        // Among the nearest few, the driver who can REACH the pickup soonest by road goes first (a river or a one-way loop can make 500 m slower than 900 m).
        // The group rule above still comes first (a vague fix or an earlier miss waits behind good drivers); drivers past the first few keep the straight-line
        // order. No key, a timeout or any Google error means no road times: nothing changes and the booking is never held up.
        const etaOf = new Map();
        if (eta && cfg.etaSort && pool.length > 1) {
            const head = pool.slice(0, Math.max(1, cfg.etaCandidates || 6));
            const [pLng, pLat] = claimed.pickupLocation.coordinates;
            try {
                const secs = await eta.etaSeconds(head.map((d) => ({ lat: d.location.coordinates[1], lng: d.location.coordinates[0] })), { lat: pLat, lng: pLng });
                head.forEach((d, i) => { if (Number.isFinite(secs?.[i])) etaOf.set(String(d._id), secs[i]); });
            } catch (err) { log.warn(`dispatch: road times unavailable for ${ride._id}: ${err?.message}`); }
            if (etaOf.size) {
                const est = (d) => etaOf.get(String(d._id)) ?? estimatedEtaSeconds(distanceTo(claimed, d));
                head.sort((a, b) => (vague(a) - vague(b)) || (missed(a) - missed(b)) || (est(a) - est(b)));
                pool.splice(0, head.length, ...head);
            }
        }

        // one by one: 1 driver; broadcast: 5; smart batch: the admin's batch size (the nearest first). The next batch goes out only when this one has let the ride go.
        const want = cfg.dispatchMode === 'broadcast' ? BROADCAST_FANOUT : cfg.dispatchMode === 'batch' ? cfg.batchSize : 1;
        const chosen = [];
        for (const d of pool) {
            if (chosen.length >= want) break;
            if (await canGoOnline(d)) continue; // a reason string means "not allowed online": skip
            chosen.push(d);
        }
        if (!chosen.length) return { offered: 0, reason: 'no_candidates', round, radiusKm };

        const offeredAt = at();
        const expiresAt = new Date(offeredAt.getTime() + cfg.driverAcceptSeconds * 1000);
        const rows = chosen.map((d) => ({ rideId: ride._id, driverId: d._id, round, status: 'offered', offeredAt, expiresAt, distanceMeters: distanceTo(claimed, d), etaSeconds: etaOf.get(String(d._id)) ?? null }));
        const created = await TaxiRideOffer.insertMany(rows); // the round was claimed above, so (ride, driver, round) cannot repeat
        events.emit('ride.offered', { rideId: String(ride._id), round, offers: created.map((o) => ({ driverId: String(o.driverId), offerId: String(o._id), expiresAt: o.expiresAt })), ride: claimed });
        return { offered: created.length, round, radiusKm };
    };

    const closeUnmatched = async (ride) => {
        const moved = await moveRide({ rideId: ride._id, to: LIVE.CANCELLED, from: [LIVE.SEARCHING], set: { cancelled_by: 'system', cancellation_reason: 'no_driver_available', cancellation_time: at(), cancellation_status: 'no_charge' }, reason: 'no_driver_available', at: at() });
        if (!moved) return null;
        const driverIds = await closeOffers(ride._id, 'unmatched');
        events.emit('ride.no_driver', { rideId: String(ride._id), userId: String(moved.userId), ride: moved });
        events.emit('ride.status', { rideId: String(ride._id), userId: String(moved.userId), driverId: null, from: LIVE.SEARCHING, to: LIVE.CANCELLED, status: moved.status, liveStatus: moved.liveStatus, ride: moved });
        events.emit('ride.cancelled', { rideId: String(ride._id), userId: String(moved.userId), driverId: null, by: 'system', reason: 'no_driver_available', fee: 0, ride: moved });
        return { ride: moved, driverIds };
    };

    /**
     * Start the search for the scheduled rides whose time is near. The ride moves scheduled -> searching and takes the passenger's one live-ride
     * slot; if the passenger is on another ride right then the slot is taken (unique key) and the ride waits for the next sweep, and is given up
     * (cancelled by the system, with a notification) once its time is well past.
     */
    const releaseDueScheduled = async () => {
        const t = at();
        const due = await TaxiRide.find({ liveStatus: LIVE.SCHEDULED, scheduledFor: { $lte: new Date(t.getTime() + SCHEDULE_RELEASE_LEAD_MS) } }).select('_id userId scheduledFor').sort({ scheduledFor: 1 }).limit(100).lean();
        let released = 0;
        for (const r of due) {
            try {
                const cfg = await settings.transportRide();
                const maxMs = Math.min(cfg.maxSearchSeconds * 1000, SEARCH_HARD_CAP_MS);
                const moved = await moveRide({
                    rideId: r._id, to: LIVE.SEARCHING, from: [LIVE.SCHEDULED],
                    set: { activeKey: String(r.userId), dispatch: { round: 0, lastRoundAt: t, searchStartedAt: t, searchExpiresAt: new Date(t.getTime() + maxMs), mode: cfg.dispatchMode, radiusKm: cfg.searchRadiusKm } },
                    actor: { role: 'system', id: null }, reason: 'scheduled time near', at: t,
                });
                if (!moved) continue;
                released += 1;
                events.emit('ride.released', { rideId: String(moved._id), userId: String(moved.userId), ride: moved });
                events.emit('ride.requested', { rideId: String(moved._id), userId: String(moved.userId), ride: moved });
                await dispatchRide(moved._id).catch((err) => log.warn(`first dispatch failed for scheduled ride ${moved._id}: ${err?.message}`));
            } catch (err) {
                if (err?.code !== 11000) { log.warn(`releasing scheduled ride ${r._id} failed: ${err?.message}`); continue; }
                // the passenger is on another ride right now: try again next sweep, give up when the time is well past
                if (new Date(r.scheduledFor).getTime() + SCHEDULE_GIVE_UP_MS <= t.getTime()) {
                    const gone = await moveRide({ rideId: r._id, to: LIVE.CANCELLED, from: [LIVE.SCHEDULED], set: { cancelled_by: 'system', cancellation_reason: 'scheduled_ride_missed', cancellation_time: t, cancellation_status: 'no_charge' }, actor: { role: 'system', id: null }, reason: 'scheduled_ride_missed', at: t });
                    if (gone) events.emit('ride.cancelled', { rideId: String(gone._id), userId: String(gone.userId), driverId: null, by: 'system', reason: 'scheduled_ride_missed', fee: 0, ride: gone });
                }
            }
        }
        return released;
    };

    const sweep = async () => {
        const t = at();
        const summary = { expiredOffers: 0, nextRounds: 0, unmatched: 0, staleReleased: 0, scheduledReleased: 0 };
        summary.scheduledReleased = await releaseDueScheduled();

        const stale = await TaxiRideOffer.find({ status: 'offered', expiresAt: { $lte: t } }).select('rideId driverId').lean();
        if (stale.length) {
            const r = await TaxiRideOffer.updateMany({ _id: { $in: stale.map((o) => o._id) }, status: 'offered' }, { $set: { status: 'expired', respondedAt: t } });
            summary.expiredOffers = r.modifiedCount;
            const byRide = new Map();
            for (const o of stale) byRide.set(String(o.rideId), [...(byRide.get(String(o.rideId)) || []), String(o.driverId)]);
            for (const [rideId, driverIds] of byRide) events.emit('ride.offer_closed', { rideId, driverIds, reason: 'expired' });
        }

        const overdue = await TaxiRide.find({ status: 'searching', 'dispatch.searchExpiresAt': { $lte: t } }).select('_id userId').limit(200).lean();
        for (const ride of overdue) { if (await closeUnmatched(ride)) summary.unmatched += 1; }

        const waiting = await TaxiRide.find({ status: 'searching', 'dispatch.searchExpiresAt': { $gt: t }, 'dispatch.lastRoundAt': { $lte: new Date(t.getTime() - ROUND_RETRY_MS) } }).select('_id').limit(200).lean();
        for (const ride of waiting) {
            if (await TaxiRideOffer.exists({ rideId: ride._id, status: 'offered', expiresAt: { $gt: t } })) continue;
            try { const r = await dispatchRide(ride._id); if (r.reason !== 'round_taken') summary.nextRounds += 1; } catch (err) { log.warn(`dispatch round failed for ${ride._id}: ${err?.message}`); }
        }

        const stuck = await TaxiRide.find({ status: 'accepted', acceptedAt: { $lte: new Date(t.getTime() - STALE_ACCEPTED_MS) } }).select('_id userId driverId').limit(100).lean();
        for (const ride of stuck) {
            const moved = await moveRide({ rideId: ride._id, to: LIVE.CANCELLED, from: [LIVE.ACCEPTED, LIVE.ARRIVING], set: { cancelled_by: 'system', cancellation_reason: 'stale_accepted_ride', cancellation_time: t, cancellation_status: 'no_charge' }, reason: 'stale_accepted_ride', at: t });
            if (!moved) continue;
            await releaseDriver(moved.driverId, moved._id);
            summary.staleReleased += 1;
            events.emit('ride.status', { rideId: String(moved._id), userId: String(moved.userId), driverId: String(moved.driverId), from: LIVE.ACCEPTED, to: LIVE.CANCELLED, status: moved.status, liveStatus: moved.liveStatus, ride: moved });
            events.emit('ride.cancelled', { rideId: String(moved._id), userId: String(moved.userId), driverId: String(moved.driverId), by: 'system', reason: 'stale_accepted_ride', fee: 0, ride: moved });
        }
        return summary;
    };

    const loadDriverForAccept = async (driverId) => {
        const d = await TaxiDriver.findOne({ _id: driverId, deletedAt: null }).lean();
        if (!d) throw ApiError.notFound('Driver not found');
        const reason = await canGoOnline(d);
        if (reason) throw ApiError.forbidden(reason);
        if (!d.isOnline) throw ApiError.conflict('Go online to accept rides.');
        if (d.isOnRide || d.activeAssignments?.length) throw ApiError.conflict('You are already on a ride.');
        return d;
    };

    const acceptRide = async ({ rideId, driverId }) => {
        const existing = await TaxiRide.findById(rideId).lean();
        if (!existing) throw ApiError.notFound('Ride not found');
        // The winner asking again gets the same answer.
        if (existing.driverId && String(existing.driverId) === String(driverId) && existing.liveStatus !== LIVE.CANCELLED) return { ride: existing, replayed: true };
        if (existing.liveStatus !== LIVE.SEARCHING) throw ApiError.conflict('This ride is no longer available.');

        const driver = await loadDriverForAccept(driverId);
        const vehicleIds = (existing.vehicleTypeIds?.length ? existing.vehicleTypeIds : [existing.vehicleTypeId]).filter(Boolean).map(String);
        if (vehicleIds.length && !vehicleIds.includes(String(driver.vehicleTypeId))) throw ApiError.forbidden('Your vehicle type does not match this ride.');

        const offer = await TaxiRideOffer.findOneAndUpdate({ rideId, driverId, status: 'offered', expiresAt: { $gt: at() } }, { $set: { status: 'accepted', respondedAt: at() } }, { new: true });
        if (!offer) throw ApiError.conflict('This request has expired or was taken by another driver.');

        // Claim the driver first, then the ride; undo the driver if the ride was lost.
        const claimedDriver = await TaxiDriver.findOneAndUpdate(
            { _id: driverId, deletedAt: null, approve: true, status: 'approved', isOnline: true, isOnRide: { $ne: true }, 'activeAssignments.0': { $exists: false } },
            { $set: { isOnRide: true }, $push: { activeAssignments: { vertical: 'taxi', jobType: 'taxiRide', jobId: existing._id, at: at() } } },
            { new: true },
        );
        if (!claimedDriver) {
            await TaxiRideOffer.updateOne({ _id: offer._id }, { $set: { status: 'closed' } });
            throw ApiError.conflict('You are already on a ride.');
        }
        const ride = await moveRide({ rideId: existing._id, to: LIVE.ACCEPTED, from: [LIVE.SEARCHING], where: { driverId: null }, set: { driverId, acceptedAt: at(), arrivedAt: null }, actor: { role: 'driver', id: driverId }, at: at() });
        if (!ride) {
            await releaseDriver(driverId, existing._id);
            await TaxiRideOffer.updateOne({ _id: offer._id }, { $set: { status: 'closed' } });
            throw ApiError.conflict('This ride was taken by another driver.');
        }
        const losers = await closeOffers(existing._id, 'taken', { exceptDriverId: driverId });
        events.emit('ride.accepted', { rideId: String(ride._id), userId: String(ride.userId), driverId: String(driverId), ride });
        events.emit('ride.status', { rideId: String(ride._id), userId: String(ride.userId), driverId: String(driverId), from: LIVE.SEARCHING, to: LIVE.ACCEPTED, status: ride.status, liveStatus: ride.liveStatus, ride });
        return { ride, replayed: false, losers };
    };

    const rejectRide = async ({ rideId, driverId }) => {
        const offer = await TaxiRideOffer.findOneAndUpdate({ rideId, driverId, status: 'offered' }, { $set: { status: 'rejected', respondedAt: at() } }, { new: true });
        if (!offer) {
            if (await TaxiRide.exists({ _id: rideId })) return { rejected: false, reason: 'no_open_offer' };
            throw ApiError.notFound('Ride not found');
        }
        events.emit('ride.offer_closed', { rideId: String(rideId), driverIds: [String(driverId)], reason: 'rejected' });
        const live = await TaxiRideOffer.exists({ rideId, status: 'offered', expiresAt: { $gt: at() } });
        if (!live) await dispatchRide(rideId).catch((err) => log.warn(`dispatch after reject failed: ${err?.message}`));
        return { rejected: true };
    };

    /** The driver cancels before the trip starts: they are freed, the ride is searching again (never offered to them again). */
    const driverCancelRide = async ({ rideId, driverId, reason = 'Driver cancelled', countAgainstDriver = true }) => {
        const cfg = await settings.transportRide();
        const maxMs = Math.min(cfg.maxSearchSeconds * 1000, SEARCH_HARD_CAP_MS);
        const ride = await moveRide({
            rideId, to: LIVE.SEARCHING, from: [LIVE.ACCEPTED, LIVE.ARRIVING], where: { driverId },
            set: { driverId: null, acceptedAt: null, arrivedAt: null, otpAttempts: 0, 'dispatch.searchExpiresAt': new Date(now() + maxMs), 'dispatch.lastRoundAt': at(), 'dispatch.searchStartedAt': at() },
            actor: { role: 'driver', id: driverId }, reason, at: at(),
        });
        if (!ride) {
            const cur = await TaxiRide.findById(rideId).select('driverId liveStatus').lean();
            if (!cur) throw ApiError.notFound('Ride not found');
            if (!cur.driverId || String(cur.driverId) !== String(driverId)) throw ApiError.forbidden('This ride is not assigned to you.');
            throw ApiError.conflict(['started', 'arrived', 'completed'].includes(cur.liveStatus) ? 'A ride cannot be cancelled after the trip has started.' : `Ride cannot be cancelled from ${cur.liveStatus}`);
        }
        if (countAgainstDriver) await TaxiRide.updateOne({ _id: rideId }, { $inc: { driverCancelCount: 1 } });
        await TaxiRideOffer.updateMany({ rideId, driverId, status: 'accepted' }, { $set: { status: 'rejected' } }); // never offered to this driver again
        await releaseDriver(driverId, ride._id);
        events.emit('ride.reopened', { rideId: String(ride._id), userId: String(ride.userId), driverId: String(driverId), reason, countAgainstDriver, ride });
        events.emit('ride.status', { rideId: String(ride._id), userId: String(ride.userId), driverId: String(driverId), from: LIVE.ACCEPTED, to: LIVE.SEARCHING, status: ride.status, liveStatus: ride.liveStatus, ride });
        await dispatchRide(ride._id).catch((err) => log.warn(`dispatch after driver cancel failed: ${err?.message}`));
        return ride;
    };

    /** Offers a driver can still answer (for a driver who reconnects after the socket event was missed). */
    const pendingOffersFor = async (driverId) => {
        const offers = await TaxiRideOffer.find({ driverId, status: 'offered', expiresAt: { $gt: at() } }).lean();
        if (!offers.length) return [];
        const rides = await TaxiRide.find({ _id: { $in: offers.map((o) => o.rideId) }, status: 'searching' }).lean();
        const byId = new Map(rides.map((r) => [String(r._id), r]));
        return offers.filter((o) => byId.has(String(o.rideId))).map((o) => ({ offer: o, ride: byId.get(String(o.rideId)) }));
    };

    return { dispatchRide, releaseDueScheduled, sweep, acceptRide, rejectRide, driverCancelRide, releaseDriver, closeOffers, closeUnmatched, pendingOffersFor, nearbyDrivers, distanceTo, explainRefusal };
};
