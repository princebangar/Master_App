import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { recordAudit } from '../../../../../core/audit/audit.js';
import { can } from '../../../../../core/identity/permissions.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiServiceLocation } from '../../catalog/models/geo.models.js';
import { ok, parse, isId, oid, qs, pageOf, paginatorOf, withId, adminChain, needAny, money, percent, flag, idList, objectId } from '../../catalog/lib.js';
import { PromoCode, PromoRedemption, Banner, BroadcastNotification } from './promo.models.js';
import { normalizeCode, parseDay, promoLocationIds, audienceOf, IST_OFFSET_MS, money2 } from './promo.rules.js';

/**
 * Admin: promo codes (`/admin/promos`) and the bootstrap the Promotions pages load (`/admin/promotions/bootstrap`). Guard: `taxi_promotions`
 * (read to look, write to change); the bootstrap also serves the notification and banner pages (`taxi_cms`), each part only to who may read it.
 *
 * The panel sends dates as `from` / `to` (a calendar day in India: see promo.rules.js parseDay) and money as strings; both spellings of
 * the dates are accepted and returned. A code that has been used is never hard-deleted (deactivate it) and never renamed.
 */
const P = 'taxi_promotions';
const read = needAny(P, 'read');
const write = needAny(P, 'write');

const istDay = (d) => (d ? new Date(new Date(d).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) : '');
const intLike = z.preprocess((v) => (v === '' || v === null || v === undefined ? 0 : v), z.coerce.number().int().min(0).max(1_000_000_000));
const methods = z.array(z.enum(['cash', 'online'])).max(2);
const dateLike = z.union([z.string().trim().max(40), z.date()]).optional();

const body = z.object({
    code: z.string().trim().min(3, 'The code needs at least 3 characters').max(30).regex(/^[A-Za-z0-9_-]+$/, 'Use letters, digits, - and _ only'),
    service_location_ids: idList.optional(), service_location_id: z.union([objectId, z.literal(''), z.null()]).optional(),
    zone_ids: idList.optional(), vehicle_type_ids: idList.optional(), payment_methods: methods.optional(),
    transport_type: z.string().trim().max(20).optional(),
    audience_type: z.enum(['all', 'specific_user', 'new_users']).optional(), user_id: z.union([objectId, z.literal(''), z.null()]).optional(),
    discount_type: z.enum(['percentage', 'flat']).optional(), discount_percentage: percent.optional(), discount_amount: money.optional(),
    minimum_trip_amount: money.optional(), maximum_discount_amount: money.optional(), cumulative_max_discount_amount: money.optional(),
    from: dateLike, to: dateLike, from_date: dateLike, to_date: dateLike,
    uses_per_user: intLike.optional(), max_uses_total: intLike.optional(), active: flag.optional(),
}).passthrough();

const FIELDS = ['zone_ids', 'vehicle_type_ids', 'payment_methods', 'audience_type', 'discount_type', 'discount_percentage', 'discount_amount', 'minimum_trip_amount', 'maximum_discount_amount', 'cumulative_max_discount_amount', 'uses_per_user', 'max_uses_total', 'active'];

const view = (p) => withId({
    ...p, service_location_ids: promoLocationIds(p), audience_type: audienceOf(p), discount_type: p.discount_type || 'percentage',
    from: istDay(p.from_date), to: istDay(p.to_date), from_date: p.from_date, to_date: p.to_date,
});

