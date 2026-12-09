import { systemModule } from './core/system/system.module.js';
import { developerModule } from './core/developer/developer.module.js';
import { customersModule } from './core/customers/customers.module.js';
import { filesModule } from './core/files/files.module.js';
import { registrationDraftsModule } from './core/registrationDrafts/registrationDrafts.module.js';
import { geoModule } from './core/geo/geo.module.js';
import { locationModule } from './core/tracking/locationSharing.js';
import { realtimeModule } from './core/realtime/realtime.module.js';
import { paymentsModule } from './core/payments/payments.module.js';
import { foodModule } from './verticals/food/food.module.js';
import { taxiModule } from './verticals/taxi/taxi.module.js';
import { quickCommerceModule } from './verticals/quickCommerce/quickCommerce.module.js';
import { serviceProviderModule } from './verticals/serviceProvider/serviceProvider.module.js';

/**
 * Every module the platform serves, in one place. A new vertical is a folder under
 * verticals/ plus one line here; app.js and server.js never change.
 *
 * Order matters in two ways: between mounts that share a path prefix, and between modules
 * that resolve the same account role (the first to find the account wins).
 */
export const modules = [
    systemModule,
    developerModule,
    customersModule,
    filesModule,
    registrationDraftsModule,
    geoModule,
    locationModule,
    foodModule,
    taxiModule,
    quickCommerceModule,
    realtimeModule,
    paymentsModule,
    serviceProviderModule,
];
