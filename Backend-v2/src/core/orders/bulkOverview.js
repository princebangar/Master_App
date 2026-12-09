import mongoose from 'mongoose';
import { PlatformSetting } from '../settings/setting.model.js';
import { AdminAccount } from '../identity/admin.model.js';
import { BULK_KEY } from './bulkSetting.js';
import { VEHICLE_TYPES } from '../riders/riderDocs.js';

const HEX24 = /^[a-f0-9]{24}$/;

/**
 * Everything the admin's Bulk Orders settings page shows: every place the rules are set (global, module, zone, store) with who
 * changed it and when, the vehicle types a rider can have, and how bulk orders have been going.
 *
 * The orders are read through `mongoose.models` (QCOrder) so core does not import a vertical; Food has no bulk orders yet, so a
 * panel that has no such model simply shows zeros.
 *
 * Activity: the last 7 days by how the store answered, plus `noRider` and `waiting`, which are "right now" counts (an order stuck
 * without a rider or waiting for the store matters today, not as of last week).
 */
export const buildBulkOverview = async ({ now = new Date() } = {}) => {
    const rows = await PlatformSetting.find({ key: BULK_KEY }).sort({ updatedAt: -1 }).limit(500).lean();

    const adminIds = [...new Set(rows.map((x) => x.updatedBy).filter((v) => HEX24.test(String(v))))];
    const admins = adminIds.length ? await AdminAccount.find({ _id: { $in: adminIds } }).select('name email').lean() : [];
    const adminName = new Map(admins.map((a) => [String(a._id), a.name || a.email || '']));

    const partnerIds = rows.filter((x) => x.level === 'partner' && HEX24.test(x.scopeId)).map((x) => new mongoose.Types.ObjectId(x.scopeId));
    const names = new Map();
    if (partnerIds.length) {
        for (const [model, module] of [['FoodRestaurant', 'food'], ['QCSeller', 'quickCommerce']]) {
            const M = mongoose.models[model];
            if (!M) continue;
            for (const s of await M.find({ _id: { $in: partnerIds } }).select('restaurantName').lean()) names.set(String(s._id), { name: s.restaurantName || '', module });
        }
    }

    const activity = { total: 0, waiting: 0, accepted: 0, rejected: 0, timeout: 0, cancelled: 0, noRider: 0 };
    const Order = mongoose.models.QCOrder;
    if (Order) {
        const since = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
        const byStatus = await Order.aggregate([
            { $match: { orderType: 'bulk', createdAt: { $gte: since } } },
            { $group: { _id: '$bulk.approvalStatus', n: { $sum: 1 } } },
        ]);
        for (const g of byStatus) {
            activity.total += g.n;
            if (g._id in activity) activity[g._id] += g.n;
        }
        activity.waiting = await Order.countDocuments({ orderType: 'bulk', orderStatus: 'created', 'bulk.approvalStatus': 'pending' });
        activity.noRider = await Order.countDocuments({
            orderType: 'bulk', 'bulk.noRiderSince': { $ne: null }, 'dispatch.status': 'unassigned', orderStatus: { $in: ['confirmed', 'preparing', 'ready_for_pickup'] },
        });
    }

    return {
        vehicleTypes: VEHICLE_TYPES.map((v) => ({ key: v.key, label: v.label })),
        rows: rows.map((x) => ({
            level: x.level, scopeId: x.scopeId, value: x.value, reason: x.reason || '',
            updatedAt: x.updatedAt, updatedBy: x.updatedBy || '', updatedByName: adminName.get(String(x.updatedBy)) || '',
            ...(x.level === 'partner' ? { restaurantName: names.get(x.scopeId)?.name || '', module: names.get(x.scopeId)?.module || '' } : {}),
        })),
        activity,
    };
};
