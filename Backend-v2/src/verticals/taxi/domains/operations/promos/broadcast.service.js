import mongoose from 'mongoose';
import { logger } from '../../../../../platform/logger/logger.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { pushAllowed } from '../../../../../core/notifications/preferences.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiServiceLocation } from '../../catalog/models/geo.models.js';
import { BroadcastNotification } from './promo.models.js';
import { decodeLt } from './promo.rules.js';

/**
 * Admin broadcasts. Sending is NOT done inside the request: the request stores the message (status `queued`, or `scheduled`) and
 * a job (`taxi-broadcast-send`) delivers it in bounded batches, keeping a cursor and the counts on the document, so a long list never
 * holds a request open and a restart resumes where it stopped.
 *
 *   recipients   passengers (active customers; with a service location: those who have taken a ride there), drivers (approved; with a
 *                service location: those registered there), or one passenger / driver. Passengers first, then drivers.
 *   one send     every recipient has an inbox row keyed `taxi:broadcast:<id>`, so a batch that runs twice (a crash) notifies nobody twice.
 *   best effort  a push failure counts as `failed` on the history row and never stops the job.
 *   opt-out      the admin's Notification Channels switch for `taxi.broadcast` (core preferences) turns the whole send into `skipped`; the
 *                apps keep no per-person notification switch for the backend to read.
 */
