import { fixTime, tooOld, accuracyOf } from '../../../../core/tracking/locationRules.js';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { haversineKm } from '../../../../core/zones/geo.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { SVService, SVCategory } from '../catalog/catalog.models.js';
import { createPublicCatalog } from '../catalog/publicCatalog.js';
import { SVWorker } from '../worker/worker.model.js';
import { ratingOf } from '../worker/worker.service.js';
import { getSettings } from '../settings/settings.model.js';
import { SVBooking, SVBookingRequest, HOLDING, OPEN } from './booking.model.js';
import { isBlocked } from '../customers/customerBlock.model.js';
import { bookingSlots, lastBookableMs, scheduleRules, windowEndFor } from './slots.js';

/**
 * Bookings, from the customer's side and from the worker's side. Money in rupees on the wire, paise inside.
 *
 * CUSTOMER   create (instant or for a later time), list, one, cancel (free until the worker is on the way: later cancels carry the
 *            admin's charge and come with the cancel slice).
 * WORKER     go online / offline with a place, report the place, see the jobs asked of them, accept or pass, list their own jobs.
 *
 * A booking is created `searching` and the first group of workers is asked at once (dispatch.advance); the sweep job asks the next ones.
 * Payment is "pay the worker after the service" for now; online payment arrives with the payment slice.
 */
const MIN_LEAD_MS = 30 * 60_000; // a booking for later must be at least this far ahead ...
// ... and at most to the end of the admin's last bookable day (settings.bookingDaysAhead, see slots.js)
const MAX_SEARCHING = 3; // open searches one customer may have at once
const STAGE_OF = { accepted: 'accepted', on_the_way: 'onTheWay', arrived: 'arrived' }; // which of the admin's cancel charges applies
const TRAVEL_KMH = 25; // city speed used for the arrival estimate (a straight line x 1.4 stands in for the road)
const ROAD_FACTOR = 1.4;
const STALE_MS = 90_000; // the worker's place is called old when it is older than this

