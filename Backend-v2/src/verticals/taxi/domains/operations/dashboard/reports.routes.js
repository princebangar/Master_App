import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { can } from '../../../../../core/identity/permissions.js';
import { ok, parse, qs, adminChain, needAny } from '../../catalog/lib.js';
import { REPORT_KEYS, UNAVAILABLE } from './reports.service.js';
import { sendReport } from './reports.util.js';

/**
 * The Taxi report downloads (`/api/v1/taxi/admin/reports`):
 *
 *   GET /options                 the report catalogue: which reports exist, their filters, the formats and the row cap
 *   GET /<report>/download       user | driver | driver-duty | finance, as csv or excel (`file_format`)
 *   GET /owner|fleet-finance/... a clean 404: those reports are not built (owners and fleets are deferred)
 *
 * `taxi_reports` read opens a report; the finance report also needs `taxi_finance` read. Phone numbers are masked unless the admin can
 * read `taxi_users` (user report) or `taxi_drivers` (driver reports). Every download is audited with its filters, format and row
 * count. A report past the row cap is refused up front with a 413 and a message that says what to narrow; nothing is half-written.
 */
const READ = needAny('taxi_reports', 'read');
const FINANCE = needAny('taxi_finance', 'read');

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are written as YYYY-MM-DD');
const word = (max = 40) => z.string().trim().max(max);
const downloadQuery = z.object({
    file_format: z.enum(['csv', 'excel', 'xlsx']).default('excel'),
    date_option: z.enum(['today', 'yesterday', 'this_week', 'this_month', 'this_year', 'range', '']).optional(),
    from_date: day.optional(), to_date: day.optional(),
    status: word(20).optional(), approval_status: z.enum(['approved', 'pending', 'disapproved', 'rejected', 'suspended', '']).optional(),
    // The panel sends taxi | delivery | pooling | both (finance) and taxi | bike | both (drivers).
    transport_type: word(20).optional(), vehicle_type: word(60).optional(), payment_type: z.enum(['cash', 'online', '']).optional(),
    service_location_id: word(30).optional(), driver_id: word(30).optional(),
});
const STATUS_BY_REPORT = { user: ['active', 'inactive', ''], 'driver-duty': ['completed', 'cancelled', 'accepted', 'ongoing', 'searching', ''], finance: ['completed', 'cancelled', ''] };

export const createReportsRouter = ({ auth, reports }) => {
    const r = express.Router();
    r.use(adminChain(auth));

    r.get('/options', READ, asyncHandler(async (_req, res) => ok(res, reports.catalogue())));

    r.get('/:report/download', READ, asyncHandler(async (req, res, next) => {
        const key = String(req.params.report);
        if (UNAVAILABLE[key]) throw ApiError.notFound(UNAVAILABLE[key], { code: 'REPORT_NOT_AVAILABLE' });
        if (!REPORT_KEYS.includes(key)) throw ApiError.notFound('There is no such report.');
        if (key === 'finance') await new Promise((resolve, reject) => FINANCE(req, res, (e) => (e ? reject(e) : resolve())));

        const raw = Object.fromEntries(Object.keys(downloadQuery.shape).map((k) => [k, qs(req.query, k, 80) || undefined]));
        const q = parse(downloadQuery, raw);
        const allowed = STATUS_BY_REPORT[key];
        if (q.status !== undefined && (!allowed || !allowed.includes(q.status))) throw ApiError.badRequest(`status is not a valid filter for the ${key} report.`);
        const format = q.file_format === 'csv' ? 'csv' : 'excel';

        const who = { users: can(req.admin, 'taxi_users', 'read'), drivers: can(req.admin, 'taxi_drivers', 'read') };
        const plan = await reports.prepare(key, q, who);
        await recordAudit(req, 'taxi.report.export', { entity: 'report', entityId: key, meta: { report: key, format, rows: plan.count, filters: { ...q, file_format: undefined } } });
        try {
            await sendReport(res, { format, filename: plan.filename, headers: plan.headers, rows: plan.rows(), notes: plan.notes });
        } catch (err) {
            // Past the first byte there is no JSON error to send: end the download so the browser sees it failed.
            if (res.headersSent) { res.destroy(err); return; }
            next(err);
        }
    }));

    return r;
};
