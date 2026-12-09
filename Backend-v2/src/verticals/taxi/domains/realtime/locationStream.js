import { TaxiRide } from '../rides/ride.model.js';

/**
 * The driver's position stream, over a socket.
 *
 *   validate   lng -180..180, lat -90..90, finite numbers, not 0/0; an optional device timestamp must not be in the future
 *              (a few seconds of clock skew allowed) nor older than `maxAgeMs`, and must not go backwards for this driver
 *   throttle   at most one accepted ping per `broadcastMinMs` per driver (the rest are dropped, silently to the passenger)
 *   persist    the database (the driver's `location`/`lastLocationAt`, which dispatch freshness reads) is written at most
 *              every `persistMinMs`; in between, a ping is only forwarded to the ride room
 *   forward    ONLY while the driver has an active ride, ONLY to that ride's room, with heading only when the device sent one
 *
 * The driver's active ride is learned from the engine's events (accepted -> set, completed / cancelled / reopened -> cleared)
 * and from the first persisted ping after a restart, so a ping never needs a database read to know where to go.
 */
export const LOCATION_LIMITS = Object.freeze({ broadcastMinMs: 1000, persistMinMs: 5000, maxAgeMs: 30_000, futureSkewMs: 5000 });

const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);

/** { coordinates: [lng, lat], heading, at } or { reason }. Accepts [lng, lat] or { lat, lng } / { latitude, longitude }. */
export const parseLocation = (data, { now = Date.now, limits = LOCATION_LIMITS } = {}) => {
    const src = data?.coordinates ?? data;
    let lng; let lat;
    if (Array.isArray(src)) { lng = num(src[0]); lat = num(src[1]); } else if (src && typeof src === 'object') { lng = num(src.lng ?? src.longitude); lat = num(src.lat ?? src.latitude); } else return { reason: 'invalid_coordinates' };
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90 || (lng === 0 && lat === 0)) return { reason: 'invalid_coordinates' };

    let at = now();
    const stamp = data?.timestamp ?? data?.at;
    if (stamp !== undefined && stamp !== null && stamp !== '') {
        const t = typeof stamp === 'number' ? stamp : new Date(stamp).getTime();
        if (!Number.isFinite(t)) return { reason: 'invalid_timestamp' };
        if (t > now() + limits.futureSkewMs) return { reason: 'future_timestamp' };
        if (t < now() - limits.maxAgeMs) return { reason: 'stale' };
        at = t;
    }
    const heading = data?.heading !== undefined && data?.heading !== null && data?.heading !== '' ? num(data.heading) : null;
    const acc = data?.accuracy !== undefined && data?.accuracy !== null && data?.accuracy !== '' ? num(data.accuracy) : null;
    return { coordinates: [lng, lat], heading: heading !== null && Number.isFinite(heading) && heading >= 0 && heading <= 360 ? heading : null, accuracy: acc !== null && Number.isFinite(acc) && acc >= 0 && acc <= 100000 ? acc : null, at };
};

export const createLocationStream = ({ engine, now = Date.now, limits = LOCATION_LIMITS, emitToRide, Ride = TaxiRide, log = console }) => {
    const drivers = new Map(); // driverId -> { lastAcceptAt, lastPersistAt, lastAt, rideId }
    const stateOf = (id) => { let s = drivers.get(id); if (!s) { s = { lastAcceptAt: 0, lastPersistAt: 0, lastAt: 0, rideId: null }; drivers.set(id, s); } return s; };

    // The driver's active ride, from the engine's events.
    const unsubscribe = [
        engine.events.on('ride.accepted', (e) => { stateOf(e.driverId).rideId = e.rideId; }),
        engine.events.on('ride.location', (e) => { stateOf(e.driverId).rideId = e.rideId; }),
        ...['ride.completed', 'ride.cancelled', 'ride.reopened'].map((name) => engine.events.on(name, (e) => {
            const s = e.driverId ? drivers.get(e.driverId) : null;
            if (s && s.rideId === e.rideId) s.rideId = null;
        })),
    ];

    const payload = (rideId, p) => ({ rideId, coordinates: p.coordinates, ...(p.heading !== null ? { heading: p.heading } : {}), at: new Date(p.at) });

    /**
     * One ping from a driver. `rideId` (optional) is the ride the app says it is on; it must be the driver's own.
     * Returns { accepted, reason? }.
     */
    const update = async ({ driverId, data, rideId = null }) => {
        const p = parseLocation(data, { now, limits });
        if (p.reason) return { accepted: false, reason: p.reason };
        const t = now();
        const s = stateOf(driverId);
        if (s.lastAcceptAt && t - s.lastAcceptAt < limits.broadcastMinMs) return { accepted: false, reason: 'throttled' };
        if (p.at < s.lastAt) return { accepted: false, reason: 'stale' }; // an older position than one already taken
        if (rideId && s.rideId !== rideId) {
            const mine = await Ride.exists({ _id: rideId, driverId, status: { $in: ['accepted', 'ongoing'] } });
            if (!mine) return { accepted: false, reason: 'not_your_ride' };
            s.rideId = rideId;
        }
        s.lastAcceptAt = t; s.lastAt = p.at;

        if (!s.lastPersistAt || t - s.lastPersistAt >= limits.persistMinMs) {
            const r = await engine.lifecycle.updateLocation({ driverId, coordinates: p.coordinates, heading: p.heading, accuracy: p.accuracy });
            if (r.saved) { s.lastPersistAt = t; return { accepted: true, persisted: true }; } // the engine published `ride.location` itself when the driver is on a ride
            // The engine refused the write (its own one-second limit): the ping is still good for the passenger.
            if (s.rideId) emitToRide(s.rideId, 'ride:driver-location:updated', payload(s.rideId, p));
            return { accepted: true, persisted: false };
        }
        if (s.rideId) emitToRide(s.rideId, 'ride:driver-location:updated', payload(s.rideId, p));
        return { accepted: true, persisted: false };
    };

    return {
        update, activeRideOf: (driverId) => drivers.get(driverId)?.rideId || null, forget: (driverId) => drivers.delete(driverId),
        size: () => drivers.size, stop: () => unsubscribe.forEach((off) => off()), payload,
    };
};
