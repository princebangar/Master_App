import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { can } from '../../../../../core/identity/permissions.js';
import { ok, parse, qs, adminChain, needAny } from '../../catalog/lib.js';
import { resolveRange, todayRange, MAX_RANGE_DAYS, TIMEZONE } from './dashboard.time.js';

/**
 * The Taxi dashboard routes (`/api/v1/taxi/admin/dashboard`), read only:
 *
 *   GET /page             what the page needs before it draws: timezone, default range, the limits, and whether money is shown
 *   GET /data             the whole dashboard (todayTrips, overallTrips, driver and passenger counts, cancelChart, trend, recent, alerts,
 *                         and for finance readers todayEarnings / overallEarnings)
 *   GET /today-earnings   the earnings block for today          } finance readers only: their whole purpose is money
 *   GET /overall-earnings the earnings block for the range      }
 *   GET /cancel-chart     the cancellation block
 *   (/admin-earnings is the finance slice's route and is mounted ahead of this router.)
 *
 * Query: `from` / `to` (YYYY-MM-DD, India days, inclusive) or `days` (1..366); default the last 7 days. Anything longer than a year
 * is a 400. `taxi_dashboard` read opens the page; the money figures need `taxi_finance` read too and are LEFT OUT (not a 403) when
 * the admin does not have it, with `financeVisible: false` so the page hides those cards instead of showing zeros.
 */
const READ = needAny('taxi_dashboard', 'read');
const FINANCE = needAny('taxi_finance', 'read');

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are written as YYYY-MM-DD').optional();
const rangeQuery = z.object({ from: day, to: day, days: z.coerce.number().int().min(1).max(MAX_RANGE_DAYS).optional() });

export const createDashboardRouter = ({ auth, service, now = Date.now }) => {
    const r = express.Router();
    r.use(adminChain(auth));
    const rangeOf = (req) => resolveRange(parse(rangeQuery, { from: qs(req.query, 'from', 10) || undefined, to: qs(req.query, 'to', 10) || undefined, days: qs(req.query, 'days', 4) || undefined }), now());
    const finance = (req) => can(req.admin, 'taxi_finance', 'read');

    r.get('/page', READ, asyncHandler(async (req, res) => ok(res, {
        timezone: TIMEZONE, currency: 'INR', defaultDays: 7, maxDays: MAX_RANGE_DAYS, financeVisible: finance(req), scheduledRides: true,
    })));
    r.get('/data', READ, asyncHandler(async (req, res) => ok(res, await service.data({ range: rangeOf(req), finance: finance(req) }))));
    r.get('/cancel-chart', READ, asyncHandler(async (req, res) => ok(res, await service.cancelChart({ range: rangeOf(req) }))));

    r.get('/today-earnings', FINANCE, asyncHandler(async (_req, res) => ok(res, await service.earningsFor(todayRange(now())))));
    r.get('/overall-earnings', FINANCE, asyncHandler(async (req, res) => ok(res, await service.earningsFor(rangeOf(req), { chart: true }))));
    return r;
};
