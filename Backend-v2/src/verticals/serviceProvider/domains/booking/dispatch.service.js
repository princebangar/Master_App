import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { logger } from '../../../../platform/logger/logger.js';
import { haversineKm, isPointInPolygon } from '../../../../core/zones/geo.js';
import { getPushService } from '../../../../core/notifications/push.js';
import { closeRequest } from '../../../../core/notifications/requestClosed.js';
import { signPass } from '../../../../core/notifications/offerPass.js';
import { workerMaxAgeMs, MAX_ACCURACY_M } from '../../../../core/tracking/locationRules.js';
import { SVWorker } from '../worker/worker.model.js';
import { SVZone } from '../catalog/catalog.models.js';
import { getSettings } from '../settings/settings.model.js';
import { SVBooking, SVBookingRequest, HOLDING } from './booking.model.js';

/**
 * Finding a worker for a booking: who is asked, in what order, and who gets the job.
 *
 * WHO IS ASKED  an approved worker who is online, gives this service, has been seen in the last few minutes, is inside the booking's zone
 *               (when it has one) and is FREE for the booking's time (no job of theirs overlaps it, counting the admin's gap).
 * ORDER         nearest first, in WAVES: the 3 nearest, then (after the admin's wave time with nobody accepting) the next 3, then the
 *               next 4, then everyone left. Earlier waves stay open: a worker asked in wave 1 can still accept in wave 3.
 *               A worker is asked once per booking.
 * GIVING UP     when the admin's search time runs out the booking becomes `no_worker`.
 * WHO WINS      the first accept. It is ONE conditional update (`searching` and no worker -> accepted), so two workers pressing together
 *               cannot both win; the other is told it is gone. A worker cannot hold two overlapping jobs even when two of their own
 *               accepts race: the later one is undone (see `accept`).
 * RINGING       an instant booking is flagged `ring`; a scheduled one is asked silently (a normal notification, no ring).
 *
 * `advance(id)` is safe to call from anywhere and many times: the sweep job calls it every few seconds, and booking creation calls it once.
 */
const WAVE_SIZES = [3, 3, 4]; // after these, every worker left
const PRESENCE_MS = 10 * 60_000; // a worker not heard from for this long is treated as offline (the app reports its place while open)
const MINUTE = 60_000;

