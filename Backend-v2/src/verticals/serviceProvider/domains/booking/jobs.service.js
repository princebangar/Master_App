import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { safeSignatureEqual } from '../../../../platform/util/safeCompare.js';
import { SVBooking } from './booking.model.js';
import { presentBooking, newCode } from './bookings.service.js';
import { SVBookingRequest } from './booking.model.js';
import { SVWorker } from '../worker/worker.model.js';
import { getSettings } from '../settings/settings.model.js';
import { config } from '../../../../platform/config/env.js';

/**
 * Doing the job, from the worker's side, and the customer's say on extra work.
 *
 *   accepted -> on_the_way -> arrived -> in_progress -> work_done -> completed
 *
 *   on-the-way   the worker leaves. A job for later cannot be started more than 90 minutes before its time.
 *   arrived      the worker is at the address.
 *   start        needs the customer's START code (4 digits, shown in the customer's app from the moment a worker accepts).
 *   extra        while the work is in progress the worker may add extra work with its price; it is charged only if the customer approves.
 *   work-done    the worker says the work is finished; not while an extra is still waiting for the customer.
 *   complete     needs the customer's COMPLETION code (shown in the customer's app once the work is done). The job ends and its final
 *                price (the booking's price plus approved extras) is fixed.
 *
 * Every step is ONE conditional update ("only from this state, only for this worker"), so a double tap or two devices cannot move a job twice;
 * a repeated tap on a step that is already done simply answers the job as it is. Five wrong codes lock the codes of that booking for 15 minutes.
 */
const EARLY_MS = 90 * 60_000; // a scheduled job may be started this long before its time
const MAX_EXTRAS = 10;
const MAX_WRONG = 5;
const LOCK_MS = 15 * 60_000;
const MAX_EXTRA_RUPEES = 50_000;
const LABEL = { searching: 'still being offered', accepted: 'accepted', on_the_way: 'on the way', arrived: 'at the address', in_progress: 'in progress', work_done: 'finished, waiting for the customer\'s code', completed: 'completed', cancelled: 'cancelled', no_worker: 'ended' };

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const money = z.union([z.number(), z.string().trim().regex(/^\d{1,6}(\.\d{1,2})?$/, 'Enter an amount with at most two decimals')]).transform(Number)
    .refine((n) => Number.isFinite(n) && n > 0 && n <= MAX_EXTRA_RUPEES && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, `Enter an amount from 1 to ${MAX_EXTRA_RUPEES}`);
const extraSchema = z.object({ title: z.string().trim().min(3, 'Say what the extra work is').max(100), amount: money }).strip();
const codeSchema = z.object({ code: z.string().trim().regex(/^\d{4}$/, 'The code is 4 digits') }).strip();
const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(`${r.error.issues[0].path.length ? `${r.error.issues[0].path.join('.')}: ` : ''}${r.error.issues[0].message}`);
    return r.data;
};

