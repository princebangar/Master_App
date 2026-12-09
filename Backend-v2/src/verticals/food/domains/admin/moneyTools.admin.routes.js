import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope, zoneAllowed } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodItem } from '../menu/food.model.js';
import { FoodCommissionSchedule } from './commissionSchedule.model.js';
import { resolveCommissionRate } from '../orders/commissionRate.js';
import { createPriceAdjustments } from './priceAdjustment.service.js';
import { ok, parse, oid, isId, qs, qBool } from './lib/kit.js';

const id = z.string().refine(isId, 'Invalid id');
const date = z.coerce.date({ invalid_type_error: 'Enter a valid date' });

const scheduleBody = z.object({
    restaurantId: id.nullable().optional(),
    label: z.string().trim().max(120).default(''),
    commission: z.object({ type: z.enum(['percentage', 'amount']).default('percentage'), value: z.coerce.number().finite().min(0, 'Commission must be 0 or more').max(1_000_000) }),
    startsAt: date,
    endsAt: date,
    status: z.boolean().default(true),
    notes: z.string().trim().max(500).default(''),
}).superRefine((b, ctx) => {
    if (b.commission.type === 'percentage' && b.commission.value > 100) ctx.addIssue({ code: 'custom', path: ['commission', 'value'], message: 'A percentage commission cannot exceed 100' });
    if (b.endsAt.getTime() <= b.startsAt.getTime()) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'The end date must be after the start date' });
});

const stateOf = (s, at) => {
    if (s.status === false) return 'paused';
    if (new Date(s.endsAt) <= at) return 'expired';
    if (new Date(s.startsAt) > at) return 'upcoming';
    return 'active';
};

/**
 * Money tools of the Food admin: dated commission schedules, global menu price adjustment (with its standing-adjustment views).
 * (Admin coupons live in offers.admin.routes.js.)
 *
 *   /commission-schedules            GET list | POST create | PATCH /:id | DELETE /:id | GET /resolve?restaurantId&at
 *   /price-adjustments               GET history | GET /standing | GET /preview | POST apply | POST /:id/revert
 *   /foods/:id/standing-adjustment   GET what approving this dish "into the adjustment" would do
 *
 * Commission schedules need `restaurants`; price adjustments need `foods`. A zone-limited sub-admin only sees and changes
 * what belongs to restaurants in their zones; a platform-wide schedule is read-only for them.
 */
