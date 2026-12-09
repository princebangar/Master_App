import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { SVBooking, SVBookingRequest } from '../booking/booking.model.js';
import { SVWorker } from '../worker/worker.model.js';
import { presentBooking } from '../booking/bookings.service.js';
import { ok, parse, oid, qs, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Bookings (admin). Under /v1/services/admin, permission `sv_bookings`.
 *
 *   GET  /bookings               ?status= (one status, or "ongoing" = accepted..work_done) &search= (number, customer name or phone) &from= &to= (the booking's time) &page= &limit=
 *   GET  /bookings/:id           the booking, the worker, and every worker who was asked and what they answered
 *   POST /bookings/:id/cancel    { reason }   cancels a booking that is still searching or accepted (no charge to the customer)
 *   POST /bookings/:id/waive-fee { reason }   forgives the cancellation fee a customer has not paid yet
 *   GET  /reviews                ?stars= &workerId= &page= &limit=   customers' ratings of workers
 */
const STATUSES = ['searching', 'accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done', 'completed', 'cancelled', 'no_worker'];
// ?status=ongoing: a worker holds the job and it is not finished yet
const ONGOING = ['accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done'];
const reason = z.object({ reason: z.string().trim().min(3, 'Write a reason (at least 3 characters)').max(300) }).strip();
const date = (v) => { const d = new Date(qs({ v }, 'v', 40)); return Number.isNaN(d.getTime()) ? null : d; };

export const createBookingsAdminRouter = ({ dispatch, now = () => new Date() }) => {
    const r = express.Router();
    const row = (b, w) => ({
        ...presentBooking(b),
        customer: { id: String(b.customerId), name: b.customer?.name || '', phone: b.customer?.phone || '' },
        worker: w ? { id: String(w._id), name: w.name, phone: w.phone, photo: w.profilePhoto || '' } : null,
        wave: b.wave || 0, history: b.history || [],
    });

    r.get('/bookings', need('sv_bookings'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 30, max: 200 });
        const filter = {};
        const st = qs(req.query, 'status', 20);
        if (STATUSES.includes(st)) filter.status = st;
        else if (st === 'ongoing') filter.status = { $in: ONGOING };
        const s = searchRe(qs(req.query, 'search'));
        if (s) filter.$or = [{ number: s }, { 'customer.name': s }, { 'customer.phone': s }];
        const from = date(req.query.from); const to = date(req.query.to);
        if (from || to) filter.startsAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
        const [rows, total, counts] = await Promise.all([
            SVBooking.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), SVBooking.countDocuments(filter),
            SVBooking.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
        ]);
        const workers = new Map((await SVWorker.find({ _id: { $in: rows.filter((b) => b.workerId).map((b) => b.workerId) } }).select('name phone profilePhoto').lean()).map((w) => [String(w._id), w]));
        ok(res, { bookings: rows.map((b) => row(b, b.workerId ? workers.get(String(b.workerId)) : null)), total, page, limit, meta: metaOf(total, page, limit), counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
    }));

    r.get('/bookings/:id', need('sv_bookings'), asyncHandler(async (req, res) => {
        const b = await SVBooking.findById(oid(req.params.id, 'booking id')).lean();
        if (!b) throw ApiError.notFound('Booking not found');
        const reqs = await SVBookingRequest.find({ bookingId: b._id }).sort({ wave: 1, distanceKm: 1 }).lean();
        const ids = [...new Set([...reqs.map((x) => String(x.workerId)), ...(b.workerId ? [String(b.workerId)] : [])])];
        const workers = new Map((await SVWorker.find({ _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) } }).select('name phone profilePhoto').lean()).map((w) => [String(w._id), w]));
        const wl = b.workerId ? await SVWorker.findById(b.workerId).select('location lastSeenAt').lean() : null;
        const live = !!wl?.location?.coordinates && ['accepted', 'on_the_way', 'arrived', 'in_progress'].includes(b.status);
        ok(res, {
            booking: { ...row(b, b.workerId ? workers.get(String(b.workerId)) : null), workerLocation: live ? { lat: wl.location.coordinates[1], lng: wl.location.coordinates[0], at: wl.lastSeenAt || null } : null },
            asked: reqs.map((x) => ({ workerId: String(x.workerId), name: workers.get(String(x.workerId))?.name || '', phone: workers.get(String(x.workerId))?.phone || '', wave: x.wave, ring: !!x.ring, status: x.status, distanceKm: x.distanceKm, sentAt: x.sentAt, respondedAt: x.respondedAt })),
        });
    }));

    r.post('/bookings/:id/cancel', need('sv_bookings', 'write'), asyncHandler(async (req, res) => {
        const { reason: why } = parse(reason, req.body);
        const id = oid(req.params.id, 'booking id');
        const t = now();
        const done = await SVBooking.findOneAndUpdate(
            { _id: id, status: { $in: ['searching', 'accepted'] } },
            { $set: { status: 'cancelled', cancelledBy: 'admin', cancelReason: why, cancelledAt: t }, $push: { history: { status: 'cancelled', at: t, by: 'admin', note: why } } },
            { new: true },
        ).lean();
        if (!done) {
            const b = await SVBooking.findById(id).select('status').lean();
            if (!b) throw ApiError.notFound('Booking not found');
            throw ApiError.conflict(`This booking is ${b.status.replace(/_/g, ' ')}, so it cannot be cancelled here.`, { code: 'BAD_STATE' });
        }
        await dispatch.closeRequests(id, 'cancelled');
        await dispatch.tell('USER', done.customerId, { title: 'Booking cancelled', message: `Your ${done.service.name} booking was cancelled. ${why}`, category: 'sv_booking', dedupeKey: `sv-adm-cx-${id}`, data: { bookingId: String(id) } });
        if (done.workerId) await dispatch.tell('WORKER', done.workerId, { title: 'Booking cancelled', message: `${done.service.name} was cancelled.`, category: 'sv_job', dedupeKey: `sv-adm-cxw-${id}`, data: { bookingId: String(id), kind: 'sv_job' } });
        await recordAudit(req, 'svBooking.cancel', { entity: 'svBooking', entityId: id, after: { number: done.number, reason: why } });
        ok(res, { booking: row(done, null) }, 'Booking cancelled');
    }));

    r.post('/bookings/:id/waive-fee', need('sv_bookings', 'write'), asyncHandler(async (req, res) => {
        const { reason: why } = parse(reason, req.body);
        const id = oid(req.params.id, 'booking id');
        const done = await SVBooking.findOneAndUpdate(
            { _id: id, status: 'cancelled', finalPaise: { $gt: 0 }, 'payment.status': 'pending' },
            { $set: { 'payment.status': 'paid', 'payment.method': 'waived', 'payment.amountPaise': 0, 'payment.paidAt': now(), 'payment.settledAt': now() }, $push: { history: { status: 'fee_waived', at: now(), by: 'admin', note: why } } }, { new: true },
        ).lean();
        if (!done) {
            const b = await SVBooking.findById(id).select('status finalPaise payment').lean();
            if (!b) throw ApiError.notFound('Booking not found');
            throw ApiError.conflict(b.payment?.method === 'waived' ? 'This fee was already waived.' : 'There is no unpaid cancellation fee on this booking.', { code: 'BAD_STATE' });
        }
        await dispatch.tell('USER', done.customerId, { title: 'Cancellation fee waived', message: `The fee on booking ${done.number} was waived. ${why}`, category: 'sv_booking', dedupeKey: `sv-waive-${id}`, data: { bookingId: String(id) } });
        await recordAudit(req, 'svBooking.waiveFee', { entity: 'svBooking', entityId: id, after: { number: done.number, feePaise: done.finalPaise, reason: why } });
        ok(res, { booking: row(done, null) }, 'Fee waived');
    }));

    r.get('/reviews', need('sv_bookings'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 30, max: 100 });
        const filter = { 'rating.at': { $ne: null } };
        const stars = Number.parseInt(qs(req.query, 'stars', 2), 10);
        if (stars >= 1 && stars <= 5) filter['rating.stars'] = stars;
        const wid = qs(req.query, 'workerId', 40);
        if (wid) filter.workerId = oid(wid, 'worker id');
        const [rows, total, avg] = await Promise.all([
            SVBooking.find(filter).sort({ 'rating.at': -1 }).skip(skip).limit(limit).lean(), SVBooking.countDocuments(filter),
            SVBooking.aggregate([{ $match: filter }, { $group: { _id: null, avg: { $avg: '$rating.stars' } } }]),
        ]);
        const ws = new Map((await SVWorker.find({ _id: { $in: rows.map((b) => b.workerId).filter(Boolean) } }).select('name phone').lean()).map((w) => [String(w._id), w]));
        ok(res, {
            reviews: rows.map((b) => ({ bookingId: String(b._id), number: b.number, service: b.service.name, customer: b.customer?.name || '', worker: ws.get(String(b.workerId))?.name || '', workerId: String(b.workerId || ''), stars: b.rating.stars, comment: b.rating.comment || '', at: b.rating.at })),
            total, page, limit, average: avg[0]?.avg ? Math.round(avg[0].avg * 10) / 10 : null,
        });
    }));

    return r;
};
