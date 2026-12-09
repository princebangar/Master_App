import { createUserCatalogRouter, createDriverCatalogRouter } from '../catalog/public.routes.js';
import { createDriverMounts } from './drivers/drivers.mounts.js';
import { createPassengerMounts } from './passengers/passengers.mounts.js';

/**
 * The people of Taxi. /v1/taxi/users and /v1/taxi/drivers each have one mount (the registry refuses a path claimed twice):
 * the public catalog reads first, then the account routes of that actor.
 */
export const createPeopleMounts = ({ auth, limiters }) => {
    const drivers = createDriverMounts({ auth, limiters });
    const passengers = createPassengerMounts({ auth, limiters });
    return [
        { path: '/v1/taxi/users', handlers: [createUserCatalogRouter({ limiters }), passengers.selfRouter] },
        { path: '/v1/taxi/drivers', handlers: [createDriverCatalogRouter({ limiters }), drivers.selfRouter] },
        ...drivers.adminMounts,
        ...passengers.adminMounts,
    ];
};
