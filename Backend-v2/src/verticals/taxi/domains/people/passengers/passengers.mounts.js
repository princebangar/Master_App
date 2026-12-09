import { adminChain } from '../../catalog/lib.js';
import { createPassengerAuth } from './passengerAuth.service.js';
import { createPassengerProfile } from './passengerProfile.service.js';
import { createPassengerAdmin } from './passengerAdmin.service.js';
import { createPassengerSelfRouter } from './passenger.routes.js';
import { createPassengerAdminRouter, createPassengerWalletRouter } from './passengerAdmin.routes.js';

/**
 * Taxi passengers (Slice 2B): sign-in/profile for the passenger app (`selfRouter`, mounted at /v1/taxi/users next to the public
 * catalog reads) and the admin passenger management (`adminMounts`, full mount objects under /v1/taxi/admin/...).
 *
 * Optional `otp`, `sessions`, `now` let a test swap the code sender and the clock; the registry uses the platform's own.
 * Passengers are the platform's customers (`users`, role USER): see passengerAuth.service.js.
 *
 * Slice 3 supplies rides through `setPassengerRideSource` (passengerRides.hooks.js).
 */
export const createPassengerMounts = ({ auth, limiters, otp, sessions, now } = {}) => {
    const deps = { ...(otp ? { otp } : {}), ...(sessions ? { sessions } : {}), ...(now ? { now } : {}) };
    const passengerAuth = createPassengerAuth(deps);
    const profile = createPassengerProfile(now ? { now } : {});
    const admin = createPassengerAdmin({ ...(sessions ? { sessions } : {}), ...(now ? { now } : {}), invalidate: (role, id) => auth.invalidate(role, id) });

    const guard = adminChain(auth);
    return {
        selfRouter: createPassengerSelfRouter({ auth, limiters, passengerAuth, profile }),
        adminMounts: [
            { path: '/v1/taxi/admin/users', handlers: [...guard, createPassengerAdminRouter({ admin })] },
            { path: '/v1/taxi/admin/wallet/users', handlers: [...guard, createPassengerWalletRouter({ admin })] },
        ],
    };
};