export const createPromoAdmin = ({ auth }) => {
    /** The fields to store from a validated body (only the whitelist; `partial` = an update: absent stays as it is). */
    const toDoc = async (b, { partial = false, current = null } = {}) => {
        const doc = {};
        for (const k of FIELDS) if (b[k] !== undefined) doc[k] = typeof b[k] === 'number' && !Number.isInteger(b[k]) ? money2(b[k]) : b[k];
        if (b.transport_type !== undefined) { const t = String(b.transport_type || 'all').toLowerCase().replace(/\s+/g, '_'); doc.transport_type = t === 'texi' ? 'taxi' : t || 'all'; }

        const ids = b.service_location_ids !== undefined ? b.service_location_ids : (b.service_location_id ? [b.service_location_id] : undefined);
        if (ids !== undefined) {
            const uniq = [...new Set(ids.map(String))];
            const found = uniq.length ? await TaxiServiceLocation.find({ _id: { $in: uniq.map((i) => oid(i)) } }).select('name service_location_name').lean() : [];
            if (found.length !== uniq.length) throw ApiError.badRequest('One of the service locations does not exist');
            doc.service_location_ids = found.map((f) => f._id); doc.service_location_id = found[0]?._id || null;
            doc.service_location_names = found.map((f) => f.service_location_name || f.name); doc.service_location_name = doc.service_location_names[0] || '';
        }
        const fromRaw = b.from ?? b.from_date; const toRaw = b.to ?? b.to_date;
        if (fromRaw !== undefined) { doc.from_date = parseDay(fromRaw, 'from'); if (!doc.from_date) throw ApiError.badRequest('from: not a valid date'); }
        if (toRaw !== undefined) { doc.to_date = parseDay(toRaw, 'to'); if (!doc.to_date) throw ApiError.badRequest('to: not a valid date'); }

        const merged = { ...(current || {}), ...doc };
        if (!partial && (!doc.from_date || !doc.to_date)) throw ApiError.badRequest('Choose the dates the code is valid between');
        if (merged.from_date && merged.to_date && new Date(merged.to_date) < new Date(merged.from_date)) throw ApiError.badRequest('The end date cannot be before the start date');

        const type = merged.discount_type || 'percentage';
        if (type === 'percentage' && !(Number(merged.discount_percentage) > 0)) throw ApiError.badRequest('Enter a discount percentage between 0 and 100');
        if (type === 'flat' && !(Number(merged.discount_amount) > 0)) throw ApiError.badRequest('Enter a flat discount amount');

        if (b.audience_type !== undefined || b.user_id !== undefined) {
            const audience = merged.audience_type || 'all';
            if (audience === 'specific_user') {
                const uid = b.user_id || current?.user_id;
                if (!isId(String(uid || ''))) throw ApiError.badRequest('Choose the passenger this code is for');
                const c = await Customer.findById(uid).select('name').lean();
                if (!c) throw ApiError.badRequest('That passenger does not exist');
                doc.user_id = String(uid); doc.user_name = c.name || ''; doc.user_specific = true;
            } else { doc.user_id = ''; doc.user_name = ''; doc.user_specific = false; }
        }
        return doc;
    };

    const router = express.Router();
    router.use(adminChain(auth));

    router.get('/service-locations', read, asyncHandler(async (_req, res) => {
        const rows = await TaxiServiceLocation.find({}).sort({ name: 1 }).limit(200).select('name service_location_name').lean();
        ok(res, { results: rows.map((r) => withId({ ...r, service_location_name: r.service_location_name || r.name })) });
    }));

    /** Passengers for the "specific user" dropdown: names and the last 4 digits of the phone, never more. */
    router.get('/users', read, asyncHandler(async (req, res) => {
        const search = qs(req.query, 'search', 40) || qs(req.query, 'q', 40);
        const filter = { deletedAt: null, ...(search ? { $or: [{ name: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }, { phone: { $regex: `${search.replace(/\D/g, '') || '^$'}$` } }] } : {}) };
        const rows = await Customer.find(filter).sort({ createdAt: -1 }).limit(50).select('name phone').lean();
        ok(res, { results: rows.map((c) => ({ _id: String(c._id), id: String(c._id), name: c.name || 'Customer', phone: c.phone ? `******${String(c.phone).slice(-4)}` : '' })) });
    }));

    router.get('/', read, asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 200 });
        const filter = {};
        const loc = qs(req.query, 'service_location_id', 30);
        if (isId(loc)) filter.$or = [{ service_location_ids: oid(loc) }, { service_location_id: oid(loc) }, { service_location_ids: { $size: 0 }, service_location_id: null }];
        const t = qs(req.query, 'transport_type', 20); if (t) filter.transport_type = t;
        const a = qs(req.query, 'active', 6); if (a === 'true' || a === '1') filter.active = true; else if (a === 'false' || a === '0') filter.active = false;
        const search = qs(req.query, 'search', 30); if (search) filter.code = { $regex: search.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
        const [rows, total] = await Promise.all([PromoCode.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), PromoCode.countDocuments(filter)]);
        ok(res, { results: rows.map(view), paginator: paginatorOf(total, page, limit) });
    }));

    router.post('/', write, asyncHandler(async (req, res) => {
        const b = parse(body, req.body);
        const doc = await toDoc(b);
        try {
            const created = await PromoCode.create({ ...doc, code: normalizeCode(b.code), usage_count: 0 });
            await recordAudit(req, 'taxi.promo.create', { entity: 'taxi_promo', entityId: created._id, after: { code: created.code, discount_type: created.discount_type, active: created.active } });
            ok(res, view(created.toObject()), 'Promo code created successfully', 201);
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A promo code with this name already exists');
            throw err;
        }
    }));

    const load = async (req) => {
        if (!isId(req.params.id)) throw ApiError.notFound('Promo code not found');
        const p = await PromoCode.findById(req.params.id).lean();
        if (!p) throw ApiError.notFound('Promo code not found');
        return p;
    };

    router.patch('/:id/toggle', write, asyncHandler(async (req, res) => {
        const cur = await load(req);
        const explicit = req.body && req.body.active !== undefined ? flag.parse(req.body.active) : !cur.active;
        const updated = await PromoCode.findByIdAndUpdate(cur._id, { $set: { active: explicit } }, { new: true }).lean();
        await recordAudit(req, 'taxi.promo.toggle', { entity: 'taxi_promo', entityId: cur._id, before: { active: cur.active }, after: { active: explicit } });
        ok(res, view(updated), explicit ? 'Promo code activated' : 'Promo code deactivated');
    }));

    router.patch('/:id', write, asyncHandler(async (req, res) => {
        const cur = await load(req);
        const b = parse(body.partial(), req.body);
        if (b.code !== undefined && normalizeCode(b.code) !== cur.code && (await PromoRedemption.exists({ promo_id: cur._id }))) throw ApiError.conflict('A code that has been used cannot be renamed. Create a new one instead.');
        const doc = await toDoc(b, { partial: true, current: cur });
        if (b.code !== undefined) doc.code = normalizeCode(b.code);
        try {
            const updated = await PromoCode.findByIdAndUpdate(cur._id, { $set: doc }, { new: true }).lean();
            await recordAudit(req, 'taxi.promo.update', { entity: 'taxi_promo', entityId: cur._id, before: { code: cur.code, active: cur.active }, after: { code: updated.code, active: updated.active, fields: Object.keys(doc) } });
            ok(res, view(updated), 'Promo code updated successfully');
        } catch (err) {
            if (err?.code === 11000) throw ApiError.conflict('A promo code with this name already exists');
            throw err;
        }
    }));

    router.delete('/:id', write, asyncHandler(async (req, res) => {
        const cur = await load(req);
        if (Number(cur.usage_count || 0) > 0 || (await PromoRedemption.exists({ promo_id: cur._id }))) throw ApiError.conflict('This code has been used, so it cannot be deleted. Deactivate it instead.');
        await PromoCode.deleteOne({ _id: cur._id, usage_count: 0 });
        await recordAudit(req, 'taxi.promo.delete', { entity: 'taxi_promo', entityId: cur._id, before: { code: cur.code } });
        ok(res, null, 'Promo code deleted successfully');
    }));

    /** What the Promotions, Send Notification and Banner pages load in one call; each part only for an admin who may read it. */
    const bootstrap = express.Router();
    bootstrap.use(adminChain(auth));
    bootstrap.get('/bootstrap', needAny([P, 'taxi_cms'], 'read'), asyncHandler(async (req, res) => {
        const lim = 50;
        const [locations, codes, notes, banners] = await Promise.all([
            TaxiServiceLocation.find({}).sort({ name: 1 }).limit(200).select('name service_location_name').lean(),
            can(req.admin, P, 'read') ? PromoCode.find({}).sort({ createdAt: -1 }).limit(lim).lean() : [],
            can(req.admin, 'taxi_cms', 'read') ? BroadcastNotification.find({}).sort({ createdAt: -1 }).limit(lim).lean() : [],
            can(req.admin, 'taxi_cms', 'read') || can(req.admin, P, 'read') ? Banner.find({}).sort({ createdAt: -1 }).limit(lim).lean() : [],
        ]);
        ok(res, {
            service_locations: locations.map((r) => withId({ ...r, service_location_name: r.service_location_name || r.name })),
            promo_codes: codes.map(view), notifications: notes.map((n) => withId({ ...n, service_location: undefined })), banners: banners.map((x) => withId(x)), users: [],
        });
    }));

    return { router, bootstrap };
};

