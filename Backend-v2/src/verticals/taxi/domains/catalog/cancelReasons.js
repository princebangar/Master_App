import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { ok, parse, oid, qs, flag, adminChain, needAny } from './lib.js';

/**
 * Cancel reasons: the list a passenger or a driver picks from when cancelling a ride ("Driver is late", "Changed my mind" ...).
 * The admin edits it (permission `taxi_settings`); the apps read the active ones.
 *
 *   GET    /cancel-reasons?userType=user|driver      public: active reasons, in order
 *   GET    /admin/cancel-reasons?userType=           admin: all, including inactive
 *   POST   /admin/cancel-reasons { reason, userType, active?, order? }
 *   PATCH  /admin/cancel-reasons/:id      DELETE /admin/cancel-reasons/:id
 *
 * An empty list is filled once with the defaults below, so a new install works without set-up. A ride keeps its own copy of the
 * reason text (`cancellation_reason`), so editing or deleting a reason never changes old rides.
 */
const schema = new mongoose.Schema(
    {
        reason: { type: String, required: true, trim: true, maxlength: 120 },
        userType: { type: String, enum: ['user', 'driver'], required: true },
        active: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
    },
    { collection: 'taxicancelreasons', timestamps: true },
);
schema.index({ userType: 1, reason: 1 }, { unique: true });
export const TaxiCancelReason = mongoose.models.TaxiCancelReason || mongoose.model('TaxiCancelReason', schema);

const DEFAULTS = {
    user: ['Driver is taking too long', 'Driver asked me to cancel', 'Changed my plans', 'Booked by mistake', 'Found another ride', 'Wrong pickup location'],
    driver: ['Passenger is not responding', 'Passenger asked me to cancel', 'Pickup is too far', 'Vehicle problem', 'Wrong pickup location', 'Unsafe pickup place'],
};

const view = (d) => ({ id: String(d._id), _id: String(d._id), reason: d.reason, userType: d.userType, active: d.active !== false, order: d.order || 0 });

const seedIfEmpty = async () => {
    if (await TaxiCancelReason.estimatedDocumentCount()) return;
    const docs = Object.entries(DEFAULTS).flatMap(([userType, list]) => list.map((reason, i) => ({ reason, userType, order: i + 1 })));
    try { await TaxiCancelReason.insertMany(docs, { ordered: false }); } catch (e) { if (e?.code !== 11000 && !e?.writeErrors) throw e; } // two first requests at once: the unique index keeps one copy
};

const list = async ({ userType = '', activeOnly = false } = {}) => {
    await seedIfEmpty();
    const filter = {};
    if (userType) filter.userType = userType;
    if (activeOnly) filter.active = { $ne: false };
    return (await TaxiCancelReason.find(filter).sort({ order: 1, reason: 1 }).limit(200).lean()).map(view);
};

const dup = () => ApiError.conflict('This reason already exists for that user type');
const body = z.object({ reason: z.string().trim().min(3, 'Reason is too short').max(120), userType: z.enum(['user', 'driver']), active: flag.optional(), order: z.coerce.number().int().min(0).max(10_000).optional() }).strip();
const patch = body.partial().strip();
const userTypeOf = (req) => { const v = qs(req.query, 'userType', 10); return v === 'user' || v === 'driver' ? v : ''; };

export const createCancelReasonsRouter = ({ limiters = {} } = {}) => {
    const r = express.Router();
    if (limiters.apiRateLimiter) r.use(limiters.apiRateLimiter);
    r.get('/', asyncHandler(async (req, res) => ok(res, { results: await list({ userType: userTypeOf(req), activeOnly: true }) })));
    return r;
};

export const createAdminCancelReasonsRouter = ({ auth }) => {
    const a = express.Router();
    const guard = (action) => [...adminChain(auth), needAny('taxi_settings', action)];
    a.get('/', guard('read'), asyncHandler(async (req, res) => ok(res, { results: await list({ userType: userTypeOf(req) }) })));
    a.post('/', guard('write'), asyncHandler(async (req, res) => {
        const b = parse(body, req.body);
        try {
            const d = (await TaxiCancelReason.create({ reason: b.reason, userType: b.userType, active: b.active !== false, order: b.order || 0 })).toObject();
            await recordAudit(req, 'taxi.cancel_reason.create', { entity: 'taxi_cancel_reason', entityId: d._id, after: { reason: d.reason, userType: d.userType } });
            ok(res, view(d), 'Reason created', 201);
        } catch (e) { throw e?.code === 11000 ? dup() : e; }
    }));
    a.patch('/:id', guard('write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'reason id');
        const b = parse(patch, req.body);
        const set = {};
        for (const k of ['reason', 'userType', 'active', 'order']) if (b[k] !== undefined) set[k] = b[k];
        try {
            const d = await TaxiCancelReason.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
            if (!d) throw ApiError.notFound('Reason not found');
            await recordAudit(req, 'taxi.cancel_reason.update', { entity: 'taxi_cancel_reason', entityId: id, after: set });
            ok(res, view(d), 'Reason updated');
        } catch (e) { throw e?.code === 11000 ? dup() : e; }
    }));
    a.delete('/:id', guard('write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'reason id');
        const r = await TaxiCancelReason.deleteOne({ _id: id });
        if (!r.deletedCount) throw ApiError.notFound('Reason not found');
        await recordAudit(req, 'taxi.cancel_reason.delete', { entity: 'taxi_cancel_reason', entityId: id });
        ok(res, { deleted: true }, 'Reason deleted');
    }));
    return a;
};
