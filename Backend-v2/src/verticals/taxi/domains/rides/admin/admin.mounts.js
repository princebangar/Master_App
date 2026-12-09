import { createTripsAdmin } from './trips.admin.service.js';
import { createTripsAdminRouters } from './trips.admin.routes.js';
import { createGeoAdminRouter } from './geo.admin.routes.js';

/**
 * Admin mounts of the ride domain (Slice 3B), all under /api/v1/taxi/admin and guarded by `taxi_rides`:
 *   /ride-requests  /trips        every ride (list, detail, cancel, reassign)
 *   /ongoing-rides                rides that are accepted or under way
 *   /deliveries                   parcels are not built: an empty, flagged list
 *   /geo/gods-eye  /geo/heat-map  the live maps
 */
export const createRideAdminMounts = ({ auth, engine, now }) => {
    const trips = createTripsAdmin({ engine });
    const routers = createTripsAdminRouters({ auth, trips, engine });
    return [
        { path: '/v1/taxi/admin/ride-requests', handlers: [routers.rideRequests] },
        { path: '/v1/taxi/admin/trips', handlers: [routers.trips] },
        { path: '/v1/taxi/admin/ongoing-rides', handlers: [routers.ongoing] },
        { path: '/v1/taxi/admin/deliveries', handlers: [routers.deliveries] },
        { path: '/v1/taxi/admin/geo', handlers: [createGeoAdminRouter({ auth, ...(now ? { now } : {}) })] },
    ];
};
