import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { AdminAccount, publicAdmin } from '../../../../core/identity/admin.model.js';
import { AdminInvite } from '../../../../core/identity/adminInvite.model.js';
import { RESOURCES, normalizePermissions, can } from '../../../../core/identity/permissions.js';
import { hashPassword, passwordProblem, sha256, randomToken } from '../../../../core/identity/password.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { FoodZone } from './pricingConfig.models.js';
import { ok, parse, oid, qs, qBool, pageOf, metaOf, searchRe, isId } from './lib/kit.js';

const RANK = { platform_superadmin: 3, food_superadmin: 2, taxi_superadmin: 2, subadmin: 1 };
const INVITE_TTL_MS = 3 * 24 * 3600_000;

const idList = z.array(z.string().refine(isId, 'Invalid zone id')).max(200);
const fields = {
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z.string().trim().max(20).regex(/^[0-9+\-\s()]*$/, 'Invalid phone number'),
    role: z.string().trim().min(1).max(60),
    adminLevel: z.enum(['food_superadmin', 'taxi_superadmin', 'subadmin']),
    permissions: z.array(z.string().max(60)).max(100),
    food_zone_ids: idList,
    isActive: z.boolean(),
};
const createBody = z.object({
    name: fields.name, email: fields.email, phone: fields.phone.optional(), role: fields.role.optional(),
    adminLevel: fields.adminLevel.optional(), permissions: fields.permissions.optional(), food_zone_ids: fields.food_zone_ids.optional(),
    active: z.boolean().optional(), isActive: z.boolean().optional(),
    password: z.string().max(200), password_confirmation: z.string().max(200).optional(),
});
const updateBody = z.object({
    name: fields.name.optional(), email: fields.email.optional(), phone: fields.phone.optional(), role: fields.role.optional(),
    adminLevel: fields.adminLevel.optional(), permissions: fields.permissions.optional(), food_zone_ids: fields.food_zone_ids.optional(),
    active: z.boolean().optional(), isActive: z.boolean().optional(),
    password: z.string().max(200).optional().or(z.literal('')), password_confirmation: z.string().max(200).optional(),
});
const inviteBody = z.object({
    email: fields.email, role: fields.role.optional(), adminLevel: fields.adminLevel.optional(),
    permissions: fields.permissions.optional(), food_zone_ids: fields.food_zone_ids.optional(),
});

/**
 * Admin account management (`/food/admin/admin-management`). Who may do what:
 *   - needs the `subadmins` permission (write to change anything);
 *   - an admin can only manage accounts BELOW their own level, never themselves (no self-promotion, no self-delete);
 *   - a platform super admin creates food super admins; everyone else creates sub-admins only;
 *   - a sub-admin can hand out only permissions and zones they hold themselves.
 */
