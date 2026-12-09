import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { sessions as defaultSessions } from '../../../../core/auth/sessions.js';
import { AdminAccount, publicAdmin, tokenRoleOf } from '../../../../core/identity/admin.model.js';
import { AdminInvite } from '../../../../core/identity/adminInvite.model.js';
import { loadAdmin } from '../../../../core/identity/adminGuard.js';
import { hashPassword, verifyPassword, passwordProblem, sha256 } from '../../../../core/identity/password.js';
import { safeSignatureEqual } from '../../../../platform/util/safeCompare.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { defaultMailer } from '../../../../core/notifications/mailer.js';
import { ok, parse } from './lib/kit.js';
import { config } from '../../../../platform/config/env.js';

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const RESET_TTL_MS = 10 * 60_000;
const RESET_MAX_TRIES = 5;
const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);

const email = z.string().trim().toLowerCase().email().max(254);
const loginBody = z.object({ email, password: z.string().min(1).max(200) }).strict();
const signupBody = z.object({
    name: z.string().trim().min(2).max(120),
    email,
    password: z.string().max(200),
    inviteCode: z.string().trim().min(10).max(200).optional(),
    otp: z.string().trim().min(10).max(200).optional(), // the panel's signup form names the field `otp`
});
const profileBody = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().max(20).regex(/^[0-9+\-\s()]*$/, 'Invalid phone number').optional(),
    profileImage: z.string().trim().max(500).optional(),
}).strict();
const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }).strict();
const forgotBody = z.object({ email }).strict();
const resetBody = z.object({ email, otp: z.string().trim().regex(/^\d{4,6}$/, 'Enter the code from your email'), newPassword: z.string().max(200) }).strict();

const GENERIC_LOGIN_ERROR = 'Invalid email or password';

/**
 * Admin sign-in, sign-up by invitation, password reset and profile.
 *
 *   POST /qc/auth/admin/login                      email + password -> { accessToken, refreshToken, user }
 *   POST /qc/auth/admin/signup                     name, email, password, inviteCode (one-time, from an admin)
 *   POST /auth/admin/forgot-password/request-otp     always answers the same, whether or not the email exists
 *   POST /auth/admin/forgot-password/reset           email + 6-digit code + new password
 *   GET  /qc/auth/me                               the signed-in admin (other roles fall through to their own router)
 *   POST /qc/auth/refresh-token, /qc/auth/logout (admin tokens only; others fall through)
 *   PATCH /auth/admin/profile, POST /auth/admin/change-password
 *
 * Passwords are scrypt hashes. A wrong password and an unknown email give the same answer in the same time. Five wrong
 * passwords lock the account for 15 minutes. A password change or reset ends every session of that account.
 */
