import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';

/**
 * Booking endpoints.
 *
 * Customer (signed in as a customer), under /v1/services/bookings:
 *   POST   /                 { serviceId, quantity?, address: { text, lat, lng }, scheduledFor? }   book (a double tap is one booking)
 *   GET    /slots            the days and arrival windows a booking can be scheduled in (admin settings)
 *   GET    /                 ?scope=active|past     the customer's bookings, newest first
 *   GET    /:id              one booking, with the worker once there is one
 *   GET    /:id/tracking     where the worker is (only while on the way or at the door), with distance and arrival estimate
 *   POST   /:id/pay/online   starts an online payment for a finished job (answers what the Razorpay sheet needs)
 *   POST   /:id/pay/verify   { razorpay_order_id, razorpay_payment_id, razorpay_signature }   confirms it
 *   GET    /:id/cancel-quote what cancelling costs right now (free while searching; the admin's charge once a worker has accepted)
 *   POST   /:id/cancel       { reason?, chargeAmount? }   chargeAmount must be the amount quoted; if it changed, nothing is cancelled
 *   POST   /:id/rating       { stars 1-5, comment? }   rate the worker, once, after the job is completed
 *   POST   /:id/extras/:extraId/approve | /reject   the customer's answer on extra work the worker added
 *
 * Worker (signed in as an approved worker), added to /v1/services/worker:
 *   POST /online { online, lat?, lng? }      go online (needs a place) or offline
 *   POST /location { lat, lng }              the worker's place: every minute while online, every few seconds while on the way to a job
 *   GET  /jobs/requests                      the jobs asked of this worker right now (also marks them as seen)
 *   POST /jobs/:id/accept | /decline
 *   GET  /jobs?scope=upcoming|past           the worker's own jobs
 *   POST /jobs/:id/on-the-way | /arrived      the worker sets off / is at the address
 *   POST /jobs/:id/start { code }             begins the work, with the customer's START code
 *   POST /jobs/:id/extras { title, amount }   adds extra work (the customer approves it);  DELETE /jobs/:id/extras/:extraId takes it back
 *   POST /jobs/:id/work-done                  the work is finished
 *   POST /jobs/:id/complete { code }          closes the job, with the customer's COMPLETION code
 *   POST /jobs/:id/cash-collected             the customer paid in cash (also a cancellation fee)
 *   POST /jobs/:id/cancel { reason }          the worker cannot do the job: it goes back to the search for another worker
 *   GET  /wallet                              balance, what the worker owes, recent movements, withdrawals
 *   PUT  /bank { holderName, accountNumber, ifsc, bankName?, upiId? }     where withdrawals go
 *   POST /withdrawals { amount }              asks the admin to pay out earnings
 */
const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);

export const createCustomerBookingRouter = ({ limiters, bookings, jobs, payments }) => {
    const r = express.Router();
    const me = (req) => req.user.userId;
    r.post('/', limiters.sensitiveActionRateLimiter, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => send(res, 'Booking placed', await bookings.create(me(req), req.body), 201)));
    r.get('/slots', asyncHandler(async (_req, res) => send(res, 'Booking slots', await bookings.slots())));
    r.get('/', asyncHandler(async (req, res) => send(res, 'Bookings', { bookings: await bookings.list(me(req), { scope: typeof req.query.scope === 'string' ? req.query.scope : '' }) })));
    r.get('/:id', asyncHandler(async (req, res) => send(res, 'Booking', await bookings.one(me(req), req.params.id))));
    r.get('/:id/tracking', asyncHandler(async (req, res) => send(res, 'Tracking', await bookings.tracking(me(req), req.params.id))));
    r.post('/:id/pay/online', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Payment started', await payments.startOnline(me(req), req.params.id))));
    r.post('/:id/pay/verify', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Payment confirmed', await payments.verifyOnline(me(req), req.params.id, req.body))));
    r.get('/:id/cancel-quote', asyncHandler(async (req, res) => send(res, 'Cancellation charge', await bookings.cancelQuote(me(req), req.params.id))));
    r.post('/:id/cancel', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Booking cancelled', await bookings.cancel(me(req), req.params.id, req.body || {}))));
    r.post('/:id/rating', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Thanks for rating', await bookings.rate(me(req), req.params.id, req.body))));
    r.post('/:id/extras/:extraId/approve', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => { await jobs.answerExtra(me(req), req.params.id, req.params.extraId, 'approved'); send(res, 'Extra approved', await bookings.one(me(req), req.params.id)); }));
    r.post('/:id/extras/:extraId/reject', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => { await jobs.answerExtra(me(req), req.params.id, req.params.extraId, 'rejected'); send(res, 'Extra declined', await bookings.one(me(req), req.params.id)); }));
    return r;
};

/** Mounted on the worker router (already behind the worker guard); the worker id is always the token's. */
export const addWorkerJobRoutes = (router, { limiters, bookings, jobs, payments, money }) => {
    const me = (req) => req.user.userId;
    router.post('/online', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Status updated', await bookings.setOnline(me(req), req.body))));
    router.post('/location', asyncHandler(async (req, res) => send(res, 'Location saved', await bookings.heartbeat(me(req), req.body))));
    router.get('/jobs/requests', asyncHandler(async (req, res) => send(res, 'Job requests', await bookings.requests(me(req)))));
    router.get('/jobs', asyncHandler(async (req, res) => send(res, 'Jobs', { jobs: await bookings.mine(me(req), req.query.scope === 'past' ? 'past' : 'upcoming') })));
    router.post('/jobs/:id/accept', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Job accepted', await bookings.takeJob(me(req), req.params.id))));
    router.post('/jobs/:id/decline', asyncHandler(async (req, res) => send(res, 'Job declined', await bookings.passJob(me(req), req.params.id))));
    // doing the job
    const step = (path, message, fn, limited = false) => router.post(path, ...(limited ? [limiters.sensitiveActionRateLimiter] : []), asyncHandler(async (req, res) => send(res, message, await fn(me(req), req.params.id, req.body))));
    step('/jobs/:id/on-the-way', 'On the way', jobs.onTheWay);
    step('/jobs/:id/arrived', 'Arrived', jobs.arrived);
    step('/jobs/:id/start', 'Work started', jobs.start, true);
    step('/jobs/:id/extras', 'Extra work added', jobs.addExtra, true);
    step('/jobs/:id/work-done', 'Work finished', jobs.workDone);
    step('/jobs/:id/complete', 'Job completed', jobs.complete, true);
    router.post('/jobs/:id/cancel', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Job given back', await jobs.cancelJob(me(req), req.params.id, req.body))));
    router.post('/jobs/:id/cash-collected', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Cash collected', await payments.cashCollected(me(req), req.params.id))));
    // money
    router.get('/wallet', asyncHandler(async (req, res) => send(res, 'Wallet', await money.wallet(me(req)))));
    router.put('/bank', limiters.sensitiveActionRateLimiter, asyncHandler(async (req, res) => send(res, 'Bank details saved', await money.setBank(me(req), req.body))));
    const moneyLimit = limiters.moneyRateLimiter || limiters.sensitiveActionRateLimiter;
    router.post('/withdrawals', moneyLimit, asyncHandler(async (req, res) => send(res, 'Withdrawal requested', await money.withdraw(me(req), req.body), 201)));
    router.delete('/jobs/:id/extras/:extraId', asyncHandler(async (req, res) => send(res, 'Extra taken back', await jobs.withdrawExtra(me(req), req.params.id, req.params.extraId))));
    return router;
};
