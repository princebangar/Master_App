import { logger } from '../../../../platform/logger/logger.js';
import { rooms } from '../../../../core/realtime/rooms.js';
import { can } from '../../../../core/identity/permissions.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { TaxiRide, TaxiRideOffer, ACTIVE_STATUSES } from '../rides/ride.model.js';
import { offerView } from '../rides/ride.views.js';
import { taxiRooms } from './rideRooms.js';
import { createRideAccess } from './rideAccess.js';
import { createSnapshots } from './rideSnapshots.js';
import { createLocationStream, LOCATION_LIMITS } from './locationStream.js';
import { startRideNotifications } from './rideNotifications.js';

/**
 * Taxi socket layer, on the ride engine events. What the apps emit once connected (root namespace, JWT in the handshake;
 * the personal rooms `user:<id>` / `driver:<id>` are decided from the token by core):
 *
 *   driver ->  locationUpdate {coordinates}   ride:driver-location:update {rideId, coordinates, heading}   acceptRide {rideId}
 *              rejectRide {rideId}   ride:status:update {rideId, status, otp}   ride:join {rideId}   resync
 *   passenger -> ride:join | joinRide {rideId}   ride:leave | leaveRide {rideId}   resync
 *   admin ->   ride:join {rideId} (needs taxi_rides read); live feed `ride:requested` / `ride:status:updated` in room taxi-admin:rides
 *
 *   server -> passenger  rideSearchUpdate  rideAccepted  ride:state  ride:status:updated  rideCancelled  ride:driver-location:updated
 *             driver     rideRequest  rideRequestClosed  rideAccepted  ride:state  ride:status:updated  rideCancelled
 *
 * The trip PIN reaches only the passenger: every payload is built per audience from the REST views (rideSnapshots.js), never
 * from the stored ride. A client asking to join a ride room is checked against the ride, and every refusal looks the same.
 */
export const DISCONNECT_GRACE_MS = 60_000;
const PRESENCE_EVERY_MS = 15_000;
const APPROVAL_RECHECK_MS = 15_000;
const REQUEST_REASON = { taken: 'Another driver accepted this ride.', expired: 'This request expired.', cancelled: 'The passenger cancelled.', rejected: 'Declined.', unmatched: 'No longer available.', vehicle_switched: 'The passenger changed the ride type.' };

const closeReasonOf = (message) => (/taken|no longer available/i.test(message) ? 'taken' : /expired/i.test(message) ? 'expired' : 'unavailable');
const idArg = (data) => (typeof data === 'string' ? data : data?.rideId);

