import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { SVBooking, SVBookingRequest } from '../booking/booking.model.js';
import { SVWorker } from '../worker/worker.model.js';
import { ok, qs } from './lib/kit.js';

/**
 * Reports (admin). Under /v1/services/admin, permission `sv_reports`. All read-only.
 * Every report takes ?from=YYYY-MM-DD&to=YYYY-MM-DD (India time, both days included; default the last 30 days, at most 366 days).
 * Days are counted in India time, so a booking at 00:30 IST lands on its own date, not the day before.
 *
 *   GET /reports/bookings        bookings made per day, by outcome
 *   GET /reports/revenue         money received per day (by payment date): jobs vs cancellation fees, online vs cash, commission, worker share
 *   GET /reports/workers         per worker: jobs asked / accepted / declined, completed, earnings, rating, jobs given back (all time)
 *   GET /reports/cancellations   cancelled bookings: by who, by stage, fees, top reasons, and the latest 200 rows
 */
const TZ = 'Asia/Kolkata';
const DAY = 86_400_000;
const MAX_DAYS = 366;
const ONGOING = ['accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done'];
const rupees = (p) => Math.round(p || 0) / 100;

const ymd = (d) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10); // a Date as its India-time date
/** The [start, end) of the asked India-time days. */
export const rangeOf = (query, now = new Date()) => {
    const dayRe = /^\d{4}-\d{2}-\d{2}$/;
    const f = qs(query, 'from', 10); const t = qs(query, 'to', 10);
    if ((f && !dayRe.test(f)) || (t && !dayRe.test(t))) throw ApiError.badRequest('Dates must look like 2026-11-26');
    const to = t || ymd(now);
    const from = f || ymd(new Date(new Date(`${to}T00:00:00+05:30`).getTime() - 29 * DAY));
    const start = new Date(`${from}T00:00:00+05:30`);
    const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + DAY);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw ApiError.badRequest('Dates must be real days');
    if (end <= start) throw ApiError.badRequest('The "from" day must not be after the "to" day');
    if ((end - start) / DAY > MAX_DAYS) throw ApiError.badRequest(`Pick at most ${MAX_DAYS} days`);
    return { from, to, start, end };
};
const dayOf = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: TZ } });
const is = (field, v) => ({ $cond: [{ $eq: [field, v] }, 1, 0] });
const sumIf = (cond, value) => ({ $sum: { $cond: [cond, value, 0] } });

