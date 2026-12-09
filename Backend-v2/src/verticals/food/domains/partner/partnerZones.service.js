import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { FoodZone, FoodDeliverySurgeZone } from '../admin/pricingConfig.models.js';
import { parseWith } from './partner.validators.js';
import { tellAdmins } from '../admin/lib/adminNotice.js';

/**
 * The owner's delivery zones: the area an outlet serves. An outlet can only be placed inside an ACTIVE zone, so the owner adds their zone first.
 *
 *   add      the owner draws a circle (a centre pin and a radius). It is `pending` and switched off until an admin approves it; only then can an
 *            outlet be placed in it. An admin can also create zones in the panel; those need no approval.
 *   edit     a zone that is not live yet (pending or turned down) is edited in place (a turned-down one goes back to the admin). A live zone keeps
 *            its area and name while the change waits as `pendingEdit`; outlets keep being served from it meanwhile.
 *   delete   only the owner's own zone, and only when none of their outlets is in it.
 *
 * "Theirs" means created by any outlet on the signed-in owner's phone. Every query starts from the token's restaurant.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const MAX_ZONES = 20;
export const MIN_RADIUS_M = 500;
export const MAX_RADIUS_M = 30_000;

const zoneSchema = z.object({
    name: z.string().trim().min(2).max(80),
    serviceLocation: z.string().trim().max(120),
    latitude: z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().min(-90).max(90)),
    longitude: z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().min(-180).max(180)),
    radiusKm: z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().min(MIN_RADIUS_M / 1000).max(MAX_RADIUS_M / 1000)),
}).partial().strip();

const shapeOf = (z_) => ({ latitude: z_.circle_center?.lat ?? null, longitude: z_.circle_center?.lng ?? null, radiusKm: z_.circle_radius_meters ? Math.round(z_.circle_radius_meters) / 1000 : null });

export const createPartnerZones = ({ Restaurant = FoodRestaurant, Zone = FoodZone, now = () => new Date() } = {}) => {
    const mine = async (rid) => {
        const me = await Restaurant.findOne({ _id: oid(rid), deletedAt: null }).select('ownerPhoneLast10').lean();
        if (!me) throw ApiError.unauthorized('Restaurant not found');
        const peers = me.ownerPhoneLast10 ? await Restaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null }).select('_id restaurantName outletName zoneId').lean() : [{ _id: me._id }];
        return { me, peers, ids: peers.map((p) => p._id) };
    };

    const view = (z_, outlets) => {
        const pe = z_.pendingEdit?.status === 'pending' ? z_.pendingEdit : null;
        const shown = pe ? { ...z_, ...pe.changes } : z_;
        const status = z_.approvalStatus || 'approved';
        return {
            id: String(z_._id), name: shown.name, serviceLocation: shown.serviceLocation || '', ...shapeOf(shown),
            approvalStatus: status, isActive: z_.isActive !== false, rejectionReason: status === 'rejected' ? z_.rejectionReason || '' : '',
            isMine: !!z_.ownerRestaurantId, canEdit: !!z_.ownerRestaurantId, canDelete: !!z_.ownerRestaurantId && !outlets.length,
            review: z_.pendingEdit && ['pending', 'rejected'].includes(z_.pendingEdit.status)
                ? { status: z_.pendingEdit.status, submittedAt: z_.pendingEdit.submittedAt || null, rejectionReason: z_.pendingEdit.rejectionReason || '', fields: Object.keys(z_.pendingEdit.changes || {}) } : null,
            outlets: outlets.map((o) => ({ id: String(o._id), name: o.restaurantName })),
        };
    };

    /** The zones the owner can see: the ones they created (any state) and the live zones their outlets are in. */
    const list = async (rid) => {
        const { peers, ids } = await mine(rid);
        const inUse = peers.map((p) => p.zoneId).filter(Boolean);
        const rows = await Zone.find({ $or: [{ ownerRestaurantId: { $in: ids } }, { _id: { $in: inUse } }] }).sort({ createdAt: -1 }).lean();
        const byZone = new Map();
        for (const p of peers) if (p.zoneId) byZone.set(String(p.zoneId), [...(byZone.get(String(p.zoneId)) || []), p]);
        return { zones: rows.map((z_) => view(z_, byZone.get(String(z_._id)) || [])) };
    };

    const own = async (rid, id) => {
        const { ids, peers } = await mine(rid);
        if (!mongoose.Types.ObjectId.isValid(String(id))) throw ApiError.notFound('Zone not found');
        const z_ = await Zone.findOne({ _id: id, ownerRestaurantId: { $in: ids } });
        if (!z_) throw ApiError.notFound('Zone not found');
        return { z_, ids, peers };
    };

    const create = async (rid, body) => {
        const f = parseWith(zoneSchema, body);
        if (!f.name || f.latitude === undefined || f.longitude === undefined || f.radiusKm === undefined) throw ApiError.badRequest('A zone needs a name, a centre on the map and a radius');
        const { ids } = await mine(rid);
        if ((await Zone.countDocuments({ ownerRestaurantId: { $in: ids } })) >= MAX_ZONES) throw ApiError.conflict(`You can have at most ${MAX_ZONES} zones.`, { code: 'TOO_MANY_ZONES' });
        const mineName = await Zone.exists({ ownerRestaurantId: { $in: ids }, name: new RegExp(`^${f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
        if (mineName) throw ApiError.conflict('You already have a zone with this name.', { code: 'ZONE_EXISTS' });
        const doc = await Zone.create({
            name: f.name, zoneName: f.name, serviceLocation: f.serviceLocation || '', country: 'India', boundary_mode: 'circle',
            circle_center: { lat: f.latitude, lng: f.longitude }, circle_radius_meters: Math.round(f.radiusKm * 1000),
            isActive: false, approvalStatus: 'pending', ownerRestaurantId: oid(rid), requestedAt: now(),
        });
        await tellAdmins('zone', { name: f.name, entityId: doc._id });
        return { zone: view(doc.toObject(), []), ...(await list(rid)) };
    };

    const update = async (rid, id, body) => {
        const f = parseWith(zoneSchema, body);
        if (!Object.keys(f).length) throw ApiError.badRequest('Nothing to update');
        const { z_, peers } = await own(rid, id);
        const live = (z_.approvalStatus || 'approved') === 'approved';
        const patch = {};
        if (f.name !== undefined) { patch.name = f.name; patch.zoneName = f.name; }
        if (f.serviceLocation !== undefined) patch.serviceLocation = f.serviceLocation;
        if (f.latitude !== undefined || f.longitude !== undefined) {
            const c = z_.circle_center || {};
            patch.circle_center = { lat: f.latitude ?? c.lat, lng: f.longitude ?? c.lng };
        }
        if (f.radiusKm !== undefined) patch.circle_radius_meters = Math.round(f.radiusKm * 1000);
        if (live) {
            // A live zone keeps its area and name while the change waits; the outlets in it stay served.
            const was = z_.pendingEdit?.status === 'pending' ? z_.pendingEdit.changes : {};
            const next = { ...was, ...patch };
            for (const k of Object.keys(next)) if (JSON.stringify(next[k]) === JSON.stringify(z_.toObject()[k])) delete next[k];
            z_.pendingEdit = Object.keys(next).length ? { status: 'pending', changes: next, submittedAt: now() } : undefined;
            z_.markModified('pendingEdit');
        } else {
            z_.set(patch);
            if (z_.approvalStatus === 'rejected') Object.assign(z_, { approvalStatus: 'pending', rejectionReason: '', requestedAt: now() });
        }
        const wasWaiting = z_.approvalStatus === 'pending' || z_.pendingEdit?.status === 'pending';
        await z_.save();
        if (!wasWaiting && (z_.approvalStatus === 'pending' || z_.pendingEdit?.status === 'pending')) await tellAdmins('zone', { name: z_.name, entityId: z_._id });
        return { zone: view(z_.toObject(), peers.filter((p) => String(p.zoneId) === String(z_._id))), ...(await list(rid)) };
    };

    const remove = async (rid, id) => {
        const { z_, peers } = await own(rid, id);
        if (peers.some((p) => String(p.zoneId) === String(z_._id))) throw ApiError.conflict('One of your outlets is in this zone. Move it first.', { code: 'ZONE_IN_USE' });
        if (await Restaurant.exists({ zoneId: z_._id, deletedAt: null })) throw ApiError.conflict('An outlet is in this zone, so it cannot be deleted.', { code: 'ZONE_IN_USE' });
        await Zone.deleteOne({ _id: z_._id });
        await FoodDeliverySurgeZone.deleteOne({ zoneId: z_._id });
        return { deleted: true, ...(await list(rid)) };
    };

    return { list, create, update, remove };
};