export const createJobs = ({ dispatch, now = () => new Date() } = {}) => {
    const tell = (type, id, spec) => dispatch.tell(type, id, spec);
    const present = (b) => presentBooking(b, { forWorker: true });

    /** The worker's own job, or the right error. */
    const mine = async (workerId, id) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid job id');
        const b = await SVBooking.findOne({ _id: id, workerId: oid(workerId) }).lean();
        if (!b) throw ApiError.notFound('Job not found');
        return b;
    };
    const stuck = (b) => ApiError.conflict(`This job is ${LABEL[b.status] || b.status}.`, { code: 'BAD_STATE', details: { status: b.status } });

    /** Moves a job `from` one of the states `to` another, once. A repeat of a step already taken answers the job as it is. */
    const move = async (workerId, id, from, to, set = {}) => {
        const b0 = await mine(workerId, id);
        const t = now();
        const done = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), status: { $in: [].concat(from) } },
            { $set: { status: to, ...set }, $push: { history: { status: to, at: t, by: 'worker' } } },
            { new: true },
        ).lean();
        if (done) return done;
        const b = await SVBooking.findById(b0._id).lean();
        if (b.status === to) return b;
        throw stuck(b);
    };

    /** Checks a code. Wrong ones are counted; the fifth locks the codes of this booking for a while. */
    const checkCode = async (b, kind, code) => {
        const t = now();
        if (!config.otp?.relaxedLimits && b.otpLockedUntil && new Date(b.otpLockedUntil) > t) throw ApiError.tooMany('Too many wrong codes. Try again in a few minutes, or ask the customer to contact support.', { code: 'CODE_LOCKED' });
        const full = await SVBooking.findById(b._id).select('+codes').lean();
        const right = full?.codes?.[kind];
        if (right && safeSignatureEqual(String(right), String(code))) return;
        const upd = await SVBooking.findOneAndUpdate({ _id: b._id }, { $inc: { [`otpFails.${kind}`]: 1 } }, { new: true }).select('otpFails').lean();
        if (!config.otp?.relaxedLimits && (upd?.otpFails?.[kind] || 0) >= MAX_WRONG) {
            await SVBooking.updateOne({ _id: b._id }, { $set: { [`otpFails.${kind}`]: 0, otpLockedUntil: new Date(t.getTime() + LOCK_MS) } });
            throw ApiError.tooMany('Too many wrong codes. Try again in a few minutes, or ask the customer to contact support.', { code: 'CODE_LOCKED' });
        }
        throw ApiError.badRequest('That code is not right. Ask the customer to check it in their app.', { code: 'WRONG_CODE' });
    };

    const onTheWay = async (workerId, id) => {
        const b0 = await mine(workerId, id);
        if (b0.status === 'accepted' && new Date(b0.startsAt).getTime() - now().getTime() > EARLY_MS) {
            throw ApiError.conflict('This job is for later. You can set off up to 90 minutes before its time.', { code: 'TOO_EARLY' });
        }
        const b = await move(workerId, id, 'accepted', 'on_the_way', { onTheWayAt: now() });
        if (b.status === 'on_the_way' && !b0.onTheWayAt) await tell('USER', b.customerId, { title: 'Your professional is on the way', message: `${b.service.name}: they have set off.`, category: 'sv_booking', dedupeKey: `sv-otw-${b._id}`, data: { bookingId: String(b._id) } });
        return present(b);
    };

    const arrived = async (workerId, id) => {
        const b0 = await mine(workerId, id);
        const b = await move(workerId, id, 'on_the_way', 'arrived', { arrivedAt: now() });
        if (b.status === 'arrived' && !b0.arrivedAt) await tell('USER', b.customerId, { title: 'Your professional has arrived', message: 'Share your start code with them so the work can begin.', category: 'sv_booking', dedupeKey: `sv-arr-${b._id}`, data: { bookingId: String(b._id) } });
        return present(b);
    };

    const start = async (workerId, id, body) => {
        const { code } = parse(codeSchema, body);
        const b0 = await mine(workerId, id);
        if (b0.status === 'in_progress') return present(b0); // a repeat tap
        if (b0.status !== 'arrived') throw stuck(b0);
        await checkCode(b0, 'start', code);
        const b = await move(workerId, id, 'arrived', 'in_progress', { startedAt: now(), 'otpFails.start': 0 });
        return present(b);
    };

    /** The worker adds extra work; it waits for the customer. */
    const addExtra = async (workerId, id, body) => {
        const f = parse(extraSchema, body);
        const b0 = await mine(workerId, id);
        const extra = { _id: new mongoose.Types.ObjectId(), title: f.title, amountPaise: Math.round(f.amount * 100), status: 'pending', at: now() };
        const b = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), status: 'in_progress', [`extras.${MAX_EXTRAS - 1}`]: { $exists: false } },
            { $push: { extras: extra } }, { new: true },
        ).lean();
        if (!b) {
            const cur = await SVBooking.findById(b0._id).lean();
            if (cur.status !== 'in_progress') throw ApiError.conflict('Extra work can be added only while the work is in progress.', { code: 'BAD_STATE', details: { status: cur.status } });
            throw ApiError.badRequest(`At most ${MAX_EXTRAS} extra items can be added to one job.`, { code: 'TOO_MANY_EXTRAS' });
        }
        await tell('USER', b.customerId, { title: 'Extra work needs your approval', message: `${f.title}: ₹${f.amount}. Open the booking to approve or decline.`, category: 'sv_booking', dedupeKey: `sv-xtra-${b._id}-${extra._id}`, data: { bookingId: String(b._id) } });
        return present(b);
    };

    const withdrawExtra = async (workerId, id, extraId) => {
        if (!isId(extraId)) throw ApiError.badRequest('Invalid extra id');
        const b0 = await mine(workerId, id);
        const b = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), extras: { $elemMatch: { _id: oid(extraId), status: 'pending' } } },
            { $set: { 'extras.$.status': 'withdrawn', 'extras.$.respondedAt': now() } }, { new: true },
        ).lean();
        if (!b) {
            if ((b0.extras || []).some((e) => String(e._id) === extraId && e.status === 'withdrawn')) return present(b0); // a repeat tap
            throw ApiError.conflict('That extra has already been answered.', { code: 'BAD_STATE' });
        }
        return present(b);
    };

    const workDone = async (workerId, id) => {
        const b0 = await mine(workerId, id);
        if (b0.status === 'in_progress' && (b0.extras || []).some((e) => e.status === 'pending')) {
            throw ApiError.conflict('An extra is still waiting for the customer. Wait for their answer, or take it back.', { code: 'EXTRA_PENDING' });
        }
        const done = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), status: 'in_progress', extras: { $not: { $elemMatch: { status: 'pending' } } } },
            { $set: { status: 'work_done', workDoneAt: now() }, $push: { history: { status: 'work_done', at: now(), by: 'worker' } } }, { new: true },
        ).lean();
        if (done) {
            await tell('USER', done.customerId, { title: 'Work finished', message: 'Share your completion code with the professional to close the job.', category: 'sv_booking', dedupeKey: `sv-done-${done._id}`, data: { bookingId: String(done._id) } });
            return present(done);
        }
        const b = await SVBooking.findById(b0._id).lean();
        if (b.status === 'work_done') return present(b);
        throw stuck(b);
    };

    const complete = async (workerId, id, body) => {
        const { code } = parse(codeSchema, body);
        const b0 = await mine(workerId, id);
        if (b0.status === 'completed') return present(b0);
        if (b0.status !== 'work_done') throw stuck(b0);
        await checkCode(b0, 'completion', code);
        const t = now();
        const approved = (b0.extras || []).filter((e) => e.status === 'approved').reduce((n, e) => n + e.amountPaise, 0);
        const done = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), status: 'work_done' },
            { $set: { status: 'completed', completedAt: t, finalPaise: b0.totalPaise + approved, 'otpFails.completion': 0 }, $push: { history: { status: 'completed', at: t, by: 'worker' } } }, { new: true },
        ).lean();
        const b = done || (await SVBooking.findById(b0._id).lean());
        if (!done && b.status !== 'completed') throw stuck(b);
        if (done) await tell('USER', done.customerId, { title: 'Job completed', message: `${done.service.name} is done. Total ₹${done.finalPaise / 100}. Please pay the professional.`, category: 'sv_booking', dedupeKey: `sv-fin-${done._id}`, data: { bookingId: String(done._id) } });
        return present(b);
    };

    // ------------------------------------------------------------------ the customer's answer on an extra
    const answerExtra = async (customerId, id, extraId, to) => {
        if (!isId(id) || !isId(extraId)) throw ApiError.badRequest('Invalid id');
        const t = now();
        const b = await SVBooking.findOneAndUpdate(
            { _id: oid(id), customerId: oid(customerId), status: 'in_progress', extras: { $elemMatch: { _id: oid(extraId), status: 'pending' } } },
            { $set: { 'extras.$.status': to, 'extras.$.respondedAt': t } }, { new: true },
        ).lean();
        if (!b) {
            const cur = await SVBooking.findOne({ _id: oid(id), customerId: oid(customerId) }).lean();
            if (!cur) throw ApiError.notFound('Booking not found');
            const ex = (cur.extras || []).find((e) => String(e._id) === extraId);
            if (!ex) throw ApiError.notFound('Extra not found');
            if (ex.status === to) return cur; // a repeat tap
            throw ApiError.conflict(ex.status === 'withdrawn' ? 'The professional took this extra back.' : 'This extra has already been answered.', { code: 'BAD_STATE' });
        }
        const ex = b.extras.find((e) => String(e._id) === extraId);
        await tell('WORKER', b.workerId, { title: to === 'approved' ? 'Extra work approved' : 'Extra work declined', message: `${ex.title}: the customer ${to === 'approved' ? 'approved' : 'declined'} it.`, category: 'sv_job', dedupeKey: `sv-xans-${b._id}-${extraId}`, data: { bookingId: String(b._id), kind: 'sv_job' } });
        return b;
    };

    /**
     * The worker cannot do the job after all (before the work starts). It goes back to `searching` with a fresh search time and a new start
     * code, and the next worker is asked at once; THIS worker is never asked for it again. It counts against the worker (the admin sees the
     * count), with no automatic penalty. The customer is told, and is not charged anything.
     */
    const cancelJob = async (workerId, id, body) => {
        const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Say why you cannot do this job').max(200) }).strip(), body);
        const b0 = await mine(workerId, id);
        if (!['accepted', 'on_the_way', 'arrived'].includes(b0.status)) throw stuck(b0);
        const t = now();
        const settings = await getSettings();
        const back = await SVBooking.findOneAndUpdate(
            { _id: b0._id, workerId: oid(workerId), status: { $in: ['accepted', 'on_the_way', 'arrived'] } },
            {
                $set: {
                    status: 'searching', workerId: null, acceptedAt: null, wave: 0, waveStartedAt: null, onTheWayAt: null, arrivedAt: null,
                    searchExpiresAt: new Date(t.getTime() + settings.maxSearchMinutes * 60_000), 'codes.start': newCode(), 'otpFails.start': 0,
                },
                $push: { history: { status: 'searching', at: t, by: 'worker', note: `worker gave the job back: ${reason}` } },
            },
            { new: true },
        ).lean();
        if (!back) throw stuck(await SVBooking.findById(b0._id).lean());
        await SVBookingRequest.updateOne({ bookingId: b0._id, workerId: oid(workerId) }, { $set: { status: 'cancelled', respondedAt: t } }); // the row stays: it is what keeps them from being asked again
        // workers who were asked in this search and lost the race (or never answered) may take it now: their request opens again, and they hear of it
        const again = await SVBookingRequest.find({ bookingId: b0._id, status: { $in: ['lost'] } }).select('workerId').lean();
        if (again.length) {
            await SVBookingRequest.updateMany({ bookingId: b0._id, status: 'lost' }, { $set: { status: 'sent', respondedAt: null } });
            await Promise.all(again.map((r) => tell('WORKER', r.workerId, dispatch.jobNotice(back, r.workerId, { title: 'A job is available again', dedupeKey: `sv-again-${back._id}-${r.workerId}-${t.getTime()}` }))));
        }
        await SVWorker.updateOne({ _id: oid(workerId) }, { $inc: { cancelCount: 1 } });
        await tell('USER', back.customerId, { title: 'Finding you another professional', message: `Your professional could not make it for ${back.service.name}. We are finding someone else. You are not charged.`, category: 'sv_booking', dedupeKey: `sv-wcx-${back._id}-${t.getTime()}`, data: { bookingId: String(back._id) } });
        await dispatch.advance(back._id).catch(() => {}); // ask the next group now; the sweep carries on if nobody is free yet
        return { ok: true };
    };

    return { onTheWay, arrived, start, cancelJob, addExtra, withdrawExtra, workDone, complete, answerExtra };
};
