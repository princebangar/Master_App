import express from 'express';
import { defineModule } from '../../platform/modules/defineModule.js';
import { sendResponse } from '../../platform/http/response.js';
import { createCatalogMounts } from './domains/catalog/catalog.mounts.js';
import { createSettingsMounts } from './domains/settings/settings.mounts.js';
import { createPeopleMounts } from './domains/people/people.mounts.js';
import { createRideMounts, createRideEngine } from './domains/rides/rides.mounts.js';
import { driverAccountResolver, registerDriverPush } from './domains/people/drivers/drivers.mounts.js';
import { createTaxiRealtime } from './domains/realtime/taxi.sockets.js';
import { createTaxiMoney } from './domains/money/money.mounts.js';
import { createTaxiOperations } from './domains/operations/operations.mounts.js';
import { createTaxiRental } from './domains/rental/rental.mounts.js';

/**
 * Taxi: rides, drivers, fares, and the Taxi admin panel.
 *
 * Paths are the ones the Taxi web screens and apps already call (/api/v1/taxi/...: one client, the actor is the path
 * prefix /admin, /users, /drivers, /rides ...), so nothing on the client side changes. Auth is the platform's own:
 * admins sign in through /api/v1/food/auth/admin/login, customers through the shared customer sign-in, drivers
 * through /taxi/drivers/auth (role DRIVER).
 *
 * `createTaxiModule({ engine, realtime })` lets a test hand in a ride engine built with a fake clock and distance resolver (see
 * `createRideEngine`) and the realtime layer built on it; the registry uses the default `taxiModule`. Each slice adds its mounts here and nothing else changes.
 */
export const createTaxiModule = ({ engine = createRideEngine(), realtime = createTaxiRealtime({ engine }), money = createTaxiMoney({ engine }), rental = createTaxiRental({ now: engine?.now }), ops = createTaxiOperations({ engine, realtime, money }) } = {}) => {
    registerDriverPush(); // push can now reach drivers' devices
    money.payments.registerOrderHandler(rental.service.handleWebhookOrder); // a Razorpay event for a rental advance is the rental's
    return defineModule({
        name: 'taxi',
        jobs: [...engine.jobs, ...realtime.jobs, ...money.jobs, ...rental.jobs, ...ops.jobs], // the ride sweep (expire offers, next round, end searches that ran out of time) and driver presence
        attachSockets: (hook) => realtime.attach(hook), // driver / passenger / admin socket events (domains/realtime)
        onStart: () => realtime.startNotifications(), // ride push + inbox, in this process (where the engine publishes its events)
        onStop: () => { realtime.stopNotifications(); money.stop(); ops.stop(); },

        // The Taxi payment webhook verifies a signature over the exact bytes, so its route keeps the raw body.
        http: { rawBodyPaths: ['/taxi/payments/webhook'] },

        // A DRIVER token's account is re-read on every request: it must exist and not be suspended.
        accountResolvers: { DRIVER: driverAccountResolver },

        mounts: ({ auth, limiters }) => {
            const pay = money.mounts({ auth, limiters });
            const rides = createRideMounts({ auth, limiters, engine, payments: pay.ridePayments });
            const health = express.Router();
            health.get('/', (_req, res) => sendResponse(res, 200, 'OK', { module: 'taxi', status: 'UP' }));
            return [
                { path: '/v1/taxi/health', handlers: [health] },
                ...rental.mounts({ auth, limiters }), // self-drive rental: BEFORE the catalogue, whose /admin/types it shares
                ...createCatalogMounts({ auth, limiters }),
                ...createSettingsMounts({ auth, limiters }),
                ...pay.mounts, // before the people mounts: /users/wallet and /drivers/wallet are sub-paths of theirs
                ...ops.mounts({ auth, limiters }), // dashboard/reports, safety/support/chat, promos: after the money mounts (the more specific /admin/dashboard/admin-earnings goes first), before people (/users/sos is a sub-path of theirs)
                ...createPeopleMounts({ auth, limiters }),
                { path: '/v1/taxi/rides', handlers: [rides.ridesRouter] },
                ...rides.adminMounts,
            ];
        },
    });
};

export const taxiModule = createTaxiModule();
