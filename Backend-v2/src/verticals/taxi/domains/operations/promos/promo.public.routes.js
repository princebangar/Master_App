import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { ROLES, requireRoles } from '../../../../../core/auth/guards.js';
import { ok, parse, isId, qs } from '../../catalog/lib.js';
import { toLatLng } from '../../rides/trip.js';
import { promoLocationIds, audienceOf } from './promo.rules.js';

/**
 * The passenger's side of promo codes (`/api/v1/taxi/promos`), same paths and answers as the old backend:
 *   POST /validate   is this code usable here, and what would it give? (never consumes a use: the booking does)
 *   GET  /available  the codes this passenger can use now in a service location
 * A code that cannot be used is a 200 with `eligible: false` and a reason (the app shows the message), as before.
 */
const schema = z.object({
    code: z.string().trim().max(40), fare: z.coerce.number().finite().min(0).max(10_000_000),
    service_location_id: z.string().trim().optional(), transport_type: z.string().trim().max(20).optional(),
    vehicleTypeId: z.string().trim().optional(), paymentMethod: z.string().trim().max(20).optional(),
    pickup: z.any().optional(),
});

const listItem = (p) => ({
    _id: p._id, id: String(p._id), code: p.code, transport_type: p.transport_type, service_location_id: p.service_location_id, service_location_ids: promoLocationIds(p),
    user_specific: audienceOf(p) === 'specific_user', audience_type: audienceOf(p), minimum_trip_amount: Number(p.minimum_trip_amount || 0), maximum_discount_amount: Number(p.maximum_discount_amount || 0),
    cumulative_max_discount_amount: Number(p.cumulative_max_discount_amount || 0), discount_type: p.discount_type || 'percentage', discount_percentage: Number(p.discount_percentage || 0), discount_amount: Number(p.discount_amount || 0),
    uses_per_user: Number(p.uses_per_user || 0), max_uses_total: Number(p.max_uses_total || 0), vehicle_type_ids: (p.vehicle_type_ids || []).map(String), payment_methods: p.payment_methods || [],
    from_date: p.from_date, to_date: p.to_date,
});

export const createPromoPublicRouter = ({ auth, limiters = {}, promos, fare }) => {
    const r = express.Router();
    r.use(auth.authenticate, requireRoles(ROLES.USER), ...(limiters.apiRateLimiter ? [limiters.apiRateLimiter] : []));

    const normalizeMethod = (m) => { const w = String(m || '').trim().toLowerCase(); return w === 'cash' ? 'cash' : (w === 'online' || w === 'wallet') ? 'online' : null; };

    r.post('/validate', asyncHandler(async (req, res) => {
        const b = parse(schema, req.body);
        const serviceLocationId = isId(b.service_location_id || '') ? b.service_location_id : null;
        const t = String(b.transport_type || 'taxi').toLowerCase().replace(/\s+/g, '_');
        const context = { serviceLocationId, vehicleTypeId: isId(b.vehicleTypeId || '') ? b.vehicleTypeId : null, paymentMethod: normalizeMethod(b.paymentMethod), zoneId: null, at: undefined };
        const point = b.pickup ? toLatLng(b.pickup) : null;
        if (point) { const zone = await fare.zoneAt(point, serviceLocationId); if (zone) { context.zoneId = zone._id; context.serviceLocationId = context.serviceLocationId || zone.service_location_id || null; } }
        if (t !== 'taxi' && t !== 'all') return ok(res, { eligible: false, reason: 'TRANSPORT_TYPE_MISMATCH', message: 'This promo code is not valid for this transport type.' });
        try {
            const ev = await promos.evaluate({ userId: req.user.userId, code: b.code, fare: b.fare, context });
            ok(res, { eligible: true, promo: promos.publicView(ev), breakdown: { fare_before_discount: ev.fareTotal, discount_amount: ev.discount, fare_after_discount: ev.payable } });
        } catch (err) {
            if (!(err instanceof ApiError) || err.statusCode !== 400) throw err;
            ok(res, { eligible: false, reason: err.code || 'REFUSED', message: err.message });
        }
    }));

    r.get('/available', asyncHandler(async (req, res) => {
        const loc = qs(req.query, 'service_location_id', 30);
        if (!isId(loc)) throw ApiError.badRequest('service_location_id is required');
        const fareTotal = Number(qs(req.query, 'fare', 14));
        const rows = await promos.availableFor({
            userId: req.user.userId, serviceLocationId: loc, vehicleTypeId: isId(qs(req.query, 'vehicleTypeId', 30)) ? qs(req.query, 'vehicleTypeId', 30) : null,
            paymentMethod: normalizeMethod(qs(req.query, 'paymentMethod', 20)), fareTotal: Number.isFinite(fareTotal) && fareTotal > 0 ? fareTotal : null,
            limit: Math.min(100, Math.max(1, parseInt(qs(req.query, 'limit', 4), 10) || 50)),
        });
        ok(res, rows.map(listItem));
    }));

    return r;
};