const num = (min, max) => z.number().finite().min(min).max(max);
const createSchema = z.object({
    serviceId: z.string().regex(/^[a-f\d]{24}$/i, 'Choose a service'),
    quantity: z.number().int().min(1).max(100).default(1),
    address: z.object({ text: z.string().trim().min(3, 'Enter the address').max(300), lat: num(-90, 90), lng: num(-180, 180) }).strict(),
    scheduledFor: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
}).strip();
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(`${r.error.issues[0].path.length ? `${r.error.issues[0].path.join('.')}: ` : ''}${r.error.issues[0].message}`);
    return r.data;
};
const pointFrom = (body) => {
    const { lat, lng } = parse(z.object({ lat: num(-90, 90), lng: num(-180, 180) }).strip(), body); // both are required: a missing one is a 400
    return { lat, lng };
};
const code = () => `SV${new Date().toISOString().slice(2, 10).replace(/-/g, '')}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

const money = (paise) => paise / 100;
export const newCode = () => String(crypto.randomInt(1000, 10000));
const approvedExtras = (b) => (b.extras || []).filter((e) => e.status === 'approved').reduce((n, e) => n + e.amountPaise, 0);
/** The code the customer needs RIGHT NOW (never both, never to anyone but the customer): start until the work begins, completion once it is done. */
const dueCodes = (b) => (b.codes ? { start: ['accepted', 'on_the_way', 'arrived'].includes(b.status) ? b.codes.start : null, completion: b.status === 'work_done' ? b.codes.completion : null } : null);
export const presentBooking = (b, { worker = null, forWorker = false, request = null } = {}) => ({
    id: String(b._id), number: b.number, status: b.status, instant: !!b.instant, scheduledFor: b.scheduledFor || null, scheduledUntil: b.scheduledUntil || null, startsAt: b.startsAt, endsAt: b.endsAt,
    service: { id: String(b.service.id), name: b.service.name, categoryName: b.service.categoryName || '', image: b.service.image || '', unitPrice: money(b.service.unitPricePaise), durationMinutes: b.service.durationMinutes },
    quantity: b.quantity, total: money(b.totalPaise), paymentMethod: b.paymentMethod,
    address: { text: b.address.text, lat: b.address.lat, lng: b.address.lng },
    createdAt: b.createdAt, searchExpiresAt: b.searchExpiresAt, acceptedAt: b.acceptedAt || null,
    cancelledBy: b.cancelledBy || '', cancelReason: b.cancelReason || '', cancelledAt: b.cancelledAt || null,
    onTheWayAt: b.onTheWayAt || null, arrivedAt: b.arrivedAt || null, startedAt: b.startedAt || null, workDoneAt: b.workDoneAt || null, completedAt: b.completedAt || null,
    extras: (b.extras || []).map((e) => ({ id: String(e._id), title: e.title, amount: money(e.amountPaise), status: e.status, at: e.at, respondedAt: e.respondedAt || null })),
    payment: { status: b.payment?.status || 'pending', method: b.payment?.method || '', amount: b.payment?.amountPaise != null ? money(b.payment.amountPaise) : null, paidAt: b.payment?.paidAt || null },
    extrasTotal: money(approvedExtras(b)), finalTotal: money(b.finalPaise ?? (['cancelled', 'no_worker'].includes(b.status) ? 0 : b.totalPaise + approvedExtras(b))),
    cancelFee: b.cancelFee ? { stage: b.cancelFee.stage, amount: money(b.cancelFee.amountPaise) } : null,
    rating: b.rating?.at ? { stars: b.rating.stars, comment: b.rating.comment || '', at: b.rating.at } : null,
    ...(forWorker ? {} : { codes: dueCodes(b) }),
    ...(forWorker
        // the customer's contact is shared only once the worker holds the job
        // `earning`: what the worker keeps and what the platform took, once the payment is settled (shown in the worker's job list and earnings)
        ? { customer: HOLDING.includes(b.status) ? { name: b.customer?.name || '', phone: b.customer?.phone || '' } : null, ring: !!request?.ring, distanceKm: request?.distanceKm ?? null, earning: b.payment?.workerPaise != null ? { worker: money(b.payment.workerPaise), commission: money(b.payment.commissionPaise || 0) } : null }
        : { worker: worker ? { id: String(worker._id), name: worker.name, phone: worker.phone, photo: worker.profilePhoto || '', rating: ratingOf(worker), ratingCount: worker.ratingCount || 0 } : null }),
});

export const createBookings = ({ dispatch, catalog = createPublicCatalog(), now = () => new Date() } = {}) => {
    // ------------------------------------------------------------------ customer
    const create = async (customerId, rawBody) => {
        const f = parse(createSchema, rawBody);
        if (await isBlocked(customerId)) throw ApiError.forbidden('Your account cannot book home services right now. Please contact support.', { code: 'CUSTOMER_BLOCKED' });
        const point = { lat: f.address.lat, lng: f.address.lng };
        const { serviceable, message } = await catalog.one(f.serviceId, point); // 404 for a switched-off service
        if (!serviceable) throw ApiError.badRequest(message || 'This service is not offered at your location.', { code: 'NOT_SERVICEABLE' });
        const svc = await SVService.findOne({ _id: f.serviceId, status: 'active', deletedAt: null }).lean();
        if (!svc) throw ApiError.notFound('This service is not available');
        if (f.quantity > (svc.maxQuantity || 10)) throw ApiError.badRequest(`You can book at most ${svc.maxQuantity || 10} at a time.`, { code: 'QUANTITY' });

        const t = now();
        const settings = await getSettings();
        const scheduled = f.scheduledFor ? new Date(f.scheduledFor) : null;
        if (scheduled) {
            if (scheduled.getTime() < t.getTime() + MIN_LEAD_MS) throw ApiError.badRequest('Pick a time at least 30 minutes from now.', { code: 'TOO_SOON' });
            if (scheduled.getTime() > lastBookableMs(settings, t.getTime())) throw ApiError.badRequest(`You can book up to ${scheduleRules(settings).daysAhead} days ahead.`, { code: 'TOO_FAR' });
        }
        // a cancellation fee that was never paid comes first: it is what stops a customer cancelling at the door again and again
        const owed = await SVBooking.findOne({ customerId: oid(customerId), status: 'cancelled', finalPaise: { $gt: 0 }, 'payment.status': 'pending' }).select('finalPaise number').lean();
        if (owed) throw ApiError.conflict(`Please pay your cancellation fee of ₹${owed.finalPaise / 100} (booking ${owed.number}) before booking again.`, { code: 'UNPAID_FEE', details: { bookingId: String(owed._id), amount: owed.finalPaise / 100 } });
        if ((await SVBooking.countDocuments({ customerId: oid(customerId), status: 'searching' })) >= MAX_SEARCHING) {
            throw ApiError.tooMany('You already have a few bookings looking for a professional. Wait for them, or cancel one.', { code: 'TOO_MANY_OPEN' });
        }
        const [where, customer, cat] = await Promise.all([
            catalog.place(point), Customer.findById(customerId).select('name phone').lean(),
            SVCategory.findById(svc.categoryId).select('name').lean(),
        ]);
        const startsAt = scheduled || t;
        const endsAt = new Date(startsAt.getTime() + svc.durationMinutes * f.quantity * 60_000);
        const base = {
            customerId: oid(customerId), customer: { name: customer?.name || '', phone: customer?.phone || '' },
            service: { id: svc._id, name: svc.name, categoryName: cat?.name || '', image: svc.image || '', unitPricePaise: svc.pricePaise, durationMinutes: svc.durationMinutes },
            quantity: f.quantity, totalPaise: svc.pricePaise * f.quantity,
            address: { text: f.address.text, lat: point.lat, lng: point.lng, location: { type: 'Point', coordinates: [point.lng, point.lat] } },
            zoneId: where.zone?._id || null, instant: !scheduled, scheduledFor: scheduled, scheduledUntil: scheduled ? windowEndFor(settings, scheduled) : null, startsAt, endsAt, paymentMethod: 'cash',
            status: 'searching', searchExpiresAt: new Date(t.getTime() + settings.maxSearchMinutes * 60_000),
            rules: { waveSeconds: settings.waveSeconds, slotBufferMinutes: settings.slotBufferMinutes, commissionPercent: settings.commissionPercent, cancelCharges: JSON.parse(JSON.stringify(settings.cancelCharges || {})) },
            history: [{ status: 'searching', at: t, by: 'customer' }],
            codes: { start: newCode(), completion: newCode() },
        };
        let booking;
        for (let i = 0; !booking; i += 1) {
            try { booking = await SVBooking.create({ ...base, number: code() }); } catch (err) {
                if (err?.code !== 11000 || i >= 4) throw err; // a clash of booking numbers: draw another
            }
        }
        await dispatch.advance(booking._id).catch(() => {}); // the first group is asked now; a failure here is picked up by the sweep
        return presentBooking((await SVBooking.findById(booking._id).lean()));
    };

    const withWorker = async (b) => presentBooking(b, { worker: b.workerId ? await SVWorker.findById(b.workerId).select('name phone profilePhoto ratingSum ratingCount').lean() : null });

    const list = async (customerId, { scope, limit = 30 } = {}) => {
        const filter = { customerId: oid(customerId) };
        if (scope === 'active') filter.$or = [{ status: { $in: OPEN } }, { status: 'cancelled', finalPaise: { $gt: 0 }, 'payment.status': 'pending' }]; // a late-cancelled booking stays until its fee is paid
        else if (scope === 'past') filter.$or = [{ status: { $in: ['completed', 'no_worker'] } }, { status: 'cancelled', $or: [{ finalPaise: null }, { 'payment.status': 'paid' }] }];
        const rows = await SVBooking.find(filter).sort({ createdAt: -1 }).limit(Math.min(Math.max(limit, 1), 100)).lean();
        const ids = [...new Set(rows.filter((r) => r.workerId).map((r) => String(r.workerId)))];
        const workers = new Map((await SVWorker.find({ _id: { $in: ids } }).select('name phone profilePhoto ratingSum ratingCount').lean()).map((w) => [String(w._id), w]));
        return rows.map((r) => presentBooking(r, { worker: r.workerId ? workers.get(String(r.workerId)) : null }));
    };

    const loadMine = async (customerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid booking id');
        const b = await SVBooking.findOne({ _id: id, customerId: oid(customerId) }).select('+codes').lean();
        if (!b) throw ApiError.notFound('Booking not found');
        return b;
    };
    const one = async (customerId, id) => {
        let b = await loadMine(customerId, id);
        // a booking made before codes existed gets its codes the first time it is looked at while it needs them
        if (!b.codes && ['accepted', 'on_the_way', 'arrived', 'in_progress', 'work_done'].includes(b.status)) {
            await SVBooking.updateOne({ _id: b._id, codes: { $exists: false } }, { $set: { codes: { start: newCode(), completion: newCode() } } });
            b = await loadMine(customerId, id);
        }
        return withWorker(b);
    };

    /**
     * What cancelling costs RIGHT NOW. Free while still searching. After a worker accepted it depends on how far they have come:
     * accepted / on the way / at the door each have the admin's charge (flat rupees or a percent of the booking price, never more than the
     * price). The charges are the ones copied onto the booking when it was made. Once the work has started it cannot be cancelled here.
     */
    const quoteOf = (b) => {
        if (b.status === 'searching') return { allowed: true, stage: 'searching', chargePaise: 0 };
        const stage = STAGE_OF[b.status];
        if (!stage) return { allowed: false, stage: '', chargePaise: 0, reason: ['in_progress', 'work_done'].includes(b.status) ? 'The work has already started, so it cannot be cancelled here. Please contact support.' : 'This booking has already ended.' };
        const rule = b.rules?.cancelCharges?.[stage] || { type: 'flat', value: 0 };
        const raw = rule.type === 'percent' ? Math.round((b.totalPaise * Math.min(100, Math.max(0, Number(rule.value) || 0))) / 100) : Math.round(Number(rule.value) || 0);
        return { allowed: true, stage, chargePaise: Math.min(b.totalPaise, Math.max(0, raw)) };
    };
    const presentQuote = (q) => ({ allowed: q.allowed, stage: q.stage, charge: money(q.chargePaise), reason: q.reason || '' });

    const cancelQuote = async (customerId, id) => presentQuote(quoteOf(await loadMine(customerId, id)));

    /** `body`: { reason?, chargeAmount? }. When there is a charge the customer must send the amount they were shown; if it has changed since, nothing is cancelled. */
    const cancel = async (customerId, id, body = {}) => {
        const b0 = await loadMine(customerId, id);
        if (b0.status === 'cancelled') return withWorker(b0); // a repeat tap
        const q = quoteOf(b0);
        if (!q.allowed) throw ApiError.conflict(q.reason, { code: 'CANNOT_CANCEL' });
        const shown = body?.chargeAmount === undefined || body?.chargeAmount === null ? 0 : Math.round(Number(body.chargeAmount) * 100);
        if (!Number.isFinite(shown) || shown !== q.chargePaise) {
            throw ApiError.conflict(q.chargePaise ? `Cancelling now costs ₹${money(q.chargePaise)}.` : 'The cancellation charge has changed.', { code: 'CHARGE_CHANGED', details: { quote: presentQuote(q) } });
        }
        const t = now();
        const note = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
        const fee = q.chargePaise > 0;
        // only from the stage the customer was quoted: if the worker moved on meanwhile, the price may differ, so nothing is cancelled
        const done = await SVBooking.findOneAndUpdate(
            { _id: b0._id, customerId: oid(customerId), status: b0.status },
            { $set: { status: 'cancelled', cancelledBy: 'customer', cancelReason: note, cancelledAt: t, ...(fee ? { finalPaise: q.chargePaise, cancelFee: { stage: q.stage, amountPaise: q.chargePaise } } : {}) }, $push: { history: { status: 'cancelled', at: t, by: 'customer', note } } },
            { new: true },
        ).lean();
        if (!done) {
            const cur = await SVBooking.findOne({ _id: b0._id, customerId: oid(customerId) }).lean();
            if (cur.status === 'cancelled') return withWorker(cur);
            const q2 = quoteOf(cur);
            throw ApiError.conflict(q2.allowed ? `Things changed: cancelling now costs ₹${money(q2.chargePaise)}.` : q2.reason, { code: q2.allowed ? 'CHARGE_CHANGED' : 'CANNOT_CANCEL', details: { quote: presentQuote(q2) } });
        }
        await dispatch.closeRequests(done._id, 'cancelled');
        if (b0.workerId) {
            await dispatch.tell('WORKER', b0.workerId, { title: 'Booking cancelled', message: fee ? `${done.service.name} was cancelled by the customer. A cancellation fee of ₹${money(q.chargePaise)} is due to you: collect it in cash, or the customer pays it in the app.` : `${done.service.name} was cancelled by the customer.`, category: 'sv_job', dedupeKey: `sv-cx-${done._id}`, data: { bookingId: String(done._id), kind: 'sv_job' } });
        }
        return withWorker(done);
    };

    /** The customer rates the worker, once, after the job is completed. The booking and the worker's totals change together or not at all. */
    const rate = async (customerId, id, body) => {
        const f = parse(z.object({ stars: z.number().int().min(1, 'Choose 1 to 5 stars').max(5, 'Choose 1 to 5 stars'), comment: z.string().trim().max(300).optional().default('') }).strip(), body);
        const b0 = await loadMine(customerId, id);
        if (b0.status !== 'completed') throw ApiError.conflict('You can rate once the job is completed.', { code: 'NOT_DONE' });
        if (b0.rating?.at) {
            if (b0.rating.stars === f.stars && (b0.rating.comment || '') === f.comment) return withWorker(b0); // a repeat tap
            throw ApiError.conflict('You have already rated this job.', { code: 'ALREADY_RATED' });
        }
        const session = await mongoose.startSession();
        let applied = false;
        try {
            await session.withTransaction(async () => {
                applied = false;
                const b = await SVBooking.findOneAndUpdate(
                    { _id: b0._id, customerId: oid(customerId), status: 'completed', 'rating.at': null },
                    { $set: { rating: { stars: f.stars, comment: f.comment, at: now() } } }, { new: true, session },
                ).lean();
                if (!b) return;
                await SVWorker.updateOne({ _id: b.workerId }, { $inc: { ratingSum: f.stars, ratingCount: 1 } }, { session });
                applied = true;
            });
        } finally { await session.endSession(); }
        const cur = await loadMine(customerId, id);
        if (!applied && !(cur.rating?.at && cur.rating.stars === f.stars)) throw ApiError.conflict('You have already rated this job.', { code: 'ALREADY_RATED' });
        if (applied && b0.workerId) await dispatch.tell('WORKER', b0.workerId, { title: `You got ${f.stars} star${f.stars > 1 ? 's' : ''}`, message: f.comment || `${b0.service.name}: thank you for the good work.`, category: 'sv_job', dedupeKey: `sv-rate-${b0._id}`, data: { bookingId: String(b0._id), kind: 'sv_job' } });
        return withWorker(cur);
    };

    /**
     * Where the worker is, for the customer, only while the worker is coming (on the way or at the door). Before that the worker's place is
     * nobody's business, and once the work has begun there is nothing to follow. Returns only a point and an estimate: no phone, no name.
     */
    const tracking = async (customerId, id) => {
        const b = await loadMine(customerId, id);
        const live = !!b.workerId && ['on_the_way', 'arrived'].includes(b.status);
        if (!live) return { visible: false, status: b.status, worker: null, destination: { lat: b.address.lat, lng: b.address.lng } };
        const w = await SVWorker.findById(b.workerId).select('location lastSeenAt locationAt').lean();
        const seen = w?.locationAt || w?.lastSeenAt || null; // the position's own time (older records only know when the app was heard from)
        const dest = { lat: b.address.lat, lng: b.address.lng };
        const c = w?.location?.coordinates;
        if (!c) return { visible: true, status: b.status, worker: null, destination: dest, distanceKm: null, etaMinutes: null, estimate: true };
        const roadKm = haversineKm(c[1], c[0], dest.lat, dest.lng) * ROAD_FACTOR;
        return {
            visible: true, status: b.status, destination: dest, estimate: true,
            worker: { lat: c[1], lng: c[0], updatedAt: seen, ageSeconds: seen ? Math.max(0, Math.round((now().getTime() - new Date(seen).getTime()) / 1000)) : null, stale: !seen || now().getTime() - new Date(seen).getTime() > STALE_MS },
            distanceKm: Math.round(roadKm * 10) / 10,
            etaMinutes: b.status === 'arrived' ? 0 : Math.max(1, Math.round((roadKm / TRAVEL_KMH) * 60)),
        };
    };

    // ------------------------------------------------------------------ worker
    const touch = (workerId, set = {}) => SVWorker.updateOne({ _id: oid(workerId) }, { $set: { lastSeenAt: now(), ...set } });
    /** The position fields of a fix, stamped with when it was taken; nothing for a fix too old to mean anything. */
    const spot = (body) => {
        const p = pointFrom(body);
        if (tooOld(body.ageMs)) return {};
        return { location: { type: 'Point', coordinates: [p.lng, p.lat] }, locationAt: fixTime(now(), body.ageMs), locationAccuracy: accuracyOf(body.accuracy) };
    };
    /** A fix from the app's background location service. True while this worker still wants positions (online, or on the way to a job). */
    const backgroundLocation = async (workerId, fix) => {
        const w = await SVWorker.findOne({ _id: oid(workerId), status: 'approved', deletedAt: null }).select('isOnline').lean();
        if (!w) return false;
        if (!w.isOnline && !(await SVBooking.exists({ workerId: oid(workerId), status: { $in: ['on_the_way', 'arrived'] } }))) return false;
        await touch(workerId, spot({ lat: fix.latitude, lng: fix.longitude, accuracy: fix.accuracy, ageMs: fix.ageMs }));
        return true;
    };

    const setOnline = async (workerId, body) => {
        const online = parse(z.object({ online: z.boolean() }).passthrough(), body).online;
        if (online) await touch(workerId, { isOnline: true, ...spot(body) }); // going online needs a place: nearest-first needs one
        else await SVWorker.updateOne({ _id: oid(workerId) }, { $set: { isOnline: false, lastSeenAt: now() } });
        const w = await SVWorker.findById(workerId).select('isOnline').lean();
        return { online: !!w?.isOnline };
    };
    const heartbeat = async (workerId, body) => { await touch(workerId, body && body.lat !== undefined ? spot(body) : {}); return null; };

    const requests = async (workerId) => {
        await touch(workerId);
        const reqs = await SVBookingRequest.find({ workerId: oid(workerId), status: 'sent' }).sort({ sentAt: -1 }).limit(50).lean();
        if (!reqs.length) return { online: !!(await SVWorker.exists({ _id: workerId, isOnline: true })), requests: [] };
        const bookings = new Map((await SVBooking.find({ _id: { $in: reqs.map((r) => r.bookingId) }, status: 'searching' }).lean()).map((b) => [String(b._id), b]));
        return {
            online: !!(await SVWorker.exists({ _id: workerId, isOnline: true })),
            requests: reqs.filter((r) => bookings.has(String(r.bookingId))).map((r) => presentBooking(bookings.get(String(r.bookingId)), { forWorker: true, request: r })),
        };
    };
    const mine = async (workerId, scope) => {
        const filter = { workerId: oid(workerId) };
        if (scope === 'past') filter.$or = [{ status: 'cancelled', $or: [{ finalPaise: null }, { 'payment.status': 'paid' }] }, { status: 'completed', 'payment.status': 'paid' }];
        else { delete filter.status; filter.$or = [{ status: { $in: HOLDING } }, { status: 'completed', 'payment.status': 'pending' }, { status: 'cancelled', finalPaise: { $gt: 0 }, 'payment.status': 'pending' }]; } // a finished job (or a cancellation fee) stays until it is paid
        const rows = await SVBooking.find(filter).sort(scope === 'past' ? { updatedAt: -1 } : { startsAt: 1 }).limit(60).lean();
        return rows.map((b) => presentBooking(b, { forWorker: true }));
    };
    const takeJob = async (workerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid job id');
        return presentBooking(await dispatch.accept(workerId, id), { forWorker: true });
    };
    const passJob = async (workerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid job id');
        return dispatch.decline(workerId, id);
    };

    /** The days and arrival windows the booking screen offers (admin settings; India time). */
    const slots = async () => {
        const settings = await getSettings();
        return { daysAhead: scheduleRules(settings).daysAhead, days: bookingSlots(settings, now().getTime(), MIN_LEAD_MS) };
    };

    return { create, slots, list, one, cancel, cancelQuote, rate, tracking, backgroundLocation, setOnline, heartbeat, requests, mine, takeJob, passJob };
};
