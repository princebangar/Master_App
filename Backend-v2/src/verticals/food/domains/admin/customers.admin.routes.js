import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { getBalance } from '../../../../core/wallet/customerWallet.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { sessions } from '../../../../core/auth/sessions.js';
import { ok, parse, oid, qs, qBool, pageOf, metaOf, searchRe, dateRange } from './lib/kit.js';

const SAFE = '-fcmTokens -fcmTokenMobile';
const SORTS = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, name: { name: 1 } };

/**
 * Customers (the shared `users` collection) from the admin's side: search, filter, detail with order and wallet totals,
 * switch an account off (which also ends its sessions) and block cash on delivery. Sensitive lists never carry push tokens.
 */
export const createCustomersAdminRouter = () => {
    const r = express.Router();

    r.get('/customers', need('customers'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 500 });
        const filter = {};
        const status = qs(req.query, 'status', 12).toLowerCase();
        if (status === 'active') filter.isActive = { $ne: false };
        if (status === 'inactive' || status === 'blocked') filter.isActive = false;
        const cod = qBool(req.query, 'isBlockedFromCOD');
        if (cod !== undefined) filter.isBlockedFromCOD = cod;
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ name: search }, { phone: search }, { email: search }];
        const range = dateRange(req.query, 'joiningDate', 'joiningDateTo') || dateRange(req.query);
        if (range) filter.createdAt = range;
        const sort = SORTS[qs(req.query, 'sortBy', 12)] || SORTS.newest;
        const [rows, total] = await Promise.all([
            Customer.find(filter).select(`${SAFE} -addresses`).sort(sort).skip(skip).limit(limit).lean(),
            Customer.countDocuments(filter),
        ]);
        const counts = await FoodOrder.aggregate([{ $match: { userId: { $in: rows.map((x) => x._id) } } }, { $group: { _id: '$userId', orders: { $sum: 1 }, spent: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } } } }]);
        const by = new Map(counts.map((c) => [String(c._id), c]));
        const customers = rows.map((u) => ({ ...u, id: String(u._id), totalOrders: by.get(String(u._id))?.orders || 0, totalSpent: Math.round((by.get(String(u._id))?.spent || 0) * 100) / 100, status: u.isActive === false ? 'inactive' : 'active' }));
        ok(res, { customers, users: customers, total, page, limit, meta: metaOf(total, page, limit) });
    }));

    r.get('/customers/:id', need('customers'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'customer id');
        const u = await Customer.findById(id).select(SAFE).lean();
        if (!u) throw ApiError.notFound('Customer not found');
        const [agg, wallet, recent] = await Promise.all([
            FoodOrder.aggregate([{ $match: { userId: id } }, { $group: { _id: '$orderStatus', count: { $sum: 1 }, total: { $sum: '$pricing.total' } } }]),
            getBalance(id),
            FoodOrder.find({ userId: id }).select('order_id orderStatus pricing.total payment.method createdAt').sort({ createdAt: -1 }).limit(10).lean(),
        ]);
        ok(res, { user: { ...u, id: String(u._id), walletBalance: wallet, orderStats: Object.fromEntries(agg.map((x) => [x._id, { count: x.count, total: Math.round(x.total * 100) / 100 }])), totalOrders: agg.reduce((a, x) => a + x.count, 0), recentOrders: recent } });
    }));

    r.patch('/customers/:id/status', need('customers', 'write'), asyncHandler(async (req, res) => {
        const { isActive } = parse(z.object({ isActive: z.boolean() }), req.body);
        const id = oid(req.params.id, 'customer id');
        const before = await Customer.findById(id).select('isActive').lean();
        if (!before) throw ApiError.notFound('Customer not found');
        if ((before.isActive !== false) === isActive) return ok(res, { user: { id, isActive }, changed: false }, 'No change');
        const u = await Customer.findByIdAndUpdate(id, { $set: { isActive } }, { new: true }).select(SAFE).lean();
        if (!isActive) await sessions.revokeAll(String(id), 'USER');
        await recordAudit(req, isActive ? 'customer.activate' : 'customer.deactivate', { entity: 'customer', entityId: id, before: { isActive: before.isActive !== false }, after: { isActive } });
        ok(res, { user: { ...u, id: String(u._id) }, changed: true }, isActive ? 'Customer activated' : 'Customer deactivated');
    }));

    r.patch('/customers/:id/cod-block', need('customers', 'write'), asyncHandler(async (req, res) => {
        const { isBlockedFromCOD } = parse(z.object({ isBlockedFromCOD: z.boolean() }), req.body);
        const id = oid(req.params.id, 'customer id');
        const before = await Customer.findById(id).select('isBlockedFromCOD').lean();
        if (!before) throw ApiError.notFound('Customer not found');
        if (Boolean(before.isBlockedFromCOD) === isBlockedFromCOD) return ok(res, { user: { id, isBlockedFromCOD }, changed: false }, 'No change');
        const u = await Customer.findByIdAndUpdate(id, { $set: { isBlockedFromCOD } }, { new: true }).select(SAFE).lean();
        await recordAudit(req, 'customer.cod_block', { entity: 'customer', entityId: id, before: { isBlockedFromCOD: Boolean(before.isBlockedFromCOD) }, after: { isBlockedFromCOD } });
        ok(res, { user: { ...u, id: String(u._id) }, changed: true }, isBlockedFromCOD ? 'Cash on delivery blocked' : 'Cash on delivery allowed');
    }));

    return r;
};
