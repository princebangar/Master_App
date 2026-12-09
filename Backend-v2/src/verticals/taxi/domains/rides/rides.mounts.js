import express from 'express';
import mongoose from 'mongoose';
import { logger } from '../../../../platform/logger/logger.js';
import { mapSettings } from '../../../../core/settings/mapSettings.js';
import { createDistanceResolver } from '../../../../core/tracking/distance.js';
import { settingsService } from '../settings/settings.service.js';
import { createDriverSelf } from '../people/drivers/driver.self.service.js';
import { setPassengerRideSource } from '../people/passengers/passengerRides.hooks.js';
import { createRideEvents } from './ride.events.js';
import { registerLocationTarget } from '../../../../core/tracking/locationSharing.js';
import { createFareService } from './fare.service.js';
import { createDispatch } from './dispatch.service.js';
import { createArrivalEta } from './arrivalEta.js';
import { createAlternatives } from './alternatives.js';
import { getBalance as walletBalance } from '../../../../core/wallet/customerWallet.js';
import { createRideService } from './ride.service.js';
import { createLifecycle } from './lifecycle.service.js';
import { createRidesRouter, createOfferRefuseRouter } from './ride.routes.js';
import { TaxiRide } from './ride.model.js';
import { createRideAdminMounts } from './admin/admin.mounts.js';

/**
 * Taxi rides (Slice 3A): booking, fare, state machine and dispatch.
 *
 * `createRideEngine(deps)` builds the services ONCE (the module manifest's jobs are static, so the engine exists before
 * the app does) and returns them for the module, for the realtime layer (Slice 3B subscribes to `engine.events` and calls
 * `engine.lifecycle` / `engine.dispatch` for the socket twins of the REST routes) and for tests:
 *
 *   engine.events      on('ride.requested' | 'ride.offered' | ... ) see ride.events.js
 *   engine.fare        quote / buildContext / priceVehicle / zoneAt
 *   engine.dispatch    dispatchRide, sweep, acceptRide, rejectRide, driverCancelRide, pendingOffersFor, releaseDriver
 *   engine.lifecycle   updateStatus (arriving | started | arrived | completed), updateLocation, getRideForDriver, activeRideForDriver
 *   engine.rides       createRide, cancelByPassenger, availableDrivers, giveFeedback, listRidesForAdmin, getRideForAdmin, adminCancelRide, adminReassignRide
 *   engine.jobs        [{ name: 'ride-sweep', ... }] registered by the module
 *
 * deps: { now, distance (a distance resolver), settings, canGoOnline (Slice 4 wraps the driver go-online rule with the wallet block),
 *         hooks: { applyPromo, releasePromo (installed by operations/promos, Slice 5C) } }.
 */
export const createRideEngine = ({ now = Date.now, distance, settings = settingsService, canGoOnline, hooks = {}, sweepEveryMs = 2000, eta, log = logger } = {}) => {
    // `hooks` is read at call time, so a later part can install into it: operations/promos sets `hooks.applyPromo` and `hooks.releasePromo` (Slice 5C).

    const events = createRideEvents({ log });
    const resolver = distance || createDistanceResolver({ getApiKey: () => mapSettings.getDistanceMatrixApiKey() });
    const driverRules = createDriverSelf({ lifecycle: null, now }); // only its go-online rule is used here
    const can = canGoOnline || ((driver) => driverRules.canGoOnline(driver));
    const fare = createFareService({ distance: resolver, now });
    // Road times to the pickup, to rank the nearest drivers (a test passes its own, or `null` to switch it off); the key is the admin's map setting.
    const arrival = eta === undefined ? createArrivalEta({ getApiKey: () => mapSettings.getDistanceMatrixApiKey(), now }) : eta;
    const dispatch = createDispatch({ now, events, settings, canGoOnline: can, eta: arrival, log });
    const rides = createRideService({ now, events, fare, dispatch, settings, hooks, log });
    const lifecycle = createLifecycle({ now, events, dispatch, fare });
    registerLocationTarget('driver:taxi', (id, fix) => lifecycle.backgroundLocation(id, fix));
    const alternatives = createAlternatives({ now, events, fare, dispatch, settings, hooks, walletBalance, log });

    // What the admin's passenger pages and the account-deletion guard ask about a passenger's rides.
    setPassengerRideSource({
        listForPassenger: async (userId, { page = 1, limit = 20 } = {}) => {
            const [rows, total] = await Promise.all([
                TaxiRide.find({ userId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate({ path: 'driverId', select: 'name', model: 'TaxiDriver' }).lean(),
                TaxiRide.countDocuments({ userId }),
            ]);
            return {
                total,
                results: rows.map((r) => ({
                    request_id: r.request_id, trip_start_time: r.startedAt || r.createdAt, driver_id: r.driverId ? { name: r.driverId.name || '' } : null,
                    is_completed: r.status === 'completed', is_cancelled: r.status === 'cancelled', is_paid: r.paymentStatus === 'paid', payment_type: r.paymentMethod,
                })),
            };
        },
        summaryFor: async (userId) => {
            const none = { total: 0, completed: 0, cancelled: 0, ongoing: 0, lastRideAt: null };
            if (!mongoose.Types.ObjectId.isValid(String(userId))) return none;
            const count = (statuses) => ({ $sum: { $cond: [{ $in: ['$status', statuses] }, 1, 0] } });
            // An aggregation pipeline is NOT cast by mongoose: a string id matched nothing, so the admin's passenger page showed 0 rides.
            const [agg] = await TaxiRide.aggregate([{ $match: { userId: new mongoose.Types.ObjectId(String(userId)) } }, { $group: { _id: null, total: { $sum: 1 }, completed: count(['completed']), cancelled: count(['cancelled']), ongoing: count(['searching', 'accepted', 'ongoing']), lastRideAt: { $max: '$createdAt' } } }]);
            return agg ? { total: agg.total, completed: agg.completed, cancelled: agg.cancelled, ongoing: agg.ongoing, lastRideAt: agg.lastRideAt } : none;
        },
        hasActiveRide: async (userId) => Boolean(await TaxiRide.exists({ userId, status: { $in: ['searching', 'accepted', 'ongoing'] } })),
    });

    return { events, fare, dispatch, rides, lifecycle, alternatives, settings, hooks, now, jobs: [{ name: 'ride-sweep', everyMs: sweepEveryMs, run: () => dispatch.sweep() }, { name: 'ride-alternatives', everyMs: Math.max(sweepEveryMs, 5000), run: () => alternatives.sweep() }] };
};

/**
 * `/v1/taxi/rides` (passenger and driver) from an engine, plus the admin trip screens and live maps (Slice 3B) on top of `engine.rides`.
 * `payments` (Slice 4A) is an optional router for `/:id/complete-payment/*` and `/:id/tip/*`, tried before the ride routes.
 */
export const createRideMounts = ({ auth, limiters, engine, now, payments = null }) => {
    const main = createRidesRouter({ auth, limiters, rides: engine.rides, lifecycle: engine.lifecycle, dispatch: engine.dispatch, fare: engine.fare, settings: engine.settings, alternatives: engine.alternatives });
    const refuse = createOfferRefuseRouter({ limiters, dispatch: engine.dispatch });
    const ridesRouter = express.Router().use(refuse, ...(payments ? [payments, main] : [main]));
    return { ridesRouter, adminMounts: createRideAdminMounts({ auth, engine, now }), jobs: engine.jobs };
};