export const BROADCAST_CHANNEL = 'taxi.broadcast';
const LEASE_MS = 2 * 60_000;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const SAFE_TEXT = /[\u0000-\u001f\u007f<>]/g;
// Push text is plain text: markup is cut (a script's body with it), then control characters.
const clean = (t, max) => decodeLt(t).replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '').replace(/<[^>]*>/g, '').replace(SAFE_TEXT, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const createBroadcasts = ({ now = Date.now, push = () => getPushService(), allowed = pushAllowed, batchSize = 100, batchesPerRun = 5, log = logger } = {}) => {
    const at = () => new Date(now());

    // ------------------------------------------------------------------------------------------ recipients
    const wantsUsers = (n) => n.target_role === 'user' || (!n.target_role && (n.send_to === 'all' || n.send_to === 'users'));
    const wantsDrivers = (n) => n.target_role === 'driver' || (!n.target_role && (n.send_to === 'all' || n.send_to === 'drivers'));

    /** The next batch of recipient ids after `lastId` for a phase, in id order. */
    const nextBatch = async (n, phase, lastId) => {
        const after = lastId ? { $gt: oid(lastId) } : undefined;
        if (phase === 'users') {
            if (n.target_role === 'user') return lastId ? [] : [{ id: n.target_user_id, live: true }];
            if (n.service_location_id) {
                const rows = await TaxiRide.aggregate([{ $match: { service_location_id: n.service_location_id, ...(after ? { userId: after } : {}) } }, { $group: { _id: '$userId' } }, { $sort: { _id: 1 } }, { $limit: batchSize * 3 }]);
                const ids = rows.map((r) => r._id);
                const live = new Set((await Customer.find({ _id: { $in: ids }, deletedAt: null, isActive: { $ne: false } }).select('_id').lean()).map((c) => String(c._id)));
                // Ids that are not live still advance the cursor (the last id of the page): every row is returned, the sender skips the dead ones.
                return ids.slice(0, batchSize).map((id) => ({ id, live: live.has(String(id)) }));
            }
            return (await Customer.find({ deletedAt: null, isActive: { $ne: false }, ...(after ? { _id: after } : {}) }).sort({ _id: 1 }).limit(batchSize).select('_id').lean()).map((c) => ({ id: c._id, live: true }));
        }
        if (n.target_role === 'driver') return lastId ? [] : [{ id: n.target_user_id, live: true }];
        return (await TaxiDriver.find({ deletedAt: null, status: 'approved', ...(n.service_location_id ? { service_location_id: n.service_location_id } : {}), ...(after ? { _id: after } : {}) }).sort({ _id: 1 }).limit(batchSize).select('_id').lean()).map((d) => ({ id: d._id, live: true }));
    };

    /** How many people a send will reach (shown to the admin right away; cheap counts only). */
    const estimate = async (n) => {
        let total = 0;
        if (wantsUsers(n)) {
            if (n.target_role === 'user') total += 1;
            else if (n.service_location_id) total += (await TaxiRide.aggregate([{ $match: { service_location_id: n.service_location_id } }, { $group: { _id: '$userId' } }, { $count: 'n' }]))[0]?.n || 0;
            else total += await Customer.countDocuments({ deletedAt: null, isActive: { $ne: false } });
        }
        if (wantsDrivers(n)) {
            if (n.target_role === 'driver') total += 1;
            else total += await TaxiDriver.countDocuments({ deletedAt: null, status: 'approved', ...(n.service_location_id ? { service_location_id: n.service_location_id } : {}) });
        }
        return total;
    };

    // ------------------------------------------------------------------------------------------ the request side
    const create = async ({ send_to = 'all', service_location_id = null, user_id = null, role = '', title, message, image = '', deep_link = '', scheduled_at = null, adminId = null }) => {
        const pushTitle = clean(title, 120); const text = clean(message, 1000);
        if (!pushTitle || !text) throw ApiError.badRequest('A title and a message are required');
        let location = null;
        if (service_location_id) {
            location = await TaxiServiceLocation.findById(service_location_id).select('name service_location_name').lean();
            if (!location) throw ApiError.badRequest('That service location does not exist');
        }
        let target = {};
        if (user_id) {
            const type = role === 'driver' ? 'driver' : 'user';
            const exists = type === 'driver' ? await TaxiDriver.exists({ _id: user_id, deletedAt: null }) : await Customer.exists({ _id: user_id, deletedAt: null });
            if (!exists) throw ApiError.badRequest(`That ${type} does not exist`);
            target = { target_user_id: oid(user_id), target_role: type };
        }
        const when = scheduled_at ? new Date(scheduled_at) : null;
        if (when && (Number.isNaN(when.getTime()) || when.getTime() < now() - 60_000 || when.getTime() > now() + 30 * 24 * 3600_000)) throw ApiError.badRequest('Schedule a time within the next 30 days');
        const doc = {
            send_to, service_location_id: location?._id || null, service_location_name: location ? (location.service_location_name || location.name) : '', ...target,
            push_title: pushTitle, message: text, image, deep_link: clean(deep_link, 200), status: when && when.getTime() > now() ? 'scheduled' : 'queued', scheduled_at: when,
            sent_at: at(), created_by: adminId ? oid(adminId) : null,
        };
        const row = await BroadcastNotification.create(doc);
        const total = await estimate(row.toObject());
        await BroadcastNotification.updateOne({ _id: row._id }, { $set: { 'counts.total': total } });
        return { ...row.toObject(), counts: { ...row.counts.toObject(), total }, targetCount: total };
    };

    const list = async ({ page = 1, limit = 50, send_to = '', service_location_id = '' } = {}) => {
        const filter = { ...(send_to ? { send_to } : {}), ...(service_location_id && mongoose.Types.ObjectId.isValid(service_location_id) ? { service_location_id: oid(service_location_id) } : {}) };
        const [rows, total] = await Promise.all([BroadcastNotification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), BroadcastNotification.countDocuments(filter)]);
        return { rows, total };
    };

    const remove = async (id) => {
        const row = await BroadcastNotification.findOneAndDelete({ _id: id, status: { $ne: 'sending' } }).lean();
        if (row) return row;
        if (await BroadcastNotification.exists({ _id: id })) throw ApiError.conflict('This notification is being sent right now. Try again in a minute.');
        throw ApiError.notFound('Notification not found');
    };

    // ------------------------------------------------------------------------------------------ the sending job
    const claim = async () => {
        const t = at();
        return BroadcastNotification.findOneAndUpdate(
            { $or: [{ status: 'queued' }, { status: 'scheduled', scheduled_at: { $lte: t } }, { status: 'sending', lease_until: { $lte: t } }] },
            { $set: { status: 'sending', lease_until: new Date(t.getTime() + LEASE_MS) } }, { new: true, sort: { createdAt: 1 } },
        ).lean();
    };

    const sendOne = async (n, type, id) => {
        const r = await push().deliver({ type, id: String(id) }, { title: n.push_title, message: n.message, link: n.deep_link || '', category: 'promotion', dedupeKey: `taxi:broadcast:${n._id}`, data: { type: 'taxi_broadcast', notificationId: String(n._id), ...(n.image ? { imageUrl: n.image } : {}) } });
        return r?.inbox === false && r?.push?.reason === 'duplicate' ? 'skipped' : 'sent';
    };

    /** Deliver up to `batchesPerRun` batches of one claimed notification, saving the cursor after each. */
    const runOne = async (n) => {
        const on = await allowed(BROADCAST_CHANNEL);
        let cursor = n.cursor || { phase: wantsUsers(n) ? 'users' : 'drivers', lastId: null };
        let batches = 0;
        for (;;) {
            if (!on) { await BroadcastNotification.updateOne({ _id: n._id }, { $set: { status: 'sent', finished_at: at(), lease_until: null }, $inc: { 'counts.skipped': n.counts?.total || 0 } }); return { finished: true }; }
            const rows = await nextBatch(n, cursor.phase, cursor.lastId);
            const inc = { sent: 0, failed: 0, skipped: 0 };
            for (const row of rows) {
                if (row.live === false) { inc.skipped += 1; continue; } // a passenger who left or was deactivated since they last rode
                const id = row.id;
                try { inc[await sendOne(n, cursor.phase === 'users' ? 'USER' : 'DRIVER', id)] += 1; } catch (err) { inc.failed += 1; log.warn(`taxi broadcast ${n._id} to ${id} failed: ${err?.message}`); }
            }
            const last = rows.length ? rows[rows.length - 1].id : null; // an ObjectId: its `.id` is the raw bytes, so rows carry it as `id` on purpose
            const exhausted = rows.length < batchSize;
            let done = false;
            if (exhausted) {
                if (cursor.phase === 'users' && wantsDrivers(n)) cursor = { phase: 'drivers', lastId: null }; else done = true;
            } else cursor = { phase: cursor.phase, lastId: String(last) };
            const res = await BroadcastNotification.updateOne({ _id: n._id, status: 'sending' }, {
                $set: { cursor, lease_until: new Date(at().getTime() + LEASE_MS), ...(done ? { status: 'sent', finished_at: at(), lease_until: null } : {}) },
                $inc: { 'counts.sent': inc.sent, 'counts.failed': inc.failed, 'counts.skipped': inc.skipped },
            });
            if (!res.matchedCount) return { finished: true, deleted: true }; // the admin deleted it meanwhile
            if (done) return { finished: true };
            batches += 1;
            if (batches >= batchesPerRun) { // healthy but not done: hand it back at once, so the next tick carries on (the lease only guards a dead worker)
                await BroadcastNotification.updateOne({ _id: n._id, status: 'sending' }, { $set: { lease_until: at() } });
                return { finished: false };
            }
        }
    };

    /** One tick of the job: claim a notification and send some batches. */
    const run = async () => {
        const n = await claim();
        if (!n) return { processed: 0 };
        try { await runOne(n); } catch (err) {
            log.warn(`taxi broadcast ${n._id} stopped: ${err?.message}`);
            await BroadcastNotification.updateOne({ _id: n._id, status: 'sending' }, { $set: { lease_until: new Date(at().getTime() + 5_000) } }); // retry shortly
        }
        return { processed: 1 };
    };

    return { create, list, remove, run, estimate, runOne, claim };
};
