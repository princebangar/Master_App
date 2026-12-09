import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, zoneScope, zoneAllowed } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { detectZoneId } from '../../../../core/zones/geo.js';
import { QCZone, QCDeliverySurgeZone } from './pricingConfig.models.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { ok, parse, oid, qs, qBool, pageOf, metaOf, searchRe } from './lib/kit.js';
import { tellOwner } from './lib/ownerNotice.js';

// The waiting change on a live zone (`pendingEdit`) is approved or turned down in one conditional update, so two clicks cannot apply it twice.
const approveStaged = async (Model, id) => {
    const cur = await Model.findOne({ _id: id, 'pendingEdit.status': 'pending' }).select('pendingEdit').lean();
    if (!cur) return null;
    return Model.findOneAndUpdate({ _id: id, 'pendingEdit.status': 'pending', 'pendingEdit.submittedAt': cur.pendingEdit.submittedAt ?? null }, { $set: cur.pendingEdit.changes || {}, $unset: { pendingEdit: 1 } }, { new: true }).lean();
};
const rejectStaged = (Model, id, reason) => Model.findOneAndUpdate(
    { _id: id, 'pendingEdit.status': 'pending' },
    { $set: { 'pendingEdit.status': 'rejected', 'pendingEdit.rejectionReason': reason, 'pendingEdit.reviewedAt': new Date() } },
    { new: true },
).lean();

const lat = z.coerce.number().finite().min(-90).max(90);
const lng = z.coerce.number().finite().min(-180).max(180);
const point = z.object({ latitude: lat, longitude: lng });
const zoneFields = {
    name: z.string().trim().min(2).max(80), zoneName: z.string().trim().max(80), country: z.string().trim().min(2).max(60), serviceLocation: z.string().trim().max(120),
    unit: z.enum(['kilometer', 'miles']), boundary_mode: z.enum(['polygon', 'circle']), coordinates: z.array(point).min(3).max(500),
    circle_center: z.object({ lat, lng }), circle_radius_meters: z.coerce.number().finite().min(100).max(100_000), isActive: z.boolean()
};
const patchSchema = z.object(Object.fromEntries(Object.entries(zoneFields).map(([k, v]) => [k, v.optional()])));

