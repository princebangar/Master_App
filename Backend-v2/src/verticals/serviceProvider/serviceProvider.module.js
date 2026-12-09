import express from 'express';
import { sendResponse } from '../../platform/http/response.js';
import { defineModule } from '../../platform/modules/defineModule.js';
import { requireRoles, ROLES } from '../../core/auth/guards.js';
import { loadAdmin } from '../../core/identity/adminGuard.js';
import { pushTokens, modelTokenSource } from '../../core/notifications/push.js';
import { tellAccount } from '../../core/notifications/accountNotice.js';
import { registerLocationTarget } from '../../core/tracking/locationSharing.js';
import { createCatalogAdminRouter } from './domains/admin/catalog.admin.routes.js';
import { createSettingsAdminRouter } from './domains/admin/settings.admin.routes.js';
import { createWorkersAdminRouter } from './domains/admin/workers.admin.routes.js';
import { createBookingsAdminRouter } from './domains/admin/bookings.admin.routes.js';
import { SVWorker } from './domains/worker/worker.model.js';
import { createWorkerAccount } from './domains/worker/worker.service.js';
import { createWorkerPublicRouter, createWorkerRouter } from './domains/worker/worker.routes.js';
import { createPublicCatalogRouter } from './domains/catalog/publicCatalog.js';
import { createDispatch } from './domains/booking/dispatch.service.js';
import { createBookings } from './domains/booking/bookings.service.js';
import { createJobs } from './domains/booking/jobs.service.js';
import { createPayments } from './domains/booking/payments.service.js';
import { createWorkerMoney } from './domains/worker/workerMoney.service.js';
import { createFinanceAdminRouter } from './domains/admin/finance.admin.routes.js';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { createCustomerBookingRouter } from './domains/booking/bookings.routes.js';
import { createSupport } from './domains/support/support.service.js';
import { createPersonSupportRouter } from './domains/support/support.routes.js';
import { createSupportAdminRouter } from './domains/admin/support.admin.routes.js';
import { createCustomersAdminRouter } from './domains/admin/customers.admin.routes.js';
import { createReportsAdminRouter } from './domains/admin/reports.admin.routes.js';

/**
 * Home services (Urban-Company style): the admin lists services at a fixed price, workers sign up in the Partner
 * app and choose which they give, a customer books and the nearest matching workers are asked.
 *
 * Own data (`sv_*` collections) and own paths (/api/v1/services/...). No vendors: workers work directly.
 * Plan and decisions: docs/services-vertical-plan.md.
 *
 * Built so far: slice 1 (admin catalogue, zones, settings), slice 2 (worker sign-up, sign-in, profile, admin review),
 * slice 3 (the customer's browse: /catalog) and slice 4 (booking, asking workers in waves, worker jobs)
 * and slice 5 (doing the job: on the way, start code, extra work, completion code),
 * slice 6 (live tracking) and slice 7 (payment online or cash, commission, worker wallet, withdrawals, cash limit).
 * Cancel charges, a worker cancelling, and ratings come in the last slice.
 *
 * `now` and `push` let a test swap the clock and the push sender; `otp` swaps the code sender.
 */
