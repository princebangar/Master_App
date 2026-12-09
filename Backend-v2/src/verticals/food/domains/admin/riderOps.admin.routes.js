import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { DriverIncentiveRule } from '../../../../core/incentives/incentive.models.js';
import { tiersOf } from '../../../../core/incentives/incentives.js';
import { createEmergencyRequests } from '../delivery/emergencyRequest.service.js';
import { createDispatchService } from '../delivery/dispatch.service.js';
import { createEarningAddons } from '../delivery/earningAddons.service.js';
import { FoodZone } from './pricingConfig.models.js';
import { ok, parse, oid, isId, qs, qBool, pageOf, metaOf, searchRe } from './lib/kit.js';

/**
 * Rider operations from the admin's side (mounted BEFORE the delivery router, whose `/delivery/:id` would otherwise read
 * `order-emergency-requests` as a rider id):
 *
 *   GET    /incentive-rules                  { active, recent }  (each with its tiers)
 *   PUT    /incentive-rules                  set the live ladder for (segment, zone, window): the previous one is turned off, kept as history
 *   DELETE /incentive-rules/:id              turn a ladder off; ?permanent=1 removes it (credits already paid stay)
 *
 *   GET    /delivery/order-emergency-requests        ?status=&search=&page=&limit=  (zone-scoped admins see their zones)
 *   GET    /delivery/order-emergency-requests/:id
 *   PATCH  /delivery/order-emergency-requests/:id    { status?, adminResponse? }
 *   PATCH  /delivery/order-emergency-requests/:id/deassign-resend   take the order off the rider and offer it again
 *
 *   GET    /delivery/earning-addons                 offers (status: active | inactive | expired, isValid = running now)
 *   POST   /delivery/earning-addons                 { title, description?, requiredOrders, earningAmount, startDate, endDate, maxRedemptions? }
 *   PATCH  /delivery/earning-addons/:id             same body (terms only)
 *   PATCH  /delivery/earning-addons/:id/status      { status: active | inactive }
 *   DELETE /delivery/earning-addons/:id             refused while completions are pending
 *   GET    /delivery/earning-addon-history          ?search=&status=&page=&limit=
 *   POST   /delivery/earning-addon-history/:id/credit   { notes? }   pays the rider once (wallet permission)
 *   POST   /delivery/earning-addon-history/:id/cancel   { reason? }
 *   POST   /delivery/earning-addon-completions/check    { deliveryPartnerId: <id> | 'all' }
 */
const money = z.coerce.number().finite().min(0).max(100_000).transform((n) => Math.round(n * 100) / 100);
const orders = z.coerce.number().finite().int().min(1).max(10_000);
const optionalId = z.union([z.literal(''), z.null(), z.string().refine(isId, 'Invalid id')]).optional().transform((v) => (v ? new mongoose.Types.ObjectId(v) : null));
const optionalDate = z.union([z.literal(''), z.null(), z.coerce.date()]).optional().transform((v) => (v instanceof Date && !Number.isNaN(v.getTime()) ? v : null));

const ruleBody = z.object({
    // Food can only set the food ladder; the taxi and parcel ladders belong to those modules.
    segment: z.literal('foodAndQuick').default('foodAndQuick'),
    title: z.string().trim().max(120).default(''),
    tiers: z.array(z.object({ fromOrders: orders, toOrders: orders, rewardAmount: money })).min(1, 'At least one tier is required, e.g. "1-5 orders, Rs 100"').max(12, 'At most 12 tiers are allowed'),
    zoneId: optionalId,
    windowType: z.enum(['daily', 'weekly']).default('daily'),
    startsAt: optionalDate,
    endsAt: optionalDate,
}).superRefine((b, ctx) => {
    b.tiers.forEach((t, i) => { if (t.toOrders < t.fromOrders) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'toOrders'], message: `Tier ${i + 1}: "to" must be at or above "from"` }); });
    for (let i = 1; i < b.tiers.length; i += 1) {
        if (b.tiers[i].toOrders <= b.tiers[i - 1].toOrders) { ctx.addIssue({ code: 'custom', path: ['tiers', i], message: 'Tiers must be in order, each "to" higher than the one before it' }); break; }
    }
    if (b.startsAt && b.endsAt && b.endsAt <= b.startsAt) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'End date must be after the start date' });
});