export const createReportsAdminRouter = ({ now = () => new Date() } = {}) => {
    const r = express.Router();
    const range = (req) => rangeOf(req.query, now());

    r.get('/reports/bookings', need('sv_reports'), asyncHandler(async (req, res) => {
        const rg = range(req);
        const days = await SVBooking.aggregate([
            { $match: { createdAt: { $gte: rg.start, $lt: rg.end } } },
            { $group: {
                _id: dayOf('$createdAt'), total: { $sum: 1 },
                instant: { $sum: { $cond: ['$instant', 1, 0] } },
                completed: { $sum: is('$status', 'completed') }, cancelled: { $sum: is('$status', 'cancelled') },
                noWorker: { $sum: is('$status', 'no_worker') }, searching: { $sum: is('$status', 'searching') },
                ongoing: { $sum: { $cond: [{ $in: ['$status', ONGOING] }, 1, 0] } },
                valuePaise: { $sum: '$totalPaise' },
            } },
            { $sort: { _id: 1 } },
        ]);
        const rows = days.map((d) => ({ day: d._id, total: d.total, instant: d.instant, scheduled: d.total - d.instant, completed: d.completed, cancelled: d.cancelled, noWorker: d.noWorker, searching: d.searching, ongoing: d.ongoing, bookedValue: rupees(d.valuePaise) }));
        const sum = (k) => rows.reduce((n, x) => n + x[k], 0);
        const totals = { total: sum('total'), instant: sum('instant'), scheduled: sum('scheduled'), completed: sum('completed'), cancelled: sum('cancelled'), noWorker: sum('noWorker'), searching: sum('searching'), ongoing: sum('ongoing'), bookedValue: Math.round(sum('bookedValue') * 100) / 100 };
        totals.completionRate = totals.total ? Math.round((totals.completed / totals.total) * 1000) / 10 : 0;
        ok(res, { from: rg.from, to: rg.to, rows, totals });
    }));

    r.get('/reports/revenue', need('sv_reports'), asyncHandler(async (req, res) => {
        const rg = range(req);
        const fee = { $eq: ['$status', 'cancelled'] };
        const days = await SVBooking.aggregate([
            { $match: { 'payment.status': 'paid', 'payment.method': { $in: ['online', 'cash'] }, 'payment.paidAt': { $gte: rg.start, $lt: rg.end } } },
            { $project: {
                day: dayOf('$payment.paidAt'), status: 1, method: '$payment.method',
                gross: { $ifNull: ['$finalPaise', 0] }, commission: { $ifNull: ['$payment.commissionPaise', 0] }, worker: { $ifNull: ['$payment.workerPaise', 0] },
            } },
            { $group: {
                _id: '$day', payments: { $sum: 1 },
                jobs: sumIf({ $not: [fee] }, 1), fees: sumIf(fee, 1),
                jobPaise: sumIf({ $not: [fee] }, '$gross'), feePaise: sumIf(fee, '$gross'),
                onlinePaise: sumIf({ $eq: ['$method', 'online'] }, '$gross'), cashPaise: sumIf({ $eq: ['$method', 'cash'] }, '$gross'),
                grossPaise: { $sum: '$gross' }, commissionPaise: { $sum: '$commission' }, workerPaise: { $sum: '$worker' },
            } },
            { $sort: { _id: 1 } },
        ]);
        const rows = days.map((d) => ({ day: d._id, payments: d.payments, jobs: d.jobs, fees: d.fees, jobRevenue: rupees(d.jobPaise), feeRevenue: rupees(d.feePaise), online: rupees(d.onlinePaise), cash: rupees(d.cashPaise), gross: rupees(d.grossPaise), commission: rupees(d.commissionPaise), workerShare: rupees(d.workerPaise) }));
        const sum = (k) => Math.round(rows.reduce((n, x) => n + x[k], 0) * 100) / 100;
        ok(res, { from: rg.from, to: rg.to, rows, totals: Object.fromEntries(['payments', 'jobs', 'fees', 'jobRevenue', 'feeRevenue', 'online', 'cash', 'gross', 'commission', 'workerShare'].map((k) => [k, sum(k)])) });
    }));

    r.get('/reports/workers', need('sv_reports'), asyncHandler(async (req, res) => {
        const rg = range(req);
        const [asks, jobs, ratings] = await Promise.all([
            SVBookingRequest.aggregate([
                { $match: { sentAt: { $gte: rg.start, $lt: rg.end } } },
                { $group: { _id: '$workerId', asked: { $sum: 1 }, accepted: { $sum: is('$status', 'accepted') }, declined: { $sum: is('$status', 'declined') } } },
            ]),
            SVBooking.aggregate([
                { $match: { workerId: { $ne: null }, createdAt: { $gte: rg.start, $lt: rg.end } } },
                { $group: {
                    _id: '$workerId', completed: { $sum: is('$status', 'completed') },
                    earningsPaise: sumIf({ $eq: ['$payment.status', 'paid'] }, { $ifNull: ['$payment.workerPaise', 0] }),
                } },
            ]),
            SVBooking.aggregate([
                { $match: { workerId: { $ne: null }, 'rating.at': { $gte: rg.start, $lt: rg.end } } },
                { $group: { _id: '$workerId', n: { $sum: 1 }, stars: { $sum: '$rating.stars' } } },
            ]),
        ]);
        const by = new Map();
        const row = (id) => { const k = String(id); if (!by.has(k)) by.set(k, { id: k, asked: 0, accepted: 0, declined: 0, completed: 0, earningsPaise: 0, ratings: 0, stars: 0 }); return by.get(k); };
        for (const a of asks) Object.assign(row(a._id), { asked: a.asked, accepted: a.accepted, declined: a.declined });
        for (const j of jobs) Object.assign(row(j._id), { completed: j.completed, earningsPaise: j.earningsPaise });
        for (const x of ratings) Object.assign(row(x._id), { ratings: x.n, stars: x.stars });
        const workers = new Map((await SVWorker.find({ _id: { $in: [...by.keys()] } }).select('name phone status cancelCount').lean()).map((w) => [String(w._id), w]));
        const rows = [...by.values()].map((x) => {
            const w = workers.get(x.id);
            return {
                id: x.id, name: w?.name || '(deleted)', phone: w?.phone || '', status: w?.status || '',
                asked: x.asked, accepted: x.accepted, declined: x.declined, acceptRate: x.asked ? Math.round((x.accepted / x.asked) * 1000) / 10 : 0,
                completed: x.completed, earnings: rupees(x.earningsPaise),
                ratings: x.ratings, avgRating: x.ratings ? Math.round((x.stars / x.ratings) * 10) / 10 : null,
                gaveBackAllTime: w?.cancelCount || 0,
            };
        }).sort((a, b) => b.completed - a.completed || b.earnings - a.earnings);
        ok(res, { from: rg.from, to: rg.to, rows });
    }));

    r.get('/reports/cancellations', need('sv_reports'), asyncHandler(async (req, res) => {
        const rg = range(req);
        const match = { status: 'cancelled', cancelledAt: { $gte: rg.start, $lt: rg.end } };
        const [summary, reasons, latest] = await Promise.all([
            SVBooking.aggregate([
                { $match: match },
                { $group: {
                    _id: { by: '$cancelledBy', stage: { $ifNull: ['$cancelFee.stage', 'free'] } }, n: { $sum: 1 },
                    feePaise: { $sum: { $ifNull: ['$cancelFee.amountPaise', 0] } },
                    feePaidPaise: sumIf({ $and: [{ $eq: ['$payment.status', 'paid'] }, { $in: ['$payment.method', ['online', 'cash']] }] }, { $ifNull: ['$finalPaise', 0] }),
                    waived: sumIf({ $eq: ['$payment.method', 'waived'] }, 1),
                } },
            ]),
            SVBooking.aggregate([
                { $match: { ...match, cancelReason: { $nin: ['', null] } } },
                { $group: { _id: { $toLower: '$cancelReason' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 },
            ]),
            SVBooking.find(match).sort({ cancelledAt: -1 }).limit(200).select('number service.name customer cancelledBy cancelReason cancelledAt cancelFee payment.status payment.method finalPaise').lean(),
        ]);
        const byWho = {}; const byStage = {};
        let total = 0; let feePaise = 0; let feePaidPaise = 0; let waived = 0;
        for (const s of summary) {
            const who = s._id.by || 'unknown';
            byWho[who] = (byWho[who] || 0) + s.n; byStage[s._id.stage] = (byStage[s._id.stage] || 0) + s.n;
            total += s.n; feePaise += s.feePaise; feePaidPaise += s.feePaidPaise; waived += s.waived;
        }
        ok(res, {
            from: rg.from, to: rg.to,
            totals: { cancelled: total, byWho, byStage, feesCharged: rupees(feePaise), feesPaid: rupees(feePaidPaise), feesWaived: waived },
            reasons: reasons.map((x) => ({ reason: x._id, count: x.n })),
            rows: latest.map((b) => ({
                id: String(b._id), number: b.number, service: b.service?.name || '', customer: b.customer?.name || '', phone: b.customer?.phone || '',
                by: b.cancelledBy || '', reason: b.cancelReason || '', at: b.cancelledAt, stage: b.cancelFee?.stage || 'free',
                fee: rupees(b.cancelFee?.amountPaise), feeStatus: b.cancelFee?.amountPaise ? (b.payment?.method === 'waived' ? 'waived' : b.payment?.status || 'pending') : '',
            })),
        });
    }));

    return r;
};
