import { AdminAccount } from '../../../../../core/identity/admin.model.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { logger } from '../../../../../platform/logger/logger.js';

/**
 * Tell the admins that something is waiting for them (a new outlet, a change to a live outlet, a dish, a category, an add-on, a combo, a zone, a new
 * restaurant). One inbox row and one push to the devices of each admin who may decide it: a super admin, or a sub-admin holding the permission, and (when
 * the thing sits in a zone) a sub-admin limited to zones only when that zone is theirs. An admin with no device registered is skipped. It never fails the
 * owner's action: a problem here is only logged.
 */
const WHAT = {
    restaurant: { perm: 'restaurants', title: 'New restaurant request', message: (n) => `${n} has signed up and is waiting for approval.`, link: '/admin/food/restaurants/joining-request' },
    outlet: { perm: 'restaurants', title: 'New outlet request', message: (n) => `${n} is waiting for approval.`, link: '/admin/food/restaurants/joining-request' },
    documents: { perm: 'restaurants', title: 'Document changes to review', message: (n) => `${n} sent new documents. The live outlet keeps running until you decide.`, link: '/admin/food/restaurants/document-reviews' },
    'outlet-changes': { perm: 'restaurants', title: 'Outlet changes to review', message: (n) => `${n} changed its details. The live outlet keeps running until you decide.`, link: '/admin/food/restaurants/outlet-reviews' },
    dish: { perm: 'foods', title: 'Food approval pending', message: (n) => `${n} is waiting for review.`, link: '/admin/food/food-approval' },
    combo: { perm: 'foods', title: 'Combo approval pending', message: (n) => `${n} is waiting for review.`, link: '/admin/food/combos' },
    category: { perm: 'categories', title: 'Category approval pending', message: (n) => `${n} is waiting for review.`, link: '/admin/food/categories' },
    zone: { perm: 'zones', title: 'Zone approval pending', message: (n) => `${n} is waiting for approval.`, link: '/admin/food/zone-setup' },
};
const MAX_ADMINS = 100;

export const tellAdmins = async (kind, { name = '', restaurantName = '', zoneId = null, entityId = '' } = {}, { Admin = AdminAccount, push = getPushService } = {}) => {
    const w = WHAT[kind];
    if (!w) return;
    try {
        const rows = await Admin.find({
            isActive: true, adminLevel: { $ne: 'taxi_superadmin' }, fcmTokens: { $exists: true, $ne: [] },
            $or: [{ adminLevel: { $in: ['platform_superadmin', 'food_superadmin'] } }, { permissions: w.perm }],
        }).select('adminLevel foodZoneIds').limit(MAX_ADMINS).lean();
        const who = rows.filter((a) => a.adminLevel !== 'subadmin' || !zoneId || !(a.foodZoneIds || []).length || a.foodZoneIds.some((z) => String(z) === String(zoneId)));
        const label = [name, restaurantName && restaurantName !== name ? `(${restaurantName})` : ''].filter(Boolean).join(' ') || 'A request';
        for (const a of who) {
            await push().deliver({ type: 'ADMIN', id: a._id }, {
                title: w.title, message: w.message(label), link: w.link, category: 'approval',
                data: { type: `admin_${kind}`, id: String(entityId || '') },
            });
        }
    } catch (err) {
        logger.error(`admin notice (${kind}) failed: ${err.message}`);
    }
};