const requestPatch = z.object({
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    adminResponse: z.string().trim().max(1000).optional(),
});
const REQUEST_STATUSES = ['open', 'in_progress', 'processing', 'resolved', 'closed'];

/** 'YYYY-MM-DD' is a whole IST day (start: 00:00, end: 23:59:59.999); a full timestamp is taken as given. */
const IST = 5.5 * 3600_000;
const dayOrTime = (edge) => z.union([z.string().trim().max(40), z.date()]).transform((v, ctx) => {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
        const [y, m, d] = v.split('-').map(Number);
        const start = Date.UTC(y, m - 1, d) - IST;
        return new Date(edge === 'end' ? start + 86_400_000 - 1 : start);
    }
    const t = new Date(v);
    if (Number.isNaN(t.getTime())) { ctx.addIssue({ code: 'custom', message: `${edge === 'end' ? 'End' : 'Start'} date is not a valid date` }); return z.NEVER; }
    return t;
});
const addonBody = z.object({
    title: z.string().trim().min(1, 'Title is required').max(120),
    description: z.string().trim().max(500).default(''),
    requiredOrders: z.coerce.number().finite().int('Required orders must be a whole number').min(1, 'Required orders must be at least 1').max(10_000),
    earningAmount: z.coerce.number().finite().gt(0, 'Earning amount must be greater than 0').max(100_000).transform((n) => Math.round(n * 100) / 100),
    startDate: dayOrTime('start'),
    endDate: dayOrTime('end'),
    maxRedemptions: z.union([z.literal(''), z.null(), z.coerce.number().finite().int().min(1).max(1_000_000)]).optional().transform((v) => (typeof v === 'number' ? v : null)),
}).refine((b) => b.endDate > b.startDate, { path: ['endDate'], message: 'End date must be after start date' });
const addonStatus = z.object({ status: z.enum(['active', 'inactive']) });
const historyAction = z.object({ notes: z.string().trim().max(500), reason: z.string().trim().max(500) }).partial();
const checkBody = z.object({ deliveryPartnerId: z.union([z.literal('all'), z.string().refine(isId, 'Invalid deliveryPartnerId')]) });
const HISTORY_STATUSES = ['pending', 'credited', 'failed', 'cancelled'];

