import { createServiceLocationsRouter, createZonesRouter, createAirportsRouter } from './geo.routes.js';
import { createVehicleTypesRouter, createGoodsTypesRouter, createAppModulesRouter, createTransportTypesRouter, createRideModulesRouter } from './vehicles.routes.js';
import { createSetPricesRouter, createSurgeSlotsRouter, createInsuranceRouter } from './pricing.routes.js';
import { createLocationTypesRouter } from './public.routes.js';
import { createCancelReasonsRouter, createAdminCancelReasonsRouter } from './cancelReasons.js';

/**
 * Taxi catalog: zones, service locations, airports, vehicle types, fare rules (set-price), surge slots, ride insurance,
 * goods types, app modules, transport types, plus the public reads the apps make. Paths are the old backend's, under
 * /api/v1/taxi. Each admin router guards itself (admin token + `taxi_pricing` for writes); reads that the apps make as
 * well (zones, set-prices, vehicle types) accept a customer or driver token and return a safe projection.
 * The public /users and /drivers catalog reads are mounted by people/people.mounts.js (one mount per path).
 */
export const createCatalogMounts = ({ auth, limiters }) => [
    { path: '/v1/taxi/admin/service-locations', handlers: [createServiceLocationsRouter({ auth })] },
    { path: '/v1/taxi/admin/zones', handlers: [createZonesRouter({ auth })] },
    { path: '/v1/taxi/admin/airports', handlers: [createAirportsRouter({ auth })] },
    { path: '/v1/taxi/admin/types/vehicle-types', handlers: [createVehicleTypesRouter({ auth })] },
    { path: '/v1/taxi/admin/types/set-prices', handlers: [createSetPricesRouter({ auth })] },
    { path: '/v1/taxi/admin/types/surge-slots', handlers: [createSurgeSlotsRouter({ auth })] },
    { path: '/v1/taxi/admin/types/ride-insurance', handlers: [createInsuranceRouter({ auth })] },
    { path: '/v1/taxi/admin/types/transport-types', handlers: [createTransportTypesRouter({ auth })] },
    { path: '/v1/taxi/admin/goods-types', handlers: [createGoodsTypesRouter({ auth })] },
    { path: '/v1/taxi/admin/common/app-modules', handlers: [createAppModulesRouter({ auth })] },
    { path: '/v1/taxi/common/ride_modules', handlers: [createRideModulesRouter()] },
    { path: '/v1/taxi/types', handlers: [createLocationTypesRouter({ limiters })] },
    { path: '/v1/taxi/admin/cancel-reasons', handlers: [createAdminCancelReasonsRouter({ auth })] },
    { path: '/v1/taxi/cancel-reasons', handlers: [createCancelReasonsRouter({ limiters })] },
];
