import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { ApiError } from '../../platform/errors/ApiError.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { verifyAccessToken } from '../auth/token.js';
import { AdminAccount } from '../identity/admin.model.js';
import { can, isSuperLevel } from '../identity/permissions.js';
import { rooms, ADMIN_SECTIONS } from './rooms.js';

const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);

/** The token the client sent: Socket.IO `auth.token` (what the apps use), `?token=`, or an Authorization header. */
export const tokenFromHandshake = (handshake = {}) => {
    const fromAuth = handshake.auth?.token;
    const header = String(handshake.headers?.authorization || '');
    const raw = (typeof fromAuth === 'string' && fromAuth) || (typeof handshake.query?.token === 'string' && handshake.query.token) || (header.startsWith('Bearer ') ? header.slice(7) : '');
    return String(raw || '').replace(/^Bearer\s+/i, '').trim();
};

/**
 * Who is connecting. Reuses what the HTTP API does: the same access-token check and the same per-account check
 * (`auth.checkAccount`), so a rejected rider or a deactivated customer cannot hold a socket either. Admins are
 * re-read from the database the way `loadAdmin` does (deactivated, or signed out everywhere since the token was made).
 *
 *   -> { userId, role, vertical?, admin?: { permissions, adminLevel, zoneIds, isSuper } }
 */
export const createSocketAuthenticator = ({ config = defaultConfig, checkAccount, AdminModel = AdminAccount } = {}) => async (handshake) => {
    const token = tokenFromHandshake(handshake);
    if (!token) throw ApiError.unauthorized('Authentication token missing');
    let decoded;
    try { decoded = verifyAccessToken(token, config); } catch { throw ApiError.unauthorized('Invalid or expired token'); }
    const userId = String(decoded.userId || decoded.sub || '');
    const role = String(decoded.role || '').toUpperCase();
    if (!role || !mongoose.Types.ObjectId.isValid(userId)) throw ApiError.unauthorized('Invalid token');

    if (ADMIN_ROLES.has(role)) {
        const a = await AdminModel.findById(userId).lean();
        if (!a) throw ApiError.unauthorized('Account not found');
        if (a.isActive === false) throw ApiError.forbidden('This admin account is deactivated');
        const iat = Number(jwt.decode(token)?.iat ?? 0);
        if (a.sessionsValidFrom && iat <= Math.floor(new Date(a.sessionsValidFrom).getTime() / 1000)) throw ApiError.unauthorized('Session expired. Please sign in again.');
        const admin = {
            adminLevel: a.adminLevel, permissions: a.permissions || [], zoneIds: (a.foodZoneIds || []).map(String),
            isSuper: isSuperLevel(a.adminLevel),
        };
        return { userId, role, admin };
    }
    if (!['USER', 'RESTAURANT', 'DELIVERY_PARTNER', 'DRIVER', 'WORKER'].includes(role)) throw ApiError.forbidden('This account type cannot open a live connection');

    const checked = checkAccount ? await checkAccount(role, userId) : {};
    return { userId, role, vertical: checked.vertical };
};

/** The rooms a verified identity belongs to. Decided here from the token, never from what the client asks for. */
export const roomsForIdentity = (identity) => {
    const { role, userId } = identity;
    if (role === 'USER') return [rooms.user(userId), rooms.role('USER')];
    if (role === 'RESTAURANT') return [rooms.restaurant(userId), rooms.role('RESTAURANT')];
    if (role === 'DELIVERY_PARTNER') return [rooms.rider(userId), rooms.role('DELIVERY_PARTNER')];
    if (role === 'DRIVER') return [rooms.driver(userId), rooms.role('DRIVER')];
    if (role === 'WORKER') return [rooms.worker(userId), rooms.role('WORKER')];
    const out = [rooms.admin, rooms.role('ADMIN')];
    const a = identity.admin;
    const zoned = !a.isSuper && a.zoneIds.length > 0;
    for (const section of ADMIN_SECTIONS) {
        if (!can(a, section, 'read')) continue;
        if (section === 'orders' && zoned) a.zoneIds.forEach((z) => out.push(rooms.adminSectionZone(section, z)));
        else out.push(rooms.adminSection(section));
    }
    return out;
};
