import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { ok, parse, isId, qs, paginatorOf, adminChain, needAny } from '../../catalog/lib.js';
import { maskedFor, flatRow, LIVE } from './trips.admin.service.js';

/**
 * Admin trip screens: Ride Requests, Trips, Ongoing Requests (the paths the panel calls) with the same read and cancel/reassign
 * handlers behind each. Reads need `taxi_rides` read; cancelling or reassigning needs `taxi_rides` write, a reason, and an
 * explicit `confirm: true` (the panel asks first); both are audited by the ride engine. Finished rides cannot be removed:
 * they are the record behind earnings and reports, so there is nothing to delete, only live rides to cancel.
 */
const R = 'taxi_rides';
const read = needAny(R, 'read');
const write = needAny(R, 'write');

const actionBody = z.object({ reason: z.string().trim().min(3, 'A reason is required').max(300), confirm: z.union([z.literal(true), z.literal('true')], { errorMap: () => ({ message: 'Confirm the action with confirm: true' }) }) });

/** The reason and confirm flag may come in the body or the query string (a DELETE has no standard body). */
const actionInput = (req) => parse(actionBody, { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) });

const filtersOf = (query) => ({
  page: qs(query, 'page', 8), limit: qs(query, 'limit', 4), tab: qs(query, 'tab', 20) || 'all', status: qs(query, 'status', 20), search: qs(query, 'search', 60),
  from: qs(query, 'from', 40), to: qs(query, 'to', 40), paymentMethod: qs(query, 'payment_method', 20) || qs(query, 'paymentMethod', 20),
  driverId: qs(query, 'driver_id', 30) || qs(query, 'driverId', 30), userId: qs(query, 'user_id', 30) || qs(query, 'userId', 30),
  vehicleTypeId: qs(query, 'vehicle_type_id', 30) || qs(query, 'vehicleTypeId', 30), zoneId: qs(query, 'zone_id', 30) || qs(query, 'zoneId', 30),
});

export const createTripsAdminRouters = ({ auth, trips, engine }) => {
  const send = (res, req, out) => ok(res, {
    results: out.results.map((row) => maskedFor(req.admin, row)), stats: out.stats, total: out.total,
    paginator: paginatorOf(out.total, out.page, out.limit), pagination: { page: out.page, limit: out.limit, total: out.total },
  });

  const rideId = (req) => { if (!isId(req.params.id)) throw ApiError.notFound('Ride not found'); return req.params.id; };

  /** One router for a list path: GET list, GET one, DELETE (= cancel a live ride), POST cancel / reassign. */
  const listRouter = ({ only = null, empty = false, kind = null } = {}) => {
    const r = express.Router();
    r.use(adminChain(auth));
    r.get('/', read, asyncHandler(async (req, res) => {
      if (empty) return ok(res, { results: [], stats: {}, total: 0, paginator: paginatorOf(0, 1, 10), notImplemented: true, message: 'Parcel deliveries are not available yet.' });
      return send(res, req, await trips.list(filtersOf(req.query), { only, kind }));
    }));
    if (empty) return r;

    r.get('/:id', read, asyncHandler(async (req, res) => ok(res, flatRow(maskedFor(req.admin, await trips.detail(rideId(req)))))));

    const cancel = asyncHandler(async (req, res) => {
      const { reason } = actionInput(req);
      const id = rideId(req);
      const before = await trips.detail(id);
      if (!LIVE.includes(before.status)) throw ApiError.conflict('Only a live ride can be cancelled. Finished rides are kept for earnings and reports.');
      const out = await engine.rides.adminCancelRide({ rideId: id, adminId: req.admin.id, reason, actor: req });
      ok(res, flatRow(maskedFor(req.admin, out)), 'Ride cancelled');
    });
    r.delete('/:id', write, cancel);
    r.post('/:id/cancel', write, cancel);
    r.post('/:id/reassign', write, asyncHandler(async (req, res) => {
      const { reason } = actionInput(req);
      const out = await engine.rides.adminReassignRide({ rideId: rideId(req), adminId: req.admin.id, reason, actor: req });
      ok(res, flatRow(maskedFor(req.admin, out)), 'Ride sent to other drivers');
    }));
    return r;
  };

  return {
    rideRequests: listRouter({ kind: 'ride' }),
    trips: listRouter({ kind: 'ride' }),
    ongoing: listRouter({ only: ['accepted', 'ongoing'], kind: 'ride' }),
    deliveries: listRouter({ kind: 'parcel' }),
  };
};
