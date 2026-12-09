import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { OnboardingScreen } from './settings.models.js';
import { adminGuard, maybeAdmin, adminMay } from './settings.guards.js';
import { ok, parse, oid } from './settings.kit.js';

/**
 * Onboarding slides (the screens a new user, driver or owner sees first), same paths as before:
 *   GET    /on-boarding, /on-boarding-driver, /on-boarding-owner   the apps read these without signing in (active slides only);
 *                                                                  the panel sends its admin token and sees all of them
 *   POST   /on-boarding            create   (taxi_cms write)
 *   PATCH  /on-boarding/:id        change   (taxi_cms write)
 *   DELETE /on-boarding/:id        remove   (taxi_cms write)
 * The list answers with the slides at `data.results` and, as before, `results`.
 */
const AUDIENCES = ['user', 'driver', 'owner'];
const body = z.object({
    audience: z.enum(AUDIENCES),
    order: z.coerce.number().int().min(0).max(999),
    title: z.string().trim().min(1, 'Onboarding title is required').max(120),
    description: z.string().trim().max(500),
    active: z.boolean(),
});

const view = (s) => ({ _id: String(s._id), id: String(s._id), audience: s.audience, screen: s.screen || s.audience, order: s.order ?? 0, title: s.title || '', description: s.description || '', active: s.active !== false, createdAt: s.createdAt, updatedAt: s.updatedAt });

export const createOnboardingRouter = ({ auth, audience }) => {
    const r = express.Router();
    const guard = adminGuard(auth);

    r.get('/', maybeAdmin(auth), asyncHandler(async (req, res) => {
        const filter = { $or: [{ audience }, { screen: audience }] };
        if (!adminMay(req, 'taxi_cms')) filter.active = { $ne: false };
        const rows = await OnboardingScreen.find(filter).sort({ order: 1, createdAt: 1 }).limit(100).lean();
        const results = rows.map(view);
        ok(res, { results }, 'OK', 200, { results });
    }));
    if (audience !== 'user') return r; // writes live under /on-boarding only (the audience is in the body)

    r.post('/', ...guard, need('taxi_cms', 'write'), asyncHandler(async (req, res) => {
        const b = parse(body.partial({ order: true, description: true, active: true }), req.body);
        const doc = await OnboardingScreen.create({ audience: b.audience, screen: b.audience, order: b.order ?? 1, title: b.title, description: b.description ?? '', active: b.active ?? true });
        await recordAudit(req, 'taxi.onboarding.create', { entity: 'taxi_onboarding', entityId: doc._id, after: view(doc.toObject()) });
        ok(res, view(doc.toObject()), 'Onboarding screen created', 201);
    }));

    r.patch('/:id', ...guard, need('taxi_cms', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'onboarding screen id');
        const b = parse(body.partial(), req.body);
        const set = { ...b };
        if (b.audience) set.screen = b.audience;
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        const before = await OnboardingScreen.findById(id).lean();
        if (!before) throw ApiError.notFound('Onboarding screen not found');
        const doc = await OnboardingScreen.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'taxi.onboarding.update', { entity: 'taxi_onboarding', entityId: id, before: view(before), after: view(doc) });
        ok(res, view(doc), 'Onboarding screen updated');
    }));

    r.delete('/:id', ...guard, need('taxi_cms', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'onboarding screen id');
        const doc = await OnboardingScreen.findByIdAndDelete(id).lean();
        if (!doc) throw ApiError.notFound('Onboarding screen not found');
        await recordAudit(req, 'taxi.onboarding.delete', { entity: 'taxi_onboarding', entityId: id, before: view(doc) });
        ok(res, { deleted: true }, 'Onboarding screen deleted');
    }));
    return r;
};
