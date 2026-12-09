import { EventEmitter } from 'node:events';
import { logger } from '../../../../platform/logger/logger.js';

/**
 * Domain events of the ride engine, for the realtime layer (Slice 3B: sockets, push) and anything else that reacts to a
 * ride. Emitted AFTER the database write they describe, never before; a listener that throws or rejects is logged and
 * ignored, so a broken socket can never fail or roll back a booking.
 *
 * Event names and payloads (ids are strings; `ride` is the plain stored ride unless said otherwise):
 *
 *   ride.requested     { rideId, userId, ride }                          booking created, dispatch about to start
 *   ride.offered       { rideId, round, offers: [{ driverId, offerId, expiresAt }], ride }
 *   ride.offer_closed  { rideId, driverIds, reason }                     reason: taken | expired | cancelled | rejected | unmatched
 *   ride.accepted      { rideId, userId, driverId, ride }
 *   ride.status        { rideId, userId, driverId, from, to, status, liveStatus, ride }   every state change (also accepted/cancelled/completed)
 *   ride.cancelled     { rideId, userId, driverId, by, reason, fee, ride }               by: user | driver(only when the ride is NOT reopened: see ride.reopened) | admin | system
 *   ride.reopened      { rideId, userId, driverId, reason, countAgainstDriver, ride }   the driver cancelled before the trip started; the ride is searching again (countAgainstDriver false = an admin's reassignment, not the driver's doing)
 *   ride.completed     { rideId, userId, driverId, fare, ride }
 *   ride.no_driver     { rideId, userId, ride }                          search time ran out; the ride was cancelled
 *   ride.location      { rideId, userId, driverId, coordinates, heading, at }            driver position while on a ride
 */
export const createRideEvents = ({ log = logger } = {}) => {
    const bus = new EventEmitter();
    bus.setMaxListeners(50);
    const emit = (name, payload) => {
        for (const fn of bus.listeners(name)) {
            try {
                const out = fn(payload);
                if (out && typeof out.catch === 'function') out.catch((err) => log.warn(`ride event ${name} listener failed: ${err?.message}`));
            } catch (err) { log.warn(`ride event ${name} listener failed: ${err?.message}`); }
        }
    };
    return { on: (name, fn) => { bus.on(name, fn); return () => bus.off(name, fn); }, emit };
};