/** Twice the signed area of a polygon, in degrees squared (only used to reject flat shapes). */
const area2 = (pts) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + (p.longitude * q.latitude - q.longitude * p.latitude); }, 0);
const cross = (a, b, c) => (b.longitude - a.longitude) * (c.latitude - a.latitude) - (b.latitude - a.latitude) * (c.longitude - a.longitude);
const segmentsCross = (a, b, c, d) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
/** A polygon whose edges cross each other (a bow-tie) has no clear inside: refuse it. */
const selfIntersects = (pts) => {
    const n = pts.length;
    for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) {
        if (Math.abs(i - j) === 1 || (i === 0 && j === n - 1)) continue;
        if (segmentsCross(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return true;
    }
    return false;
};

const checkShape = (z_) => {
    if ((z_.boundary_mode || 'polygon') === 'circle') {
        if (!z_.circle_center || !z_.circle_radius_meters) throw ApiError.badRequest('A circle zone needs a centre and a radius');
        return;
    }
    const pts = z_.coordinates || [];
    if (pts.length < 3) throw ApiError.badRequest('A zone needs at least 3 points');
    if (Math.abs(area2(pts)) < 1e-9) throw ApiError.badRequest('The points are in a straight line, so they enclose no area');
    if (selfIntersects(pts)) throw ApiError.badRequest('The zone\'s edges cross each other. Redraw it without crossing lines.');
};

/**
 * Delivery zones and geofencing. A polygon needs at least 3 distinct points that enclose an area and do not cross
 * themselves; a circle needs a centre and a radius. A zone with restaurants cannot be deleted (switch it off instead), so
 * no restaurant is left pointing at a zone that is gone. Surge per zone lives here too.
 */
export const createZonesAdminRouter = () => {
    const r = express.Router();
    const view = (z_) => {
        const pe = z_.pendingEdit?.status === 'pending' ? z_.pendingEdit : null;
        const km = (m) => (m ? `${Math.round(m) / 1000} km` : '');
        const edits = pe ? Object.keys(pe.changes || {}).map((k) => {
            if (k === 'circle_center') return { key: k, label: 'Centre', kind: 'text', before: z_.circle_center ? `${z_.circle_center.lat?.toFixed(5)}, ${z_.circle_center.lng?.toFixed(5)}` : '', after: `${pe.changes[k].lat?.toFixed(5)}, ${pe.changes[k].lng?.toFixed(5)}` };
            if (k === 'circle_radius_meters') return { key: k, label: 'Radius', kind: 'text', before: km(z_.circle_radius_meters), after: km(pe.changes[k]) };
            return { key: k, label: k === 'serviceLocation' ? 'Area' : 'Name', kind: 'text', before: String(z_[k] ?? ''), after: String(pe.changes[k] ?? '') };
        }).filter((e) => e.label !== 'Name' || e.key === 'name') : [];
        // A change waiting on a live zone reads as pending to the admin, flagged as an edit with each field next to what is live.
        return { ...z_, id: String(z_._id), approvalStatus: pe ? 'pending' : (z_.approvalStatus || 'approved'), isEdit: !!pe, edits };
    };


    r.get('/zones', need('zones'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 1000 });
        const filter = {};
        const active = qBool(req.query, 'isActive');
        if (active !== undefined) filter.isActive = active;
        const wanted = qs(req.query, 'approvalStatus', 20);
        if (wanted === 'pending') filter.$or = [{ approvalStatus: 'pending' }, { 'pendingEdit.status': 'pending' }];
        else if (wanted === 'rejected') filter.approvalStatus = 'rejected';
        else if (wanted === 'approved') filter.approvalStatus = { $in: ['approved', null] };
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$and = [{ $or: [{ name: search }, { zoneName: search }, { serviceLocation: search }] }];
        const [rows, total] = await Promise.all([QCZone.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(), QCZone.countDocuments(filter)]);
        ok(res, { zones: rows.map(view), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    // Which zone does a point fall in? Used by the panel's map tools; admin-only like the rest.
    r.get('/zones/detect', need('zones'), asyncHandler(async (req, res) => {
        const p = parse(z.object({ lat, lng }), { lat: qs(req.query, 'lat', 30), lng: qs(req.query, 'lng', 30) });
        const zones = await QCZone.find({ isActive: true }).lean();
        const id = detectZoneId(zones, [p.lng, p.lat]);
        ok(res, { zoneId: id || null, zone: id ? view(zones.find((x) => String(x._id) === String(id))) : null });
    }));

    r.get('/zones/:id', need('zones'), asyncHandler(async (req, res) => {
        const zone = await QCZone.findById(oid(req.params.id, 'zone id')).lean();
        if (!zone) throw ApiError.notFound('Zone not found');
        ok(res, { zone: { ...view(zone), restaurantCount: await QCSeller.countDocuments({ zoneId: zone._id }) } });
    }));

    r.post('/zones', need('zones', 'write'), asyncHandler(async (req, res) => {
        if (zoneScope(req)) throw ApiError.forbidden('Your access is limited to some zones, so you cannot create new ones');
        const b = parse(patchSchema.extend({ name: zoneFields.name }), req.body);
        checkShape(b);
        const zone = await QCZone.create({ country: 'India', ...b });
        await recordAudit(req, 'zone.create', { entity: 'zone', entityId: zone._id, after: { name: zone.name, mode: zone.boundary_mode, points: zone.coordinates?.length } });
        ok(res, { zone: view(zone.toObject()) }, 'Zone created', 201);
    }));

    r.patch('/zones/:id', need('zones', 'write'), asyncHandler(async (req, res) => {
        const b = parse(patchSchema, req.body);
        const id = oid(req.params.id, 'zone id');
        if (!zoneAllowed(req, id)) throw ApiError.forbidden('That zone is outside your access');
        const before = await QCZone.findById(id).lean();
        if (!before) throw ApiError.notFound('Zone not found');
        checkShape({ ...before, ...b });
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const zone = await QCZone.findByIdAndUpdate(id, { $set: b }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'zone.update', { entity: 'zone', entityId: id, before: { name: before.name, isActive: before.isActive, points: before.coordinates?.length }, after: { ...b, coordinates: b.coordinates ? `${b.coordinates.length} points` : undefined } });
        ok(res, { zone: view(zone) }, 'Zone updated');
    }));

    // An owner's zone (new, or a change to a live one) is approved or turned down here. Approving a new zone switches it on, so outlets can be placed in it.
    const decideZone = async (req, res, to, reason = '') => {
        const id = oid(req.params.id, 'zone id');
        if (!zoneAllowed(req, id)) throw ApiError.forbidden('That zone is outside your access');
        const cur = await QCZone.findById(id).lean();
        if (!cur) throw ApiError.notFound('Zone not found');
        const edit = cur.pendingEdit?.status === 'pending';
        let out;
        if (edit) out = to === 'approved' ? await approveStaged(QCZone, id) : await rejectStaged(QCZone, id, reason);
        else if ((cur.approvalStatus || 'approved') === 'pending' || (cur.approvalStatus === 'rejected' && to === 'approved')) {
            out = await QCZone.findOneAndUpdate({ _id: id, approvalStatus: { $in: ['pending', 'rejected'] } },
                to === 'approved' ? { $set: { approvalStatus: 'approved', isActive: true, rejectionReason: '' } } : { $set: { approvalStatus: 'rejected', isActive: false, rejectionReason: reason } }, { new: true }).lean();
        } else return ok(res, { zone: view(cur), changed: false }, `Zone already ${cur.approvalStatus || 'approved'}`);
        if (!out) return ok(res, { zone: view(cur), changed: false }, 'Already decided');
        await recordAudit(req, `zone.${edit ? 'edit_' : ''}${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'zone', entityId: id, after: { name: out.name, reason } });
        await tellOwner(cur.ownerRestaurantId, 'zone', { approved: to === 'approved', name: out.name, reason, edit, entityId: id });
        ok(res, { zone: view(out), changed: true }, `Zone ${to}`);
    };
    r.patch('/zones/:id/approve', need('zones', 'write'), asyncHandler((req, res) => decideZone(req, res, 'approved')));
    r.patch('/zones/:id/reject', need('zones', 'write'), asyncHandler((req, res) => decideZone(req, res, 'rejected', parse(z.object({ reason: z.string().trim().min(3).max(500) }), req.body).reason)));

    r.delete('/zones/:id', need('zones', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'zone id');
        if (zoneScope(req)) throw ApiError.forbidden('Your access is limited to some zones, so you cannot delete zones');
        const n = await QCSeller.countDocuments({ zoneId: id });
        if (n) throw ApiError.conflict(`${n} restaurant(s) are in this zone. Move them first, or switch the zone off instead.`, { code: 'ZONE_IN_USE' });
        const zone = await QCZone.findByIdAndDelete(id).lean();
        if (!zone) throw ApiError.notFound('Zone not found');
        await QCDeliverySurgeZone.deleteOne({ zoneId: id });
        await recordAudit(req, 'zone.delete', { entity: 'zone', entityId: id, before: { name: zone.name } });
        ok(res, null, 'Zone deleted');
    }));

    // ------------------------------------------------------------------------------------------ surge per zone
    const surgeView = (s) => ({ ...s, id: String(s._id), zoneId: String(s.zoneId) });
    r.get('/delivery/zone-surge', need('fee_settings'), asyncHandler(async (req, res) => {
        const [zones, surges] = await Promise.all([QCZone.find({ isActive: true }).select('name zoneName').sort({ name: 1 }).limit(1000).lean(), QCDeliverySurgeZone.find().lean()]);
        const by = new Map(surges.map((s) => [String(s.zoneId), s]));
        const rows = zones.map((zn) => ({ zoneId: String(zn._id), zoneName: zn.zoneName || zn.name, name: zn.name, isEnabled: by.get(String(zn._id))?.isEnabled === true, surgeAmount: by.get(String(zn._id))?.surgeAmount || 0 }));
        ok(res, { surges: rows, zones: rows });
    }));
    const surgeBody = z.object({ zoneId: z.string().regex(/^[a-f\d]{24}$/i), surgeAmount: z.coerce.number().finite().min(0).max(1000), isEnabled: z.boolean() });
    r.put('/delivery/zone-surge', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(surgeBody, req.body);
        const zid = oid(b.zoneId, 'zone id');
        if (!(await QCZone.exists({ _id: zid }))) throw ApiError.notFound('Zone not found');
        const before = await QCDeliverySurgeZone.findOne({ zoneId: zid }).lean();
        const s = await QCDeliverySurgeZone.findOneAndUpdate({ zoneId: zid }, { $set: { surgeAmount: b.surgeAmount, isEnabled: b.isEnabled } }, { upsert: true, new: true }).lean();
        await recordAudit(req, 'pricing.surge', { entity: 'zone', entityId: zid, before: before && { surgeAmount: before.surgeAmount, isEnabled: before.isEnabled }, after: { surgeAmount: b.surgeAmount, isEnabled: b.isEnabled } });
        ok(res, { surge: surgeView(s) }, 'Surge saved');
    }));
    r.patch('/delivery/zone-surge/:zoneId/status', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const { isEnabled } = parse(z.object({ isEnabled: z.boolean().optional(), status: z.boolean().optional() }).transform((v) => ({ isEnabled: v.isEnabled ?? v.status })), req.body);
        if (typeof isEnabled !== 'boolean') throw ApiError.badRequest('isEnabled is required');
        const zid = oid(req.params.zoneId, 'zone id');
        if (!(await QCZone.exists({ _id: zid }))) throw ApiError.notFound('Zone not found');
        const s = await QCDeliverySurgeZone.findOneAndUpdate({ zoneId: zid }, { $set: { isEnabled } }, { upsert: true, new: true }).lean();
        await recordAudit(req, 'pricing.surge_toggle', { entity: 'zone', entityId: zid, after: { isEnabled } });
        ok(res, { surge: surgeView(s) }, 'Updated');
    }));

    return r;
};