export const createAdminAccountsRouter = ({ sessions = defaultSessions } = {}) => {
    const r = express.Router();

    const targetOf = async (req) => {
        const t = await AdminAccount.findById(oid(req.params.id, 'admin id'));
        if (!t) throw ApiError.notFound('Admin not found');
        return t;
    };
    const mustOutrank = (req, target) => {
        if (String(target._id) === req.admin.id) throw ApiError.forbidden('You cannot change or delete your own account here');
        const mine = RANK[req.admin.adminLevel] || 0;
        if (mine <= (RANK[target.adminLevel] || 0)) throw ApiError.forbidden('You can only manage accounts below your own level');
    };
    /** What this actor may grant: their own permissions (super admins: anything) and zones within their own scope. */
    const checkGrant = (req, { permissions, zoneIds, level }) => {
        if ((level === 'food_superadmin' || level === 'taxi_superadmin') && req.admin.adminLevel !== 'platform_superadmin') throw ApiError.forbidden('Only a platform super admin can create a food or taxi super admin');
        if (!req.admin.isSuper) {
            for (const p of permissions) {
                const [res, act] = p.split('.');
                if (!can(req.admin, res, act || 'write')) throw ApiError.forbidden(`You cannot grant ${p}: you do not have it yourself`);
            }
            if (req.admin.zoneIds.length) {
                if (!zoneIds.length) throw ApiError.forbidden('You can only assign zones you have access to');
                for (const z of zoneIds) if (!req.admin.zoneIds.includes(String(z))) throw ApiError.forbidden('You can only assign zones you have access to');
            }
        }
    };
    const checkZones = async (zoneIds) => {
        if (!zoneIds.length) return;
        const n = await FoodZone.countDocuments({ _id: { $in: zoneIds } });
        if (n !== new Set(zoneIds.map(String)).size) throw ApiError.badRequest('One or more zones do not exist');
    };
    const level = (v) => v || 'subadmin';
    const shape = (body, lvl) => ({
        permissions: lvl.endsWith('_superadmin') ? [] : normalizePermissions(body.permissions),
        zoneIds: lvl.endsWith('_superadmin') ? [] : (body.food_zone_ids || []).map((z) => oid(z, 'zone id')),
    });
    const endSessions = async (a) => {
        await AdminAccount.updateOne({ _id: a._id }, { $set: { sessionsValidFrom: new Date() } });
        await sessions.revokeAll(String(a._id), 'ADMIN');
        await sessions.revokeAll(String(a._id), 'SUPER_ADMIN');
    };
    const send = (res, list, extra = {}) => ok(res, { results: list, ...extra }, 'OK', 200, { results: list });

    r.get('/permissions', need('subadmins'), (_req, res) => send(res, [...RESOURCES]));

    r.get('/assignable-zones', need('subadmins'), asyncHandler(async (req, res) => {
        const filter = { isActive: true };
        if (!req.admin.isSuper && req.admin.zoneIds.length) filter._id = { $in: req.admin.zoneIds };
        const zones = await FoodZone.find(filter).select('name zoneName').sort({ name: 1 }).limit(1000).lean();
        send(res, zones.map((z) => ({ id: String(z._id), _id: String(z._id), name: z.name, zoneName: z.zoneName || z.name })));
    }));

    r.get('/admins', need('subadmins'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = {};
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ name: search }, { email: search }, { phone: search }];
        const active = qBool(req.query, 'isActive');
        if (active !== undefined) filter.isActive = active;
        const [rows, total, activeCount] = await Promise.all([
            AdminAccount.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            AdminAccount.countDocuments(filter), AdminAccount.countDocuments({ isActive: true }),
        ]);
        send(res, rows.map(publicAdmin), { meta: metaOf(total, page, limit), summary: { total, active: activeCount } });
    }));

    r.get('/admins/:id', need('subadmins'), asyncHandler(async (req, res) => {
        const a = await targetOf(req);
        ok(res, publicAdmin(a));
    }));

    r.post('/admins', need('subadmins', 'write'), asyncHandler(async (req, res) => {
        const body = parse(createBody, req.body);
        if (body.password_confirmation !== undefined && body.password_confirmation !== body.password) throw ApiError.badRequest('Passwords do not match');
        const problem = passwordProblem(body.password);
        if (problem) throw ApiError.badRequest(problem);
        const lvl = level(body.adminLevel);
        const { permissions, zoneIds } = shape(body, lvl);
        checkGrant(req, { permissions, zoneIds, level: lvl });
        await checkZones(zoneIds);
        let a;
        try {
            a = await AdminAccount.create({
                name: body.name, email: body.email, phone: body.phone || '', role: body.role || (lvl === 'subadmin' ? 'Operations Subadmin' : 'Food Superadmin'),
                adminLevel: lvl, permissions, foodZoneIds: zoneIds, isActive: body.isActive ?? body.active ?? true,
                passwordHash: await hashPassword(body.password), passwordChangedAt: new Date(), createdBy: req.admin.id,
            });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('An admin with this email already exists');
            throw err;
        }
        await recordAudit(req, 'admin.create', { entity: 'admin', entityId: a._id, after: { email: a.email, adminLevel: lvl, permissions, zones: zoneIds } });
        ok(res, publicAdmin(a), 'Admin created', 201);
    }));

    r.patch('/admins/:id', need('subadmins', 'write'), asyncHandler(async (req, res) => {
        const body = parse(updateBody, req.body);
        const t = await targetOf(req);
        mustOutrank(req, t);
        const lvl = level(body.adminLevel || t.adminLevel);
        const set = {};
        let revoke = false;
        for (const k of ['name', 'email', 'phone', 'role']) if (body[k] !== undefined) set[k] = body[k];
        const active = body.isActive ?? body.active;
        if (active !== undefined && active !== t.isActive) { set.isActive = active; if (!active) revoke = true; }
        if (body.adminLevel !== undefined || body.permissions !== undefined || body.food_zone_ids !== undefined) {
            const keep = lvl === 'subadmin' && body.adminLevel === undefined;
            const s = shape({ permissions: body.permissions ?? (keep ? t.permissions : []), food_zone_ids: body.food_zone_ids ?? (keep ? t.foodZoneIds.map(String) : []) }, lvl);
            checkGrant(req, { permissions: s.permissions, zoneIds: s.zoneIds, level: lvl });
            await checkZones(s.zoneIds);
            Object.assign(set, { adminLevel: lvl, permissions: s.permissions, foodZoneIds: s.zoneIds });
            revoke = true; // access changed: old tokens must not keep the old access
        }
        if (body.password) {
            if (body.password_confirmation !== undefined && body.password_confirmation !== body.password) throw ApiError.badRequest('Passwords do not match');
            const problem = passwordProblem(body.password);
            if (problem) throw ApiError.badRequest(problem);
            set.passwordHash = await hashPassword(body.password);
            set.passwordChangedAt = new Date();
            set.failedLogins = 0; set.lockedUntil = null;
            revoke = true;
        }
        let updated;
        try {
            updated = await AdminAccount.findByIdAndUpdate(t._id, { $set: set }, { new: true, runValidators: true });
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('An admin with this email already exists');
            throw err;
        }
        if (revoke) await endSessions(updated);
        await recordAudit(req, 'admin.update', {
            entity: 'admin', entityId: t._id,
            before: { name: t.name, email: t.email, adminLevel: t.adminLevel, permissions: t.permissions, isActive: t.isActive },
            after: { ...set, passwordHash: undefined, passwordChanged: Boolean(set.passwordHash) },
        });
        ok(res, publicAdmin(updated), 'Admin updated');
    }));

    r.delete('/admins/:id', need('subadmins', 'write'), asyncHandler(async (req, res) => {
        const t = await targetOf(req);
        mustOutrank(req, t);
        await AdminAccount.deleteOne({ _id: t._id });
        await endSessions(t);
        await recordAudit(req, 'admin.delete', { entity: 'admin', entityId: t._id, before: { email: t.email, adminLevel: t.adminLevel } });
        ok(res, null, 'Admin deleted');
    }));

    // Invitations: the person chooses their own password by signing up with the one-time code.
    r.post('/invites', need('subadmins', 'write'), asyncHandler(async (req, res) => {
        const body = parse(inviteBody, req.body);
        const lvl = level(body.adminLevel);
        const { permissions, zoneIds } = shape(body, lvl);
        checkGrant(req, { permissions, zoneIds, level: lvl });
        await checkZones(zoneIds);
        if (await AdminAccount.exists({ email: body.email })) throw ApiError.conflict('An admin with this email already exists');
        const code = randomToken(24);
        const invite = await AdminInvite.create({
            email: body.email, codeHash: sha256(code), role: body.role || 'Operations Subadmin', adminLevel: lvl,
            permissions, foodZoneIds: zoneIds, createdBy: req.admin.id, expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        });
        await recordAudit(req, 'admin.invite', { entity: 'admin_invite', entityId: invite._id, after: { email: body.email, adminLevel: lvl, permissions } });
        // The code is shown once, to the inviting admin, who passes it on. It is not stored in the clear.
        ok(res, { inviteId: String(invite._id), inviteCode: code, email: body.email, expiresAt: invite.expiresAt }, 'Invitation created', 201);
    }));

    return r;
};