export const createTaxiRealtime = ({ engine, now = Date.now, log = logger, push, limits = LOCATION_LIMITS, graceMs = DISCONNECT_GRACE_MS, Driver = TaxiDriver, Ride = TaxiRide, Offer = TaxiRideOffer } = {}) => {
    let rt = null;
    const emit = (list, event, payload) => rt?.emit(list, event, payload);
    const emitToRide = (rideId, event, payload) => emit([taxiRooms.ride(rideId)], event, payload);
    const joinRooms = (fromRoom, toRoom) => rt?.io.in(fromRoom).socketsJoin(toRoom);
    const leaveAll = (rideId) => rt?.io.in(taxiRooms.ride(rideId)).socketsLeave(taxiRooms.ride(rideId));

    const access = createRideAccess({ Ride });
    const snaps = createSnapshots();
    const stream = createLocationStream({ engine, now, limits, emitToRide, log });
    const presence = new Map(); // driverId -> { sockets, since, stale }
    // Slice 5B hooks: other taxi domains (safety, support chat) add their socket handlers and ride-state extras here instead of editing this file.
    const extensions = []; // (socket, identity, { safe, deny }) => void, run for every connection
    const stateExtras = []; // ({ as, ride }) => object merged into the `ride:state` snapshot (e.g. the ride chat history)
    let stopNotifications = null;
    const stopEvents = [];

    // ------------------------------------------------------------------------------------------ engine events -> sockets
    const base = (e, extra = {}) => ({ rideId: e.rideId, ...extra });
    const handlers = {
        'ride.requested': (e) => {
            joinRooms(rooms.user(e.userId), taxiRooms.ride(e.rideId));
            emit([rooms.user(e.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'searching', phase: 'requested' });
            emit([taxiRooms.adminRides], 'ride:requested', snaps.forAdmin(e.ride));
        },
        'ride.offered': async (e) => {
            const rows = await Offer.find({ _id: { $in: e.offers.map((o) => o.offerId) } }).lean();
            for (const offer of rows) emit([rooms.driver(offer.driverId)], 'rideRequest', { ...offerView(e.ride, offer), type: 'ride' });
            emit([rooms.user(e.ride.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'searching', phase: 'offered', round: e.round, driversNotified: e.offers.length });
        },
        'ride.offer_closed': (e) => {
            for (const driverId of e.driverIds) emit([rooms.driver(driverId)], 'rideRequestClosed', { rideId: e.rideId, reason: e.reason, message: REQUEST_REASON[e.reason] || 'This request is closed.' });
        },
        'ride.accepted': async (e) => {
            joinRooms(rooms.user(e.userId), taxiRooms.ride(e.rideId));
            joinRooms(rooms.driver(e.driverId), taxiRooms.ride(e.rideId));
            emit([rooms.user(e.userId)], 'rideAccepted', { ...(await snaps.forPassenger(e.ride)), rideId: e.rideId });
            emit([rooms.driver(e.driverId)], 'rideAccepted', { rideId: e.rideId, status: e.ride.status, liveStatus: e.ride.liveStatus, acceptedAt: e.ride.acceptedAt });
        },
        'ride.status': async (e) => {
            const r = e.ride;
            const bill = e.to === 'cancelled' ? { cancellationBill: { cancellationFee: Number(r.cancellation_charge || 0) } } : {};
            emit([rooms.user(e.userId)], 'ride:status:updated', { ...(await snaps.forPassenger(r)), ...base(e, bill) });
            if (r.driverId) emit([rooms.driver(r.driverId)], 'ride:status:updated', { ...(await snaps.forDriver(r)), ...base(e, bill) });
            emit([taxiRooms.adminRides], 'ride:status:updated', snaps.forAdmin(r));
        },
        'ride.cancelled': (e) => {
            const payload = { rideId: e.rideId, by: e.by, reason: e.reason, cancellationBill: { cancellationFee: Number(e.fee || 0) } };
            emit([rooms.user(e.userId)], 'rideCancelled', payload);
            if (e.driverId) emit([rooms.driver(e.driverId)], 'rideCancelled', payload);
            leaveAll(e.rideId);
        },
        'ride.alternatives': (e) => {
            emit([rooms.user(e.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'searching', phase: 'alternatives', alternatives: e.alternatives.length });
        },
        'ride.vehicle_switched': (e) => {
            emit([rooms.user(e.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'searching', phase: 'vehicle_changed', fare: e.fare });
        },
        'ride.reopened': (e) => {
            // The old driver is out of this ride: told, and out of its room. The passenger is searching again.
            emit([rooms.driver(e.driverId)], 'rideCancelled', { rideId: e.rideId, by: 'driver', reason: e.reason });
            rt?.io.in(rooms.driver(e.driverId)).socketsLeave(taxiRooms.ride(e.rideId));
            emit([rooms.user(e.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'searching', phase: 'reopened' });
        },
        'ride.completed': (e) => leaveAll(e.rideId),
        'ride.no_driver': (e) => {
            emit([rooms.user(e.userId)], 'rideSearchUpdate', { rideId: e.rideId, status: 'no_driver', phase: 'no_driver' });
            emit([taxiRooms.adminRides], 'ride:no_driver', snaps.forAdmin(e.ride));
        },
        'ride.location': (e) => emitToRide(e.rideId, 'ride:driver-location:updated', stream.payload(e.rideId, { coordinates: e.coordinates, heading: e.heading ?? null, at: e.at instanceof Date ? e.at.getTime() : Number(e.at) })),
    };

    // ---------------------------------------------------------------------------------------------------- connections
    const stateFor = async (as, rideId) => {
        const ride = await Ride.findById(rideId).lean();
        if (!ride) return null;
        const view = { ...(await snaps.byAudience(as, ride)), rideId: String(ride._id) };
        for (const extra of stateExtras) { try { Object.assign(view, await extra({ as, ride })); } catch (err) { log.warn(`taxi ride state extra failed: ${err?.message}`); } }
        return view;
    };

    const onConnection = (socket, identity) => {
        const isDriver = identity.role === 'DRIVER';
        const deny = (event) => { socket.emit('join_denied', { event }); return { ok: false }; };
        const fail = (err) => {
            const code = err?.statusCode || err?.status || 500;
            const message = code >= 500 ? 'Something went wrong.' : String(err?.message || 'Request failed');
            if (code >= 500) log.error(`taxi socket failed: ${err?.message}`);
            socket.emit('errorMessage', { message, code });
            return { ok: false, status: code, message };
        };
        // A handler failure never becomes an unhandled rejection; a refused request is an ack plus `errorMessage`.
        const safe = (name, fn) => socket.on(name, async (...args) => {
            const ack = typeof args.at(-1) === 'function' ? args.pop() : null;
            let out;
            try { out = (await fn(...args)) ?? { ok: true }; } catch (err) { out = fail(err); }
            ack?.(out);
        });

        let approvedAt = -Infinity; let approved = false;
        const requireApproved = async () => {
            if (!isDriver) return false;
            if (now() - approvedAt >= APPROVAL_RECHECK_MS) {
                const d = await Driver.findOne({ _id: identity.userId, deletedAt: null }).select('status approve').lean();
                approved = Boolean(d && d.approve && d.status === 'approved'); approvedAt = now();
            }
            return approved;
        };
        const driverOnly = (event, fn) => safe(event, async (...args) => ((await requireApproved()) ? fn(...args) : deny(event)));

        const join = async (data) => {
            const a = await access.authorize(identity, idArg(data));
            if (!a) return deny('ride:join'); // not yours, not a ride, or not there: the same answer
            socket.join(taxiRooms.ride(a.rideId));
            socket.emit('ride:joined', { rideId: a.rideId });
            const state = await stateFor(a.as, a.rideId);
            if (state) socket.emit('ride:state', state);
            return { ok: true };
        };
        const leave = async (data) => { const id = idArg(data); if (typeof id === 'string') socket.leave(taxiRooms.ride(id)); return { ok: true }; };
        safe('ride:join', join); safe('joinRide', join);
        safe('ride:leave', leave); safe('leaveRide', leave);

        driverOnly('locationUpdate', async (data) => {
            const r = await stream.update({ driverId: identity.userId, data });
            if (!r.accepted && r.reason !== 'throttled') socket.emit('location_rejected', { reason: r.reason });
            return { ok: r.accepted, reason: r.reason, persisted: r.persisted };
        });
        driverOnly('ride:driver-location:update', async (data) => {
            const rideId = idArg(data);
            const r = await stream.update({ driverId: identity.userId, data, rideId: typeof rideId === 'string' ? rideId : null });
            if (!r.accepted && r.reason !== 'throttled') socket.emit('location_rejected', { reason: r.reason });
            return { ok: r.accepted, reason: r.reason, persisted: r.persisted };
        });
        driverOnly('acceptRide', async (data) => {
            const rideId = String(idArg(data) || '');
            try {
                const out = await engine.dispatch.acceptRide({ rideId, driverId: identity.userId });
                return { ok: true, replayed: out.replayed };
            } catch (err) {
                // A driver who lost the race (or whose offer lapsed) gets the request closed on their screen, not only an error.
                if (err?.statusCode === 409) socket.emit('rideRequestClosed', { rideId, reason: closeReasonOf(err.message), message: String(err.message) });
                throw err;
            }
        });
        driverOnly('rejectRide', async (data) => ({ ok: true, ...(await engine.dispatch.rejectRide({ rideId: String(idArg(data) || ''), driverId: identity.userId })) }));
        driverOnly('ride:status:update', async (data) => {
            const out = await engine.lifecycle.updateStatus({ rideId: String(data?.rideId || ''), driverId: identity.userId, status: data?.status, otp: data?.otp });
            return { ok: true, replayed: out.replayed, ride: out.ride };
        });

        const resync = async () => {
            if (isDriver && !(await requireApproved())) return { ok: true, offers: 0 };
            let offers = 0;
            if (isDriver) {
                for (const { offer, ride } of await engine.dispatch.pendingOffersFor(identity.userId)) { socket.emit('rideRequest', { ...offerView(ride, offer), type: 'ride' }); offers += 1; }
            }
            const where = identity.role === 'USER' ? { userId: identity.userId } : isDriver ? { driverId: identity.userId } : null;
            if (where) {
                const ride = await Ride.findOne({ ...where, status: { $in: ACTIVE_STATUSES } }).sort({ updatedAt: -1 }).select('_id').lean();
                if (ride) { socket.join(taxiRooms.ride(String(ride._id))); const state = await stateFor(isDriver ? 'driver' : 'passenger', ride._id); if (state) socket.emit('ride:state', state); }
            }
            socket.emit('resync_complete', { offers });
            return { ok: true, offers };
        };
        // Only taxi drivers and passengers: a food rider's `resync` (and its `resync_complete`) belongs to the food handler.
        if (isDriver || identity.role === 'USER') safe('resync', resync);

        if (identity.admin && can(identity.admin, 'taxi_rides', 'read')) socket.join(taxiRooms.adminRides);

        // Presence, and catching up after a (re)connect: open offers, the active ride state.
        if (isDriver) {
            const p = presence.get(identity.userId) || { sockets: 0, since: null, stale: false };
            p.sockets += 1; p.since = null;
            presence.set(identity.userId, p);
            if (p.stale) { p.stale = false; const rideId = stream.activeRideOf(identity.userId); if (rideId) emitToRide(rideId, 'ride:driver-connection', { rideId, connected: true }); }
            socket.on('disconnect', () => { p.sockets = Math.max(0, p.sockets - 1); if (p.sockets === 0) p.since = now(); });
        }
        if (isDriver || identity.role === 'USER') resync().catch((err) => log.warn(`taxi resync on connect failed: ${err?.message}`));
        for (const ext of extensions) { try { ext(socket, identity, { safe, deny }); } catch (err) { log.warn(`taxi socket extension failed: ${err?.message}`); } }
    };

    /**
     * Drivers whose last socket closed more than the grace ago: marked offline, unless they are on a ride (then they stay,
     * and the ride room is told once that their connection is stale). A driver with a socket on ANOTHER instance is left alone.
     */
    const sweepPresence = async () => {
        let offline = 0; let flagged = 0;
        for (const [driverId, p] of [...presence]) {
            if (p.sockets > 0 || p.since === null || now() - p.since < graceMs) continue;
            if (rt && (await rt.io.in(rooms.driver(driverId)).fetchSockets()).length) { presence.delete(driverId); continue; }
            const set = await Driver.findOneAndUpdate({ _id: driverId, isOnline: true, isOnRide: { $ne: true }, 'activeAssignments.0': { $exists: false } }, { $set: { isOnline: false } }, { new: true, projection: '_id' }).lean();
            if (set) { offline += 1; presence.delete(driverId); stream.forget(driverId); continue; }
            const rideId = stream.activeRideOf(driverId);
            if (rideId && !p.stale) { p.stale = true; flagged += 1; emitToRide(rideId, 'ride:driver-connection', { rideId, connected: false, since: new Date(p.since) }); } else if (!rideId) presence.delete(driverId);
        }
        return { offline, flagged };
    };

    return {
        access, snaps, stream, presence, sweepPresence,
        /** Slice 5B: add handlers for every new connection / extras for `ride:state` / emit to rooms from outside this file. */
        extend: (fn) => { extensions.push(fn); }, extendState: (fn) => { stateExtras.push(fn); }, emit, io: () => rt?.io ?? null,
        jobs: [{ name: 'driver-presence', everyMs: PRESENCE_EVERY_MS, run: sweepPresence }],
        /** The module manifest's `attachSockets(rt)`; returns the function that undoes it. */
        attach: (hook) => {
            rt = hook;
            for (const [name, fn] of Object.entries(handlers)) stopEvents.push(engine.events.on(name, fn));
            hook.onConnection(onConnection);
            return () => { stopEvents.splice(0).forEach((off) => off()); rt = null; };
        },
        startNotifications: () => { stopNotifications ??= startRideNotifications({ engine, log, ...(push ? { push } : {}) }); },
        stopNotifications: () => { stopNotifications?.(); stopNotifications = null; },
        stop: () => { stopEvents.splice(0).forEach((off) => off()); stopNotifications?.(); stopNotifications = null; stream.stop(); rt = null; },
    };
};
