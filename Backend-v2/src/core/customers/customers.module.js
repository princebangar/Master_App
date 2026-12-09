import { defineModule } from '../../platform/modules/defineModule.js';
import { Customer } from './customer.model.js';

/**
 * Customers as a platform concern. Contributes the account lookup the auth middleware uses
 * to re-check a customer on every request: a customer an admin deactivated is logged out on
 * their next call rather than when their token expires.
 *
 * It has no routes of its own: each vertical exposes the customer's addresses and profile
 * under its own prefix.
 */
export const customersModule = defineModule({
    name: 'customers',
    accountResolvers: {
        USER: async (id) => Customer.findById(id).select('isActive').lean(),
    },
});