export const createServiceProviderModule = ({ otp, now, push, gateway } = {}) => {
    const clock = now ? { now } : {};
    const worker = createWorkerAccount({ ...(otp ? { otp } : {}), ...clock });
    const dispatch = createDispatch({ ...clock, ...(push ? { push } : {}) });
    const bookings = createBookings({ dispatch, ...clock });
    const jobs = createJobs({ dispatch, ...clock });
    registerLocationTarget('worker', (id, fix) => bookings.backgroundLocation(id, fix));
    const payments = createPayments({ dispatch, ...(gateway ? { gateway } : {}), ...clock });
    const money = createWorkerMoney({ payments, ...clock });
    const support = createSupport(clock);
    pushTokens.register('WORKER', modelTokenSource(SVWorker, ['fcmTokens']), 'services'); // a worker's phone gets its job requests

    return defineModule({
        name: 'services',

        // How a WORKER account is looked up on every request: it must exist and (once signed in) be approved.
        accountResolvers: {
            WORKER: async (id) => {
                const w = await SVWorker.findById(id).select('status deletedAt').lean();
                return w && !w.deletedAt ? { vertical: 'services', status: w.status } : null;
            },
        },

        mounts: ({ auth, limiters }) => {
            // the customer's tickets are mounted at /v1/services/support; the worker's sit under the worker path at /support
            const supportFor = (type) => {
                const tickets = createPersonSupportRouter({ limiters, support, type });
                if (type === 'customer') return tickets;
                return express.Router().use('/support', tickets);
            };
            const health = express.Router();
            health.get('/', (_req, res) => sendResponse(res, 200, 'OK', { module: 'services', status: 'UP' }));

            const admin = express.Router();
            admin.use(createCatalogAdminRouter());
            admin.use(createSettingsAdminRouter());
            admin.use(createWorkersAdminRouter({ invalidate: auth.invalidate, ...(push ? { tell: (type, id, spec) => tellAccount(type, id, spec, { push }) } : {}) }));
            admin.use(createBookingsAdminRouter({ dispatch, ...clock }));
            admin.use(createFinanceAdminRouter({ money }));
            admin.use(createCustomersAdminRouter());
            admin.use(createReportsAdminRouter(clock));
            admin.use(createSupportAdminRouter({ support }));

            // Razorpay's own notice that a payment was captured (the signature is over the exact bytes, so this path keeps the raw body)
            const webhook = express.Router();
            webhook.post('/', limiters.webhookRateLimiter, asyncHandler(async (req, res) => {
                if (!req.rawBody) throw ApiError.badRequest('Empty webhook');
                const sig = req.headers['x-razorpay-signature'];
                await payments.handleWebhook(req.rawBody, Array.isArray(sig) ? sig[0] : sig);
                res.status(200).json({ success: true });
            }));

            return [
                { path: '/v1/services/health', handlers: [health] },
                // What a customer may browse: no sign-in (the home screen asks before the customer has an account).
                { path: '/v1/services/catalog', handlers: [createPublicCatalogRouter()] },
                // Admin sign-in stays the platform's (one admin identity for every panel). Every route here also names its own permission.
                { path: '/v1/services/admin', handlers: [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin, admin] },
                // Worker: the sign-up form, sign-in and sign-up need no token; everything after sign-in is behind the worker guard.
                { path: '/v1/services/worker', handlers: [createWorkerPublicRouter({ limiters, account: worker, dispatch }), auth.authenticate, requireRoles(ROLES.WORKER), createWorkerRouter({ limiters, account: worker, invalidate: auth.invalidate, bookings, jobs, payments, money }), supportFor('worker')] },
                // A customer's own bookings: book, follow, cancel.
                { path: '/v1/services/bookings', handlers: [auth.authenticate, requireRoles(ROLES.USER), createCustomerBookingRouter({ limiters, bookings, jobs, payments })] },
                // Support tickets: a customer's own (the worker's are at /v1/services/worker/support)
                { path: '/v1/services/support', handlers: [auth.authenticate, requireRoles(ROLES.USER), supportFor('customer')] },
                { path: '/v1/services/payments/webhook', handlers: [webhook] },
            ];
        },

        http: { rawBodyPaths: ['/services/payments/webhook'] },

        // Every few seconds: ask the next group of workers for each booking that is still looking, and end the ones that ran out of time.
        jobs: [
            { name: 'services-dispatch-sweep', everyMs: 5_000, run: () => dispatch.sweep() },
            { name: 'services-settle-backlog', everyMs: 60_000, run: () => payments.settleBacklog() }, // finishes a payout split a crash left half done
        ],
    });
};

export const serviceProviderModule = createServiceProviderModule();