export const createMoneyToolsAdminRouter = ({ now = () => new Date(), adjustments = createPriceAdjustments({ now }) } = {}) => {
    const r = express.Router();

    // ------------------------------------------------------------------------------------------------ commission schedules
    const assertMayTouch = async (req, restaurantId) => {
        const zones = zoneScope(req);
        if (!zones) return;
        if (!restaurantId) throw ApiError.forbidden('Only an admin for all zones can change a platform-wide schedule');
        const rest = await FoodRestaurant.findOne({ _id: oid(String(restaurantId)), deletedAt: null }).select('zoneId').lean();
        if (!rest || !zoneAllowed(req, rest.zoneId)) throw ApiError.notFound('Restaurant not found');
    };
    const view = (s, names, at = now()) => ({
        ...s, id: String(s._id), restaurantName: s.restaurantId ? names.get(String(s.restaurantId)) || '' : 'All restaurants', state: stateOf(s, at),
    });
    const namesFor = async (rows) => new Map((await FoodRestaurant.find({ _id: { $in: rows.map((x) => x.restaurantId).filter(Boolean) } }).select('restaurantName').lean()).map((x) => [String(x._id), x.restaurantName]));

    r.get('/commission-schedules', need('restaurants'), asyncHandler(async (req, res) => {
        const filter = {};
        const rid = qs(req.query, 'restaurantId', 24);
        if (isId(rid)) filter.restaurantId = oid(rid);
        const at = now();
        const state = qs(req.query, 'state', 10);
        if (qBool(req.query, 'activeOnly') || state === 'active') Object.assign(filter, { status: { $ne: false }, startsAt: { $lte: at }, endsAt: { $gt: at } });
        else if (state === 'upcoming') Object.assign(filter, { status: { $ne: false }, startsAt: { $gt: at } });
        else if (state === 'expired') Object.assign(filter, { endsAt: { $lte: at } });
        else if (state === 'paused') filter.status = false;
        const zones = zoneScope(req);
        if (zones && !filter.restaurantId) filter.restaurantId = { $in: [null, ...(await FoodRestaurant.distinct('_id', { zoneId: { $in: zones } }))] };
        else if (zones && filter.restaurantId) { const rest = await FoodRestaurant.findById(filter.restaurantId).select('zoneId').lean(); if (!rest || !zoneAllowed(req, rest.zoneId)) filter.restaurantId = { $in: [] }; }
        const rows = await FoodCommissionSchedule.find(filter).sort({ startsAt: -1 }).limit(200).lean();
        const names = await namesFor(rows);
        ok(res, { schedules: rows.map((s) => view(s, names, at)), total: rows.length });
    }));

    // Which rate would apply to this restaurant at this instant, and why (the same rule settlement uses).
    r.get('/commission-schedules/resolve', need('restaurants'), asyncHandler(async (req, res) => {
        const rid = qs(req.query, 'restaurantId', 24);
        if (!isId(rid)) throw ApiError.badRequest('restaurantId is required');
        const rest = await FoodRestaurant.findOne({ _id: oid(rid), deletedAt: null }).select('restaurantName commissionPercent zoneId').lean();
        if (!rest || !zoneAllowed(req, rest.zoneId)) throw ApiError.notFound('Restaurant not found');
        const atRaw = qs(req.query, 'at', 40);
        const at = atRaw ? new Date(atRaw) : now();
        if (Number.isNaN(at.getTime())) throw ApiError.badRequest('Invalid date');
        const schedules = await FoodCommissionSchedule.find({ status: { $ne: false }, restaurantId: { $in: [rest._id, null] } }).lean();
        ok(res, { restaurantName: rest.restaurantName, at, standingPercent: rest.commissionPercent ?? null, rate: resolveCommissionRate({ defaultPercent: rest.commissionPercent, schedules, restaurantId: rest._id, at }) });
    }));

    r.post('/commission-schedules', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const b = parse(scheduleBody, req.body);
        const rid = b.restaurantId || null;
        if (rid && !(await FoodRestaurant.exists({ _id: oid(rid), deletedAt: null }))) throw ApiError.badRequest('Restaurant not found');
        await assertMayTouch(req, rid);
        const s = await FoodCommissionSchedule.create({ ...b, restaurantId: rid ? oid(rid) : null, createdBy: req.admin?.id ? oid(req.admin.id) : null });
        await recordAudit(req, 'commission_schedule.create', { entity: 'commission_schedule', entityId: s._id, after: { restaurantId: rid, commission: b.commission, startsAt: b.startsAt, endsAt: b.endsAt, label: b.label } });
        ok(res, { schedule: view(s.toObject(), await namesFor([s])) }, 'Schedule created', 201);
    }));

    r.patch('/commission-schedules/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const sid = oid(req.params.id, 'schedule id');
        const cur = await FoodCommissionSchedule.findById(sid).lean();
        if (!cur) throw ApiError.notFound('Schedule not found');
        await assertMayTouch(req, cur.restaurantId);
        // Validated as the merged result, so a partial edit that moves only the end date is still checked against the stored start.
        const raw = req.body && typeof req.body === 'object' ? req.body : {};
        const b = parse(scheduleBody, {
            restaurantId: raw.restaurantId !== undefined ? raw.restaurantId : cur.restaurantId ? String(cur.restaurantId) : null,
            label: raw.label ?? cur.label, commission: raw.commission ?? { type: cur.commission?.type, value: cur.commission?.value },
            startsAt: raw.startsAt ?? cur.startsAt, endsAt: raw.endsAt ?? cur.endsAt, status: raw.status ?? cur.status, notes: raw.notes ?? cur.notes,
        });
        const rid = b.restaurantId || null;
        if (rid && String(rid) !== String(cur.restaurantId || '')) {
            if (!(await FoodRestaurant.exists({ _id: oid(rid), deletedAt: null }))) throw ApiError.badRequest('Restaurant not found');
            await assertMayTouch(req, rid);
        } else if (!rid && cur.restaurantId) await assertMayTouch(req, null);
        const s = await FoodCommissionSchedule.findByIdAndUpdate(sid, { $set: { ...b, restaurantId: rid ? oid(rid) : null } }, { new: true }).lean();
        await recordAudit(req, 'commission_schedule.update', { entity: 'commission_schedule', entityId: sid, before: { commission: cur.commission, startsAt: cur.startsAt, endsAt: cur.endsAt, status: cur.status, restaurantId: cur.restaurantId }, after: { commission: b.commission, startsAt: b.startsAt, endsAt: b.endsAt, status: b.status, restaurantId: rid } });
        ok(res, { schedule: view(s, await namesFor([s])) }, 'Schedule updated');
    }));

    r.delete('/commission-schedules/:id', need('restaurants', 'write'), asyncHandler(async (req, res) => {
        const sid = oid(req.params.id, 'schedule id');
        const cur = await FoodCommissionSchedule.findById(sid).lean();
        if (!cur) throw ApiError.notFound('Schedule not found');
        await assertMayTouch(req, cur.restaurantId);
        await FoodCommissionSchedule.deleteOne({ _id: sid });
        // Orders already settled keep the rate they were charged (stamped on the order); only future settlements change.
        await recordAudit(req, 'commission_schedule.delete', { entity: 'commission_schedule', entityId: sid, before: { restaurantId: cur.restaurantId, commission: cur.commission, startsAt: cur.startsAt, endsAt: cur.endsAt, label: cur.label } });
        ok(res, { id: String(sid) }, 'Schedule deleted');
    }));

    // ------------------------------------------------------------------------------------------------ global price adjustment
    const scopeBody = z.object({ restaurantId: id.nullable().optional(), zoneId: id.nullable().optional(), categoryId: id.nullable().optional() });
    const percentBody = z.object({ percent: z.coerce.number().finite() });
    const scopeOf = (b) => ({ restaurantId: b.restaurantId || undefined, zoneId: b.zoneId || undefined, categoryId: b.categoryId || undefined });

    r.get('/price-adjustments', need('foods'), asyncHandler(async (req, res) => {
        ok(res, await adjustments.list({ limit: qs(req.query, 'limit', 4) }));
    }));
    r.get('/price-adjustments/standing', need('foods'), asyncHandler(async (_req, res) => ok(res, await adjustments.standing())));
    r.get('/price-adjustments/preview', need('foods'), asyncHandler(async (req, res) => {
        const b = parse(percentBody.merge(scopeBody), { percent: req.query.percent, restaurantId: qs(req.query, 'restaurantId', 24) || null, zoneId: qs(req.query, 'zoneId', 24) || null, categoryId: qs(req.query, 'categoryId', 24) || null });
        ok(res, await adjustments.preview(req, { percent: b.percent, ...scopeOf(b) }));
    }));

    r.post('/price-adjustments', need('foods', 'write'), asyncHandler(async (req, res) => {
        const b = parse(percentBody.merge(scopeBody).extend({ idempotencyKey: z.string().trim().max(120).optional() }), req.body);
        const key = b.idempotencyKey || String(req.headers['idempotency-key'] || '').trim();
        const out = await adjustments.apply(req, { percent: b.percent, idempotencyKey: key, ...scopeOf(b) });
        if (!out.replayed) {
            await recordAudit(req, 'food.price_adjustment.apply', {
                entity: 'price_adjustment', entityId: out.adjustment._id,
                after: { percent: b.percent, restaurant: out.adjustment.restaurantName, zone: out.adjustment.zoneName, category: out.adjustment.categoryName, itemsUpdated: out.itemsUpdated, itemsSkipped: out.itemsSkipped },
            });
        }
        res.setHeader('Idempotent-Replayed', out.replayed ? 'true' : 'false');
        ok(res, { adjustment: out.adjustment, itemsUpdated: out.adjustment.itemsUpdated, itemsSkipped: out.adjustment.itemsSkipped, replayed: out.replayed }, out.replayed ? 'Already applied' : 'Price adjustment applied', out.replayed ? 200 : 201);
    }));

    r.post('/price-adjustments/:id/revert', need('foods', 'write'), asyncHandler(async (req, res) => {
        const out = await adjustments.revert(req, req.params.id);
        await recordAudit(req, 'food.price_adjustment.revert', { entity: 'price_adjustment', entityId: out.original._id, after: { restored: out.restored, editedSince: out.changedSince, percent: out.original.percent } });
        ok(res, { adjustment: out.original, revert: out.revert, itemsRestored: out.restored, itemsSkipped: out.changedSince }, 'Price adjustment reverted');
    }));

    r.get('/foods/:id/standing-adjustment', need('foods'), asyncHandler(async (req, res) => {
        const fid = oid(req.params.id, 'food id');
        const food = await FoodItem.findById(fid).select('restaurantId').lean();
        if (!food) throw ApiError.notFound('Food item not found');
        const rest = await FoodRestaurant.findById(food.restaurantId).select('zoneId').lean();
        if (!rest || !zoneAllowed(req, rest.zoneId)) throw ApiError.notFound('Food item not found');
        ok(res, await adjustments.standingPreview(fid));
    }));

    return r;
};
