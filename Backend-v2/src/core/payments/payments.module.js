import { defineModule } from '../../platform/modules/defineModule.js';
import { createPaymentsAdminMounts } from './payments.admin.routes.js';

/** The admin's payments screens (payment records, webhook events, reconciliation reports, alerts, a customer's wallet). */
export const paymentsModule = defineModule({
    name: 'payments',
    mounts: (ctx) => createPaymentsAdminMounts(ctx),
});