export const createRiderOpsAdminRouter = ({ dispatch = createDispatchService(), emergency = createEmergencyRequests(), Rule = DriverIncentiveRule, addons = createEarningAddons() } = {}) => {
    const r = express.Router();
    const withTiers = (x) => ({ ...x, id: String(x._id), tiers: tiersOf(x) });

    // ------------------------------------------------------------------------------------------------ incentive ladders
    r.get('/incentive-rules', need('delivery'), asyncHandler(async (_req, res) => {
        const [active, recent] = await Promise.all([
            Rule.find({ segment: 'foodAndQuick', isActive: true }).sort({ zoneId: 1, windowType: 1, createdAt: -1 }).limit(200).lean(),
            Rule.find({ segment: 'foodAndQuick' }).sort({ createdAt: -1 }).limit(20).lean(),
        ]);
        ok(res, { active: active.map(withTiers), recent: recent.map(withTiers) }, 'Incentive rules fetched');
    }));

    r.put('/incentive-rules', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(ruleBody, req.body);
        let zoneName = '';
        if (b.zoneId) {
            const zone = await FoodZone.findById(b.zoneId).select('name zoneName').lean();
            if (!zone) throw ApiError.badRequest('That zone does not exist');
            zoneName = zone.name || zone.zoneName || '';
        }
        const dated = Boolean(b.startsAt || b.endsAt);
        // One live ladder per (segment, zone, window); a dated ladder replaces only another dated one.
        const replaced = await Rule.updateMany(
            { segment: b.segment, zoneId: b.zoneId, vehicleTypeId: null, windowType: b.windowType, isActive: true, ...(dated ? { $or: [{ startsAt: { $ne: null } }, { endsAt: { $ne: null } }] } : { startsAt: null, endsAt: null }) },
            { $set: { isActive: false } },
        );
        const doc = await Rule.create({ ...b, zoneName, vehicleTypeId: null, createdByAdminId: oid(req.admin.id, 'admin id') });
        await recordAudit(req, 'delivery.incentive_rule_set', { entity: 'incentive_rule', entityId: doc._id, after: { zoneId: b.zoneId, windowType: b.windowType, tiers: b.tiers, startsAt: b.startsAt, endsAt: b.endsAt }, meta: { replaced: replaced.modifiedCount } });
        ok(res, withTiers(doc.toObject()), 'Incentive rule saved', 201);
    }));

    r.delete('/incentive-rules/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'rule id');
        const permanent = qBool(req.query, 'permanent') === true;
        const before = await Rule.findOne({ _id: id, segment: 'foodAndQuick' }).lean();
        if (!before) throw ApiError.notFound('Incentive rule not found');
        if (permanent) await Rule.deleteOne({ _id: id });
        else await Rule.updateOne({ _id: id }, { $set: { isActive: false } });
        await recordAudit(req, permanent ? 'delivery.incentive_rule_delete' : 'delivery.incentive_rule_off', { entity: 'incentive_rule', entityId: id, before: { isActive: before.isActive } });
        ok(res, { _id: id, id: String(id), wasActive: before.isActive, deleted: permanent }, permanent ? 'Incentive rule deleted' : 'Incentive rule deactivated');
    }));

    // ------------------------------------------------------------------------------------------------ emergency requests
    r.get('/delivery/order-emergency-requests', need('delivery'), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 50, max: 200 });
        const s = qs(req.query, 'status', 20);
        const out = await emergency.list({ status: REQUEST_STATUSES.includes(s) ? s : undefined, search: searchRe(qs(req.query, 'search')), page, limit, zones: zoneScope(req) });
        const meta = metaOf(out.total, page, limit);
        ok(res, { requests: out.requests, openCount: out.open, total: out.total, meta, pagination: { ...meta, pages: meta.totalPages } }, 'Emergency requests fetched');
    }));
    r.get('/delivery/order-emergency-requests/:id', need('delivery'), asyncHandler(async (req, res) => ok(res, { request: await emergency.get(req.params.id, zoneScope(req)) }, 'Emergency request fetched')));
    r.patch('/delivery/order-emergency-requests/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(requestPatch, req.body);
        const { before, request } = await emergency.update(req.params.id, b, { adminId: req.admin.id, zones: zoneScope(req) });
        await recordAudit(req, 'delivery.emergency_request_update', { entity: 'emergency_request', entityId: before._id, before: { status: before.status }, after: { status: request.status, adminResponse: b.adminResponse } });
        ok(res, { request }, 'Emergency request updated');
    }));
    r.patch('/delivery/order-emergency-requests/:id/deassign-resend', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const out = await emergency.reassign(req.params.id, { adminId: req.admin.id, zones: zoneScope(req), dispatch });
        if (!out.alreadyResolved) await recordAudit(req, 'delivery.emergency_reassign', { entity: 'emergency_request', entityId: req.params.id, meta: { reassigned: out.reassigned, orderId: out.orderId } });
        ok(res, out, out.reassigned ? 'Order taken off the rider and offered to others' : out.alreadyResolved ? 'Request already resolved' : 'Request resolved');
    }));

    // ------------------------------------------------------------------------------------------------ earning add-ons
    // Each route also answers on an "extra" path: ad blockers drop requests whose URL says "addon", and the panel uses those.
    const both = (path) => [path, path.replace('earning-addons', 'earning-extras').replace('earning-addon-', 'earning-extra-')];
    r.get(both('/delivery/earning-addons'), need('delivery'), asyncHandler(async (_req, res) => ok(res, { earningAddons: await addons.list() }, 'Earning add-ons fetched')));
    r.post(both('/delivery/earning-addons'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const offer = await addons.create(parse(addonBody, req.body));
        await recordAudit(req, 'delivery.earning_addon_create', { entity: 'earning_addon', entityId: offer._id, after: { title: offer.title, requiredOrders: offer.requiredOrders, earningAmount: offer.earningAmount, maxRedemptions: offer.maxRedemptions } });
        ok(res, { earningAddon: offer }, 'Earning add-on created', 201);
    }));
    r.patch(both('/delivery/earning-addons/:id/status'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const { before, offer } = await addons.setStatus(req.params.id, parse(addonStatus, req.body).status);
        await recordAudit(req, 'delivery.earning_addon_status', { entity: 'earning_addon', entityId: before._id, before: { status: before.status }, after: { status: offer.status } });
        ok(res, { earningAddon: offer }, 'Status updated');
    }));
    r.patch(both('/delivery/earning-addons/:id'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const { before, offer } = await addons.update(req.params.id, parse(addonBody, req.body));
        await recordAudit(req, 'delivery.earning_addon_update', { entity: 'earning_addon', entityId: before._id, before: { requiredOrders: before.requiredOrders, earningAmount: before.earningAmount, maxRedemptions: before.maxRedemptions }, after: { requiredOrders: offer.requiredOrders, earningAmount: offer.earningAmount, maxRedemptions: offer.maxRedemptions } });
        ok(res, { earningAddon: offer }, 'Earning add-on updated');
    }));
    r.delete(both('/delivery/earning-addons/:id'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const { before, id } = await addons.remove(req.params.id);
        await recordAudit(req, 'delivery.earning_addon_delete', { entity: 'earning_addon', entityId: before._id, before: { title: before.title } });
        ok(res, { id }, 'Earning add-on deleted');
    }));
    r.get(both('/delivery/earning-addon-history'), need('delivery'), asyncHandler(async (req, res) => {
        const { page, limit } = pageOf(req.query, { def: 50, max: 1000 });
        const s = qs(req.query, 'status', 12);
        const { history, total } = await addons.historyList({ search: searchRe(qs(req.query, 'search')), status: HISTORY_STATUSES.includes(s) ? s : undefined, page, limit });
        const meta = metaOf(total, page, limit);
        ok(res, { history, total, meta, pagination: { ...meta, pages: meta.totalPages } }, 'Earning add-on history fetched');
    }));
    r.post(both('/delivery/earning-addon-history/:id/credit'), need('wallet', 'write'), asyncHandler(async (req, res) => {
        const { row, changed } = await addons.credit(req.params.id, parse(historyAction, req.body).notes || '');
        if (changed) await recordAudit(req, 'delivery.earning_addon_credit', { entity: 'earning_addon_history', entityId: row._id, meta: { amount: row.earningAmount, deliveryPartnerId: String(row.deliveryPartnerId) } });
        ok(res, { history: row, changed }, changed ? 'Reward credited to the rider' : 'Already credited');
    }));
    r.post(both('/delivery/earning-addon-history/:id/cancel'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const { row, changed } = await addons.cancel(req.params.id, parse(historyAction, req.body).reason || '');
        if (changed) await recordAudit(req, 'delivery.earning_addon_cancel', { entity: 'earning_addon_history', entityId: row._id, meta: { reason: row.cancelReason } });
        ok(res, { history: row, changed }, changed ? 'Completion cancelled' : 'Already cancelled');
    }));
    r.post(both('/delivery/earning-addon-completions/check'), need('delivery', 'write'), asyncHandler(async (req, res) => {
        const { deliveryPartnerId } = parse(checkBody, req.body);
        ok(res, await addons.check(deliveryPartnerId), 'Completions checked');
    }));

    return r;
};
