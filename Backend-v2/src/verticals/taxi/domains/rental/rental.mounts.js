import { createRentalService } from './rental.service.js';
import { createRentalAdminMounts, createRentalPublicMounts, createRentalStaffMounts } from './rental.routes.js';

/**
 * Self-drive rental (the Taxi module's rental part): vehicles and stores the admin sets up, the customer's bookings, and the store staff's
 * hand-over and return. `createTaxiRental({ now, storage })` lets a test hand in a fake clock.
 *
 * Mount order matters: the staff router (`/taxi/rental/staff`) is more specific than the customer one (`/taxi/rental`), and the admin
 * `/admin/types/rental-*` paths sit under the catalogue's `/admin/types`, so all of these come BEFORE the catalogue mounts.
 */
export const createTaxiRental = ({ now = Date.now, storage, log, gateway, config } = {}) => {
    const service = createRentalService({ now, ...(storage ? { storage } : {}), ...(log ? { log } : {}), ...(gateway ? { gateway } : {}), ...(config ? { config } : {}) });
    // A booking whose online advance never arrived cancels itself (every minute).
    const jobs = [{ name: 'taxi-rental-expire-unpaid', everyMs: 60_000, run: () => service.expireUnpaid() }];
    return {
        service,
        jobs,
        mounts: ({ auth, limiters = {} }) => [
            ...createRentalAdminMounts({ auth, service }),
            ...createRentalStaffMounts({ auth, limiters, service }),
            ...createRentalPublicMounts({ auth, limiters, service }),
        ],
    };
};