const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const createDispatch = ({ now = () => new Date(), push = getPushService, log = logger, maxAgeOf = workerMaxAgeMs } = {}) => {
    const safe = async (what, fn) => { try { return await fn(); } catch (err) { log.error(`services dispatch: ${what} failed: ${err.message}`); return null; } };
    const tell = (type, id, spec) => safe(`notify ${type}`, () => push().deliver({ type, id }, spec));

    /** Workers holding a job whose time (plus the gap) overlaps [start, end), among `workerIds`. */
    const busyAmong = async (workerIds, startsAt, endsAt, bufferMinutes, excludeBookingId = null) => {
        if (!workerIds.length) return new Set();
        const buf = (bufferMinutes || 0) * MINUTE;
        const rows = await SVBooking.find({
            workerId: { $in: workerIds }, status: { $in: HOLDING }, ...(excludeBookingId ? { _id: { $ne: excludeBookingId } } : {}),
            startsAt: { $lt: new Date(new Date(endsAt).getTime() + buf) }, endsAt: { $gt: new Date(new Date(startsAt).getTime() - buf) },
        }).select('workerId').lean();
        return new Set(rows.map((r) => String(r.workerId)));
    };

    /** The workers who may be asked now, nearest first: [{ id, km }]. */
    const candidates = async (b, askedIds) => {
        const t = now().getTime();
        const maxAge = await maxAgeOf();
        const rows = await SVWorker.find({
            status: 'approved', deletedAt: null, isOnline: true, serviceIds: b.service.id, 'location.coordinates': { $exists: true },
            // the position itself must be recent and not vague; with that limit switched off, the app having been heard from is enough
            ...(maxAge > 0 ? { locationAt: { $gte: new Date(t - maxAge) }, $or: [{ locationAccuracy: null }, { locationAccuracy: { $lte: MAX_ACCURACY_M } }] } : { lastSeenAt: { $gte: new Date(t - PRESENCE_MS) } }),
            ...(askedIds.length ? { _id: { $nin: askedIds } } : {}),
        }).select('location duePaise').lean();
        // A worker who owes the platform as much as the admin's cash limit gets no new jobs until it is paid down (0 = no limit).
        const limit = (await getSettings()).cashLimitPaise || 0;
        let list = rows.filter((w) => !limit || (w.duePaise || 0) < limit).map((w) => ({ id: String(w._id), lng: w.location.coordinates[0], lat: w.location.coordinates[1] }));
        if (b.zoneId) {
            const zone = await SVZone.findOne({ _id: b.zoneId, deletedAt: null }).lean();
            if (zone) list = list.filter((w) => isPointInPolygon(w.lat, w.lng, zone.coordinates));
        }
        const busy = await busyAmong(list.map((w) => oid(w.id)), b.startsAt, b.endsAt, b.rules?.slotBufferMinutes);
        return list.filter((w) => !busy.has(w.id))
            .map((w) => ({ id: w.id, km: haversineKm(b.address.lat, b.address.lng, w.lat, w.lng) }))
            .sort((a, c) => a.km - c.km);
    };

    /** The open requests of a booking end (`to`), and the phones still showing them are told. */
    const closeRequests = async (bookingId, to = 'cancelled') => {
        const open = await SVBookingRequest.find({ bookingId, status: 'sent' }).select('workerId').lean();
        const r = await SVBookingRequest.updateMany({ bookingId, status: 'sent' }, { $set: { status: to, respondedAt: now() } });
        if (open.length) await safe('close request cards', () => closeRequest(push(), 'WORKER', open.map((o) => o.workerId), { kind: 'job', key: bookingId }));
        return r;
    };

    /**
     * What a worker's phone is sent for a job. An INSTANT job is data-only, so the Partner app's own service rings and shows the request card even
     * when the app is closed; a scheduled job is an ordinary silent notification.
     */
    const jobNotice = (b, workerId, { title, km = null, dedupeKey }) => {
        const ist = { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' };
        const when = b.instant ? 'now' : `${new Date(b.scheduledFor).toLocaleString('en-IN', { day: 'numeric', month: 'short', ...ist })}${b.scheduledUntil ? ` - ${new Date(b.scheduledUntil).toLocaleTimeString('en-IN', ist)}` : ''}`;
        const away = km === null ? '' : `, ${Math.round(km * 10) / 10} km away`;
        const message = `${b.service.name}${b.quantity > 1 ? ` x${b.quantity}` : ''}${away}, ${when}`;
        const data = { bookingId: String(b._id), ring: b.instant ? '1' : '0', kind: 'sv_job' };
        if (!b.instant) return { title, message, category: 'sv_job', dedupeKey, data };
        const t = now().getTime();
        const left = Math.max(30, Math.ceil((new Date(b.searchExpiresAt).getTime() - t) / 1000) || 60);
        const lasts = Math.min(60, left);
        return {
            title, message, category: 'sv_job', dedupeKey, dataOnly: true, ttlSeconds: left,
            data: {
                ...data, type: 'new_job', service: b.service.name, quantity: b.quantity, area: String(b.address?.text || '').slice(0, 120), ...(km === null ? {} : { km: Math.round(km * 10) / 10 }),
                total: b.totalPaise / 100, expiresInSeconds: lasts, pass: signPass({ scope: 'sv', id: b._id, who: workerId, expiresAt: new Date(t + lasts * 1000 + 60_000) }),
            },
        };
    };

    const expire = async (b) => {
        const t = now();
        const done = await SVBooking.findOneAndUpdate(
            { _id: b._id, status: 'searching' },
            { $set: { status: 'no_worker', cancelledBy: 'system', cancelReason: 'No professional accepted in time', cancelledAt: t }, $push: { history: { status: 'no_worker', at: t, by: 'system' } } },
            { new: true },
        ).lean();
        if (!done) return { state: 'raced' };
        await closeRequests(b._id, 'cancelled');
        await tell('USER', b.customerId, { title: 'No professional found', message: `We could not find a professional for ${b.service.name}. Please try again or pick another time.`, category: 'sv_booking', dedupeKey: `sv-nowk-${b._id}`, data: { bookingId: String(b._id) } });
        return { state: 'no_worker' };
    };

    /** Asks the next wave if it is due; gives up when the search time is over. */
    const advance = async (bookingId) => {
        const b = await SVBooking.findById(bookingId).lean();
        if (!b || b.status !== 'searching') return { state: b?.status || 'missing' };
        const t = now();
        if (t >= new Date(b.searchExpiresAt)) return expire(b);
        const due = b.wave === 0 || t.getTime() >= new Date(b.waveStartedAt).getTime() + (b.rules?.waveSeconds || 60) * 1000;
        if (!due) return { state: 'waiting' };

        const asked = (await SVBookingRequest.find({ bookingId: b._id }).select('workerId').lean()).map((r) => r.workerId);
        const list = await candidates(b, asked);
        if (!list.length) return { state: 'no_candidates' }; // keep the wave: someone may come online before the search ends
        const chosen = list.slice(0, b.wave < WAVE_SIZES.length ? WAVE_SIZES[b.wave] : list.length);

        // claim this wave: two sweeps at once ask one group, not two
        const claimed = await SVBooking.findOneAndUpdate({ _id: b._id, status: 'searching', wave: b.wave }, { $set: { wave: b.wave + 1, waveStartedAt: t } }, { new: true }).lean();
        if (!claimed) return { state: 'raced' };
        try {
            await SVBookingRequest.insertMany(chosen.map((c) => ({ bookingId: b._id, workerId: oid(c.id), wave: claimed.wave, ring: !!b.instant, distanceKm: Math.round(c.km * 10) / 10, sentAt: t })), { ordered: false });
        } catch (err) {
            if (err?.code !== 11000 && !err?.writeErrors) throw err; // an already-asked worker is skipped, anything else is real
        }
        await Promise.all(chosen.map((c) => tell('WORKER', c.id, jobNotice(b, c.id, { title: b.instant ? 'New job nearby' : 'New scheduled job', km: c.km, dedupeKey: `sv-req-${b._id}-${c.id}` }))));
        return { state: 'asked', wave: claimed.wave, asked: chosen.length };
    };

    /** The job sweep: every searching booking gets its next wave, or gives up. */
    const sweep = async (limit = 200) => {
        const rows = await SVBooking.find({ status: 'searching' }).sort({ createdAt: 1 }).limit(limit).select('_id').lean();
        let n = 0;
        for (const r of rows) { if (await safe(`advance ${r._id}`, () => advance(r._id))) n += 1; }
        return n;
    };

    /** A worker takes the job. Throws a 409 that says why when they cannot. */
    const accept = async (workerId, bookingId) => {
        const wid = oid(workerId); const bid = oid(bookingId);
        const req = await SVBookingRequest.findOne({ bookingId: bid, workerId: wid });
        if (!req) throw ApiError.forbidden('This job was not offered to you.');
        const b0 = await SVBooking.findById(bid).lean();
        if (!b0) throw ApiError.notFound('Job not found');
        if (req.status === 'accepted' && String(b0.workerId) === String(wid)) return b0; // a repeat tap: already yours
        if (req.status === 'declined') throw ApiError.conflict('You passed on this job.', { code: 'PASSED' }); // passing is final: it is not a "maybe"
        if (req.status === 'cancelled' && b0.status === 'searching') throw ApiError.conflict('You gave this job back.', { code: 'GAVE_BACK' }); // so is giving it back
        if (b0.status !== 'searching' || b0.workerId) {
            await SVBookingRequest.updateOne({ _id: req._id, status: 'sent' }, { $set: { status: b0.status === 'cancelled' || b0.status === 'no_worker' ? 'cancelled' : 'lost', respondedAt: now() } });
            throw ApiError.conflict(b0.status === 'cancelled' ? 'The customer cancelled this booking.' : b0.status === 'no_worker' ? 'This booking has ended.' : 'Another professional already took this job.', { code: 'JOB_GONE' });
        }
        const worker = await SVWorker.findOne({ _id: wid, status: 'approved', deletedAt: null }).select('serviceIds duePaise').lean();
        if (!worker) throw ApiError.forbidden('Your account cannot take jobs right now.');
        const limit = (await getSettings()).cashLimitPaise || 0;
        if (limit && (worker.duePaise || 0) >= limit) throw ApiError.conflict('You owe the platform more than the limit. Pay your dues to take new jobs.', { code: 'CASH_LIMIT' });
        if ((await busyAmong([wid], b0.startsAt, b0.endsAt, b0.rules?.slotBufferMinutes, bid)).size) throw ApiError.conflict('You already have a job at that time.', { code: 'TIME_TAKEN' });

        const t = now();
        const won = await SVBooking.findOneAndUpdate(
            { _id: bid, status: 'searching', workerId: null },
            { $set: { status: 'accepted', workerId: wid, acceptedAt: t }, $push: { history: { status: 'accepted', at: t, by: 'worker' } } },
            { new: true },
        ).lean();
        if (!won) {
            await SVBookingRequest.updateOne({ _id: req._id, status: 'sent' }, { $set: { status: 'lost', respondedAt: now() } });
            throw ApiError.conflict('Another professional already took this job.', { code: 'JOB_GONE' });
        }
        // Two of this worker's own accepts can race (two jobs at the same time). Whoever accepted later gives the job back.
        const clash = await SVBooking.find({
            _id: { $ne: bid }, workerId: wid, status: { $in: HOLDING },
            startsAt: { $lt: new Date(new Date(won.endsAt).getTime() + (won.rules?.slotBufferMinutes || 0) * MINUTE) },
            endsAt: { $gt: new Date(new Date(won.startsAt).getTime() - (won.rules?.slotBufferMinutes || 0) * MINUTE) },
        }).select('acceptedAt').lean();
        const mine = [new Date(won.acceptedAt).getTime(), String(won._id)];
        if (clash.some((o) => { const ot = new Date(o.acceptedAt).getTime(); return ot < mine[0] || (ot === mine[0] && String(o._id) < mine[1]); })) {
            await SVBooking.updateOne({ _id: bid, workerId: wid, status: 'accepted' }, { $set: { status: 'searching', workerId: null, acceptedAt: null }, $push: { history: { status: 'searching', at: now(), by: 'system', note: 'worker had another job at that time' } } });
            throw ApiError.conflict('You already have a job at that time.', { code: 'TIME_TAKEN' });
        }
        await SVBookingRequest.updateOne({ _id: req._id }, { $set: { status: 'accepted', respondedAt: now() } });
        await closeRequests(bid, 'lost'); // the others' request cards come down
        await tell('USER', won.customerId, { title: 'Professional confirmed', message: `Your ${won.service.name} booking is confirmed.`, category: 'sv_booking', dedupeKey: `sv-acc-${bid}`, data: { bookingId: String(bid) } });
        return won;
    };

    const decline = async (workerId, bookingId) => {
        const r = await SVBookingRequest.updateOne({ bookingId: oid(bookingId), workerId: oid(workerId), status: 'sent' }, { $set: { status: 'declined', respondedAt: now() } });
        if (!r.matchedCount) {
            if (!(await SVBookingRequest.exists({ bookingId: oid(bookingId), workerId: oid(workerId) }))) throw ApiError.forbidden('This job was not offered to you.');
        }
        return null;
    };

    return { advance, sweep, accept, decline, closeRequests, candidates, busyAmong, tell, jobNotice };
};