export const createAdminAuth = ({ auth, limiters = {}, sessions = defaultSessions, mailer = defaultMailer, now = () => new Date() } = {}) => {
    const passThrough = (_q, _r, n) => n();
    const authLimit = limiters.authRateLimiter || passThrough;

    const issueFor = async (admin, req) => {
        const pair = await sessions.issue({ userId: String(admin._id), role: tokenRoleOf(admin) });
        return { ...pair, user: publicAdmin(admin), admin: publicAdmin(admin) };
    };

    const endAllSessions = async (admin) => {
        await AdminAccount.updateOne({ _id: admin._id }, { $set: { sessionsValidFrom: now() } });
        await sessions.revokeAll(String(admin._id), tokenRoleOf(admin));
        // Tokens may have been issued as either role if the level changed; revoke both.
        await sessions.revokeAll(String(admin._id), admin.adminLevel === 'platform_superadmin' ? 'ADMIN' : 'SUPER_ADMIN');
    };

    // ------------------------------------------------------------------------------- public: login / signup / reset
    const foodAuthRouter = express.Router(); // mounted at /v1/qc/auth/admin
    const accountRouter = express.Router(); // mounted at /v1/auth/admin

    foodAuthRouter.post('/login', authLimit, asyncHandler(async (req, res) => {
        const { email: addr, password } = parse(loginBody, req.body);
        const admin = await AdminAccount.findOne({ email: addr }).select('+passwordHash');
        if (!config.otp?.relaxedLimits && admin?.lockedUntil && admin.lockedUntil > now()) {
            // Still spend the hashing time so a locked account is not distinguishable by speed.
            await verifyPassword(password, null);
            throw ApiError.tooMany('Too many failed attempts. Try again in a few minutes.');
        }
        const good = await verifyPassword(password, admin?.passwordHash);
        if (!admin || !good) {
            if (admin && !config.otp?.relaxedLimits) {
                const bumped = await AdminAccount.findOneAndUpdate({ _id: admin._id }, { $inc: { failedLogins: 1 } }, { new: true });
                if (bumped.failedLogins >= MAX_FAILED) await AdminAccount.updateOne({ _id: admin._id }, { $set: { lockedUntil: new Date(now().getTime() + LOCK_MS), failedLogins: 0 } });
            }
            throw ApiError.unauthorized(GENERIC_LOGIN_ERROR);
        }
        if (admin.isActive === false) throw ApiError.forbidden('This admin account is deactivated. Please contact a super admin.');
        await AdminAccount.updateOne({ _id: admin._id }, { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: now() } });
        const out = await issueFor(admin, req);
        req.admin = { id: String(admin._id), name: admin.name };
        await recordAudit(req, 'admin.login', { entity: 'admin', entityId: admin._id });
        return ok(res, out, 'Login successful');
    }));

    foodAuthRouter.post('/signup', authLimit, asyncHandler(async (req, res) => {
        const body = parse(signupBody, req.body);
        const code = body.inviteCode || body.otp;
        if (!code) throw ApiError.badRequest('An invitation code is required to create an admin account');
        const problem = passwordProblem(body.password);
        if (problem) throw ApiError.badRequest(problem);

        // Claim the invite in one conditional update: two people with the same code cannot both win.
        const invite = await AdminInvite.findOneAndUpdate(
            { codeHash: sha256(code), email: body.email, usedAt: null, expiresAt: { $gt: now() } },
            { $set: { usedAt: now() } },
        ).lean();
        if (!invite) throw ApiError.badRequest('This invitation is invalid, expired or already used');
        let admin;
        try {
            admin = await AdminAccount.create({
                name: body.name, email: body.email, passwordHash: await hashPassword(body.password),
                role: invite.role, adminLevel: invite.adminLevel, permissions: invite.permissions,
                foodZoneIds: invite.foodZoneIds, createdBy: invite.createdBy, passwordChangedAt: now(),
            });
        } catch (err) {
            await AdminInvite.updateOne({ _id: invite._id }, { $set: { usedAt: null } }); // give the invite back
            if (err?.code === 11000) throw ApiError.conflict('An admin with this email already exists');
            throw err;
        }
        const out = await issueFor(admin, req);
        req.admin = { id: String(admin._id), name: admin.name };
        await recordAudit(req, 'admin.signup', { entity: 'admin', entityId: admin._id, meta: { inviteId: invite._id, level: invite.adminLevel } });
        return ok(res, out, 'Account created', 201);
    }));

    accountRouter.post('/forgot-password/request-otp', authLimit, asyncHandler(async (req, res) => {
        const { email: addr } = parse(forgotBody, req.body);
        const admin = await AdminAccount.findOne({ email: addr, isActive: true }).select('+resetCodeExpiresAt');
        // Same answer either way; the work below happens only for a real account and is not observable from outside.
        if (admin && (config.otp?.relaxedLimits || !(admin.resetCodeExpiresAt && admin.resetCodeExpiresAt.getTime() - now().getTime() > RESET_TTL_MS - 60_000))) {
            const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
            await AdminAccount.updateOne({ _id: admin._id }, { $set: { resetCodeHash: sha256(`${admin._id}:${code}`), resetCodeExpiresAt: new Date(now().getTime() + RESET_TTL_MS), resetCodeTries: 0 } });
            await mailer.send({ to: admin.email, subject: 'Your admin password reset code', text: `Your code is ${code}. It expires in 10 minutes.` }).catch(() => {});
        }
        return ok(res, null, 'If this email belongs to an admin, a code has been sent.');
    }));

    accountRouter.post('/forgot-password/reset', authLimit, asyncHandler(async (req, res) => {
        const { email: addr, otp, newPassword } = parse(resetBody, req.body);
        const problem = passwordProblem(newPassword);
        if (problem) throw ApiError.badRequest(problem);
        const bad = ApiError.badRequest('The code is invalid or has expired');
        const admin = await AdminAccount.findOne({ email: addr, isActive: true }).select('+resetCodeHash +resetCodeExpiresAt +resetCodeTries');
        const maxTries = config.otp?.relaxedLimits ? Number.MAX_SAFE_INTEGER : RESET_MAX_TRIES;
        if (!admin || !admin.resetCodeHash || !admin.resetCodeExpiresAt || admin.resetCodeExpiresAt <= now() || admin.resetCodeTries >= maxTries) throw bad;
        // Count the try BEFORE comparing, so parallel guesses cannot exceed the limit.
        const tried = await AdminAccount.findOneAndUpdate({ _id: admin._id, resetCodeTries: { $lt: maxTries } }, { $inc: { resetCodeTries: 1 } }, { new: true });
        if (!tried) throw bad;
        // In development (never production: the config drops it there) the fixed code also opens a reset that was really requested.
        const devCode = !config.isProd && config.otp?.fixedCode;
        if (!(devCode && otp === devCode) && !safeSignatureEqual(admin.resetCodeHash, sha256(`${admin._id}:${otp}`))) throw bad;
        // Consume the code atomically: a second request with the same code finds nothing to consume.
        const used = await AdminAccount.findOneAndUpdate(
            { _id: admin._id, resetCodeHash: admin.resetCodeHash },
            { $set: { passwordHash: await hashPassword(newPassword), passwordChangedAt: now(), resetCodeHash: '', resetCodeExpiresAt: null, resetCodeTries: 0, failedLogins: 0, lockedUntil: null } },
            { new: true },
        );
        if (!used) throw bad;
        await endAllSessions(used);
        req.admin = { id: String(used._id), name: used.name };
        await recordAudit(req, 'admin.password_reset', { entity: 'admin', entityId: used._id });
        return ok(res, null, 'Password updated. Please sign in.');
    }));

    // ------------------------------------------------------------------------------- shared paths: admin tokens only
    const meRouter = express.Router();
    const refreshRouter = express.Router();
    const logoutRouter = express.Router();
    const adminTokenOrNext = (req, _res, next) => (ADMIN_ROLES.has(req.user?.role) ? next() : next('router'));

    const refreshTokenOf = (req) => (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '');
    const isAdminRefresh = (req, _res, next) => {
        try { return ADMIN_ROLES.has(String(verifyRefreshToken(refreshTokenOf(req)).role).toUpperCase()) ? next() : next('router'); } catch { return next('router'); }
    };

    meRouter.get('/', auth.authenticate, adminTokenOrNext, loadAdmin, asyncHandler(async (req, res) => {
        const admin = await AdminAccount.findById(req.admin.id);
        return ok(res, { user: publicAdmin(admin), admin: publicAdmin(admin) }, 'OK', 200, { user: publicAdmin(admin) });
    }));

    refreshRouter.post('/', authLimit, isAdminRefresh, asyncHandler(async (req, res) => {
        const pair = await sessions.refresh(refreshTokenOf(req), {
            check: async ({ userId, role }) => {
                const a = await AdminAccount.findById(userId).lean();
                if (!a || a.isActive === false) throw ApiError.unauthorized('Account not available');
                if (tokenRoleOf(a) !== role) throw ApiError.unauthorized('Please sign in again');
            },
        });
        return ok(res, { accessToken: pair.accessToken, refreshToken: pair.refreshToken }, 'Token refreshed');
    }));

    logoutRouter.post('/', isAdminRefresh, asyncHandler(async (req, res) => {
        await sessions.revoke(refreshTokenOf(req));
        return ok(res, null, 'Logged out');
    }));

    // ------------------------------------------------------------------------------- signed-in: profile, password
    const selfRouter = express.Router(); // mounted at /v1/auth/admin, after accountRouter
    selfRouter.patch('/profile', auth.authenticate, adminTokenOrNext, loadAdmin, asyncHandler(async (req, res) => {
        const patch = parse(profileBody, req.body);
        const before = await AdminAccount.findById(req.admin.id).lean();
        const admin = await AdminAccount.findByIdAndUpdate(req.admin.id, { $set: patch }, { new: true, runValidators: true });
        await recordAudit(req, 'admin.profile_update', { entity: 'admin', entityId: req.admin.id, before: { name: before.name, phone: before.phone }, after: patch });
        return ok(res, { admin: publicAdmin(admin), user: publicAdmin(admin) }, 'Profile updated');
    }));

    selfRouter.post('/change-password', auth.authenticate, adminTokenOrNext, loadAdmin, asyncHandler(async (req, res) => {
        const { currentPassword, newPassword } = parse(changePasswordBody, req.body);
        const problem = passwordProblem(newPassword);
        if (problem) throw ApiError.badRequest(problem);
        const admin = await AdminAccount.findById(req.admin.id).select('+passwordHash');
        if (!(await verifyPassword(currentPassword, admin.passwordHash))) throw ApiError.badRequest('Current password is incorrect');
        if (currentPassword === newPassword) throw ApiError.badRequest('Choose a new password that is different from the current one');
        await AdminAccount.updateOne({ _id: admin._id }, { $set: { passwordHash: await hashPassword(newPassword), passwordChangedAt: now() } });
        await endAllSessions(admin);
        await recordAudit(req, 'admin.password_change', { entity: 'admin', entityId: admin._id });
        // The caller's own old tokens just died with the rest; hand back a fresh pair so they stay signed in. JWT times are
        // whole seconds, so wait for the next one: a token minted in the revocation second would be treated as revoked too.
        await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 5));
        const out = await issueFor(await AdminAccount.findById(admin._id), req);
        return ok(res, { accessToken: out.accessToken, refreshToken: out.refreshToken }, 'Password changed');
    }));

    accountRouter.use(selfRouter);
    return { foodAuthRouter, accountRouter, meRouter, refreshRouter, logoutRouter };
};
