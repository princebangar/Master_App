import express from 'express';
import mongoose from 'mongoose';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { need, zoneScope } from '../../../../core/identity/adminGuard.js';
import { can } from '../../../../core/identity/permissions.js';
import { AuditLog } from '../../../../core/audit/audit.js';
import { LedgerEntry, accountBalance, fromPaise } from '../../../../core/ledger/ledger.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { SupportTicket } from '../../../../core/support/tickets.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { QCOrder } from '../orders/order.model.js';
import { CANCELLED_STATUSES } from '../../../../engines/commerce/orders/orderStatus.js';
import { QCSeller } from '../restaurants/restaurant.model.js';
import { QCDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { QCItem } from '../menu/food.model.js';
import { QCAddon } from '../menu/addon.model.js';
import { applySellerScope, sellerIdsOfStoreType, storeTypeCondition } from '../shared/storeScope.js';
import { ok, oid, isId, qs, pageOf, metaOf, searchRe, dateRange, escapeRegex } from './lib/kit.js';
import { listPayouts, decidePayout } from './lib/payouts.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const PERIODS = { today: 1, week: 7, month: 30, year: 365 };
const inr = (n) => `₹${r2(n).toFixed(2)}`;

/**
 * The admin home: totals, sidebar badges, global search, the money reports and the finance views (restaurant payouts,
 * the ledger). Read-only except the restaurant payout decision. Everything honours a sub-admin's zone limit.
 */
export const createDashboardAdminRouter = () => {
    const r = express.Router();
    // The Quick Commerce panel sends storeType=quick (no narrowing); a screen may ask for one store type (an unknown value is refused): every figure follows it.
    const typeIds = (req) => sellerIdsOfStoreType(QCSeller, req.query.storeType); // null = no narrowing
    const orderScope = (req, f = {}) => { const s = zoneScope(req); return s ? { ...f, zoneId: { $in: s } } : f; };

    // ------------------------------------------------------------------------------------------------ dashboard
    r.get('/dashboard-stats', need('dashboard'), asyncHandler(async (req, res) => {
        const days = PERIODS[qs(req.query, 'period', 10)];
        const since = days ? new Date(Date.now() - days * 86_400_000) : null;
        const zone = qs(req.query, 'zoneId', 24);
        const ids = await typeIds(req);
        const base = applySellerScope(orderScope(req, { orderStatus: { $ne: 'pending_payment' }, ...(isId(zone) ? { zoneId: new mongoose.Types.ObjectId(zone) } : {}) }), ids);
        const inPeriod = since ? { ...base, createdAt: { $gte: since } } : base;
        const typeCond = storeTypeCondition(req.query.storeType);
        const scopeRestaurants = { deletedAt: null, ...(typeCond ? { storeType: typeCond } : {}), ...(zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {}) }; // a removed store is not counted

        const [byStatus, money, monthly, restaurants, pendingRestaurants, riders, pendingRiders, foods, addons, customers, recent, pendingFoods] = await Promise.all([
            QCOrder.aggregate([{ $match: inPeriod }, { $group: { _id: '$orderStatus', n: { $sum: 1 } } }]),
            QCOrder.aggregate([{ $match: { ...inPeriod, orderStatus: 'delivered' } }, { $group: { _id: null, revenue: { $sum: '$pricing.total' }, commission: { $sum: '$pricing.restaurantCommission' }, platformFee: { $sum: '$pricing.platformFee' }, deliveryFee: { $sum: '$pricing.deliveryFee' }, gst: { $sum: { $add: ['$pricing.tax', '$pricing.platformFeeGst'] } }, profit: { $sum: '$platformProfit' }, riderPay: { $sum: '$riderTotalPayout' } } }]),
            QCOrder.aggregate([{ $match: { ...base, createdAt: { $gte: new Date(new Date().getFullYear(), 0, 1) } } }, { $group: { _id: { $month: '$createdAt' }, orders: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } }, commission: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.restaurantCommission', 0] } } } }, { $sort: { _id: 1 } }]),
            QCSeller.countDocuments({ ...scopeRestaurants, status: 'approved' }), QCSeller.countDocuments({ ...scopeRestaurants, status: 'pending' }),
            QCDeliveryPartner.countDocuments({ status: 'approved', deletedAt: null }), QCDeliveryPartner.countDocuments({ status: 'pending', deletedAt: null }),
            QCItem.countDocuments(applySellerScope({ approvalStatus: 'approved' }, ids)), QCAddon.countDocuments(applySellerScope({ isDeleted: { $ne: true }, approvalStatus: 'approved' }, ids)), Customer.countDocuments({}),
            QCOrder.find(base).select('order_id orderStatus pricing.total createdAt customerName').sort({ createdAt: -1 }).limit(8).lean(),
            QCItem.countDocuments(applySellerScope({ approvalStatus: 'pending' }, ids)),
        ]);
        const st = Object.fromEntries(byStatus.map((x) => [x._id, x.n]));
        const total = byStatus.reduce((a, x) => a + x.n, 0);
        const cancelled = CANCELLED_STATUSES.reduce((a, s) => a + (st[s] || 0), 0);
        const pending = (st.created || 0) + (st.confirmed || 0) + (st.preparing || 0) + (st.ready_for_pickup || 0);
        const m = money[0] || {};
        const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const mm = new Map(monthly.map((x) => [x._id, x]));
        ok(res, {
            period: qs(req.query, 'period', 10) || 'all',
            revenue: { total: r2(m.revenue) }, commission: { total: r2(m.commission) }, platformFee: { total: r2(m.platformFee) }, deliveryFee: { total: r2(m.deliveryFee) }, gst: { total: r2(m.gst) },
            totalAdminEarnings: r2(m.profit), deliveryProfit: r2((m.deliveryFee || 0) - (m.riderPay || 0)),
            orders: { total, byStatus: { delivered: st.delivered || 0, cancelled, pending, ...st } },
            orderStats: { pending, completed: st.delivered || 0 },
            restaurants: { total: restaurants, pendingRequests: pendingRestaurants }, deliveryBoys: { total: riders, pendingRequests: pendingRiders },
            foods: { total: foods, pendingApprovals: pendingFoods }, addons: { total: addons }, customers: { total: customers },
            monthlyData: names.map((month, i) => ({ month, orders: mm.get(i + 1)?.orders || 0, revenue: r2(mm.get(i + 1)?.revenue), commission: r2(mm.get(i + 1)?.commission) })),
            liveSignals: recent.map((o) => ({ type: 'order', title: `Order ${o.order_id} ${String(o.orderStatus).replace(/_/g, ' ')}`, time: o.createdAt, detail: `${o.customerName || 'Customer'} · ${inr(o.pricing?.total)}` })),
        });
    }));

    r.get('/sidebar-badges', asyncHandler(async (req, res) => {
        // Each count is only computed for a section this admin can open.
        const a = req.admin; const want = (res_) => can(a, res_, 'read');
        const z = zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {};
        const ids = await typeIds(req);
        const typeCond = storeTypeCondition(req.query.storeType);
        const pick = async (cond, fn) => (cond ? fn() : 0);
        const [foodApprovals, restaurants, orders, offline, deliveryPartners, deliveryTickets, userTickets, deliveryW, restaurantW] = await Promise.all([
            // The approval queue lists dishes and add-ons together, so the badge counts both.
            pick(want('foods'), async () => (await QCItem.countDocuments(applySellerScope({ approvalStatus: 'pending' }, ids))) + (await QCAddon.countDocuments(applySellerScope({ approvalStatus: 'pending', isDeleted: { $ne: true } }, ids)))),
            pick(want('restaurants'), () => QCSeller.countDocuments({ ...z, deletedAt: null, status: 'pending', ...(typeCond ? { storeType: typeCond } : {}) })),
            pick(want('orders'), () => QCOrder.countDocuments(applySellerScope({ ...z, orderStatus: 'created' }, ids))),
            pick(want('orders'), () => QCOrder.countDocuments(applySellerScope({ ...z, orderStatus: 'created', 'payment.method': 'cash' }, ids))),
            pick(want('delivery'), () => QCDeliveryPartner.countDocuments({ status: 'pending', deletedAt: null })),
            pick(want('support'), () => SupportTicket.countDocuments({ ownerType: 'DELIVERY_PARTNER', status: 'open' })),
            pick(want('support'), () => SupportTicket.countDocuments({ ownerType: { $ne: 'DELIVERY_PARTNER' }, status: 'open' })),
            pick(want('wallet'), () => PayoutRequest.countDocuments({ ownerType: 'DELIVERY_PARTNER', status: 'pending' })),
            pick(want('wallet'), () => PayoutRequest.countDocuments({ ownerType: 'RESTAURANT', status: 'pending' })),
        ]);
        ok(res, null, 'OK', 200, { counts: { foodApprovals, foods: foodApprovals, restaurants, orders, offlinePayments: offline, deliveryPartners, deliverySupportTickets: deliveryTickets, userSupportTickets: userTickets, deliveryWithdrawals: deliveryW, restaurantWithdrawals: restaurantW } });
    }));

    r.get('/global-search', asyncHandler(async (req, res) => {
        const q = qs(req.query, 'query', 60);
        if (q.length < 2) return ok(res, []);
        const re = new RegExp(escapeRegex(q), 'i');
        const a = req.admin; const z = zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {};
        const ids = await typeIds(req);
        const typeCond = storeTypeCondition(req.query.storeType);
        const [rs, os, cs, ds, fs] = await Promise.all([
            can(a, 'restaurants') ? QCSeller.find({ ...z, deletedAt: null, ...(typeCond ? { storeType: typeCond } : {}), $or: [{ restaurantName: re }, { ownerPhone: re }] }).select('restaurantName city').limit(5).lean() : [],
            can(a, 'orders') ? QCOrder.find(applySellerScope({ ...z, $or: [{ order_id: re }, { customerPhone: re }, { customerName: re }] }, ids)).select('order_id orderStatus customerName').sort({ createdAt: -1 }).limit(5).lean() : [],
            can(a, 'customers') ? Customer.find({ $or: [{ name: re }, { phone: re }, { email: re }] }).select('name phone').limit(5).lean() : [],
            can(a, 'delivery') ? QCDeliveryPartner.find({ deletedAt: null, $or: [{ name: re }, { phone: re }] }).select('name phone').limit(5).lean() : [],
            can(a, 'foods') ? QCItem.find(applySellerScope({ name: re }, ids)).select('name categoryName').limit(5).lean() : [],
        ]);
        ok(res, [
            ...rs.map((x) => ({ type: 'restaurant', id: String(x._id), title: x.restaurantName, description: x.city || '', path: `/admin/qc/restaurants/${x._id}` })),
            ...os.map((x) => ({ type: 'order', id: String(x._id), title: x.order_id, description: `${x.customerName || ''} · ${x.orderStatus}`, path: `/admin/qc/orders/all?search=${encodeURIComponent(x.order_id)}` })),
            ...cs.map((x) => ({ type: 'customer', id: String(x._id), title: x.name || x.phone, description: x.phone, path: `/admin/qc/customers?userId=${x._id}` })),
            ...ds.map((x) => ({ type: 'delivery', id: String(x._id), title: x.name || x.phone, description: x.phone, path: '/admin/qc/delivery-partners' })),
            ...fs.map((x) => ({ type: 'food', id: String(x._id), title: x.name, description: x.categoryName || '', path: '/admin/quick-commerce/products' })),
        ]);
    }));

    // ------------------------------------------------------------------------------------------------ reports
    const reportFilter = (req) => {
        const f = orderScope(req, { orderStatus: { $ne: 'pending_payment' } });
        const range = dateRange(req.query, 'fromDate', 'toDate'); if (range) f.createdAt = range;
        const rid = qs(req.query, 'restaurant', 24) || qs(req.query, 'restaurantId', 24); if (isId(rid)) f.restaurantId = new mongoose.Types.ObjectId(rid);
        const zid = qs(req.query, 'zone', 24) || qs(req.query, 'zoneId', 24); if (isId(zid)) f.zoneId = new mongoose.Types.ObjectId(zid);
        return f;
    };

    r.get('/reports/restaurants', need('reports'), asyncHandler(async (req, res) => {
        const f = applySellerScope(reportFilter(req), await typeIds(req));
        const search = searchRe(qs(req.query, 'search'));
        const typeCond = storeTypeCondition(req.query.storeType);
        const rs = await QCSeller.find({ ...(typeCond ? { storeType: typeCond } : {}), ...(zoneScope(req) ? { zoneId: { $in: zoneScope(req) } } : {}), ...(search ? { restaurantName: search } : {}) }).select('restaurantName profileImage rating totalRatings').sort({ restaurantName: 1 }).limit(1000).lean();
        const ids = rs.map((x) => x._id);
        const [orders, foods] = await Promise.all([
            QCOrder.aggregate([{ $match: { ...f, restaurantId: { $in: ids }, orderStatus: 'delivered' } }, { $group: { _id: '$restaurantId', n: { $sum: 1 }, amount: { $sum: '$pricing.total' }, discount: { $sum: '$pricing.discount' }, commission: { $sum: '$pricing.restaurantCommission' }, tax: { $sum: '$pricing.tax' } } }]),
            QCItem.aggregate([{ $match: { restaurantId: { $in: ids } } }, { $group: { _id: '$restaurantId', n: { $sum: 1 } } }]),
        ]);
        const o = new Map(orders.map((x) => [String(x._id), x])); const fd = new Map(foods.map((x) => [String(x._id), x.n]));
        ok(res, { restaurants: rs.map((x, i) => ({ sl: i + 1, id: String(x._id), restaurantName: x.restaurantName, icon: x.profileImage || '', totalFood: fd.get(String(x._id)) || 0, totalOrder: o.get(String(x._id))?.n || 0, totalOrderAmount: r2(o.get(String(x._id))?.amount), totalDiscountGiven: r2(o.get(String(x._id))?.discount), totalAdminCommission: r2(o.get(String(x._id))?.commission), totalVATTAX: r2(o.get(String(x._id))?.tax), averageRatings: x.rating || 0, reviews: x.totalRatings || 0 })) });
    }));

    r.get('/reports/transactions', need('reports'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 100, max: 1000 });
        const f = applySellerScope(reportFilter(req), await typeIds(req));
        const search = searchRe(qs(req.query, 'search'));
        if (search) f.$or = [{ order_id: search }, { customerName: search }];
        const [rows, total, sums] = await Promise.all([
            QCOrder.find(f).populate('restaurantId', 'restaurantName').select('order_id orderStatus customerName pricing payment riderTotalPayout platformProfit createdAt restaurantId').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            QCOrder.countDocuments(f),
            QCOrder.aggregate([{ $match: f }, { $group: { _id: null, completed: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } }, refunded: { $sum: { $cond: [{ $gt: ['$payment.refund.amount', 0] }, 1, 0] } }, admin: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$platformProfit', 0] } }, rider: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$riderTotalPayout', 0] } }, sales: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, '$pricing.total', 0] } } } }]),
        ]);
        const s = sums[0] || {};
        ok(res, {
            transactions: rows.map((o) => ({ id: String(o._id), orderId: o.order_id, restaurant: o.restaurantId?.restaurantName || '', customerName: o.customerName || '', totalItemAmount: o.pricing?.subtotal || 0, couponDiscount: o.pricing?.discount || 0, vatTax: o.pricing?.tax || 0, deliveryCharge: o.pricing?.deliveryFee || 0, platformFee: o.pricing?.platformFee || 0, orderAmount: o.pricing?.total || 0, orderStatus: o.orderStatus, status: o.orderStatus, paymentStatus: o.payment?.status, createdAt: o.createdAt })),
            summary: { completedTransaction: s.completed || 0, refundedTransaction: s.refunded || 0, adminEarning: r2(s.admin), restaurantEarning: r2((s.sales || 0) - (s.admin || 0) - (s.rider || 0)), deliverymanEarning: r2(s.rider) },
            total, page, limit, meta: metaOf(total, page, limit),
        });
    }));

    r.get('/reports/tax', need('reports'), asyncHandler(async (req, res) => {
        const f = { ...applySellerScope(reportFilter(req), await typeIds(req)), orderStatus: 'delivered' };
        const rows = await QCOrder.aggregate([{ $match: f }, { $group: { _id: '$restaurantId', orders: { $sum: 1 }, orderAmount: { $sum: '$pricing.total' }, income: { $sum: '$pricing.subtotal' }, tax: { $sum: '$pricing.tax' }, feeTax: { $sum: '$pricing.platformFeeGst' } } }, { $sort: { income: -1 } }, { $limit: 1000 }]);
        const names = new Map((await QCSeller.find({ _id: { $in: rows.map((x) => x._id) } }).select('restaurantName').lean()).map((x) => [String(x._id), x.restaurantName]));
        const reports = rows.map((x, i) => ({ sl: i + 1, id: String(x._id), incomeSource: names.get(String(x._id)) || 'Restaurant', totalIncome: inr(x.income), totalTax: inr(x.tax + x.feeTax), income: r2(x.income), tax: r2(x.tax + x.feeTax), orders: x.orders, orderAmount: r2(x.orderAmount), restaurantTax: r2(x.tax) }));
        ok(res, { reports, stats: { totalIncome: inr(rows.reduce((a, x) => a + x.income, 0)), totalTax: inr(rows.reduce((a, x) => a + x.tax + x.feeTax, 0)), totalOrders: rows.reduce((a, x) => a + x.orders, 0), totalOrderAmount: r2(rows.reduce((a, x) => a + x.orderAmount, 0)), totalRestaurantTax: r2(rows.reduce((a, x) => a + x.tax, 0)) } });
    }));
    r.get('/reports/tax/:id', need('reports'), asyncHandler(async (req, res) => {
        const rid = oid(req.params.id, 'restaurant id');
        const f = { ...reportFilter(req), orderStatus: 'delivered', restaurantId: rid };
        const rows = await QCOrder.find(f).select('order_id pricing createdAt').sort({ createdAt: -1 }).limit(500).lean();
        ok(res, { orders: rows.map((o) => ({ orderId: o.order_id, subtotal: o.pricing?.subtotal, tax: o.pricing?.tax, platformFeeGst: o.pricing?.platformFeeGst, total: o.pricing?.total, date: o.createdAt })) });
    }));

    // ------------------------------------------------------------------------------------------------ finance
    r.get('/withdrawals', need('wallet'), listPayouts('RESTAURANT', QCSeller, 'restaurantName'));
    r.patch('/withdrawals/:id', need('wallet', 'write'), decidePayout('restaurant', 'RESTAURANT'));

    // Ledger: the append-only record, in whole paise. Read-only.
    r.get('/finance/ledger', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const f = {};
        const account = qs(req.query, 'account', 30); if (account) f.account = account;
        const kind = qs(req.query, 'kind', 40); if (kind) f.kind = kind;
        const order = qs(req.query, 'orderId', 24); if (isId(order)) f.orderId = new mongoose.Types.ObjectId(order);
        const aid = qs(req.query, 'accountId', 24); if (isId(aid)) f.accountId = new mongoose.Types.ObjectId(aid);
        const range = dateRange(req.query, 'fromDate', 'toDate'); if (range) f.createdAt = range;
        const [rows, total] = await Promise.all([LedgerEntry.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), LedgerEntry.countDocuments(f)]);
        ok(res, { entries: rows.map((e) => ({ ...e, id: String(e._id), amount: fromPaise(e.amountPaise) })), total, page, limit, meta: metaOf(total, page, limit) });
    }));
    r.get('/finance/summary', need('wallet'), asyncHandler(async (_req, res) => {
        const accounts = ['escrow', 'platform', 'restaurant', 'rider', 'cod_cash', 'payout_pending', 'bank', 'gateway', 'customer'];
        const totals = await LedgerEntry.aggregate([{ $group: { _id: { account: '$account', d: '$direction' }, total: { $sum: '$amountPaise' } } }]);
        const get = (a, d) => totals.find((x) => x._id.account === a && x._id.d === d)?.total || 0;
        const balances = Object.fromEntries(accounts.map((a) => [a, { balancePaise: get(a, 'credit') - get(a, 'debit'), balance: fromPaise(get(a, 'credit') - get(a, 'debit')) }]));
        const balanced = totals.filter((x) => x._id.d === 'debit').reduce((a, x) => a + x.total, 0) === totals.filter((x) => x._id.d === 'credit').reduce((a, x) => a + x.total, 0);
        ok(res, { balances, ledgerBalanced: balanced });
    }));
    r.get('/finance/accounts/:account/:accountId', need('wallet'), asyncHandler(async (req, res) => {
        const id = oid(req.params.accountId, 'account id');
        const paise = await accountBalance(String(req.params.account).slice(0, 30), id);
        ok(res, { account: req.params.account, accountId: id, balancePaise: paise, balance: fromPaise(paise) });
    }));

    // ------------------------------------------------------------------------------------------------ audit log
    r.get('/audit-logs', need('subadmins'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const f = {};
        const action = qs(req.query, 'action', 60); if (action) f.action = action;
        const entity = qs(req.query, 'entity', 40); if (entity) f.entity = entity;
        const eid = qs(req.query, 'entityId', 40); if (eid) f.entityId = eid;
        const actor = qs(req.query, 'actorId', 24); if (isId(actor)) f.actorId = new mongoose.Types.ObjectId(actor);
        const range = dateRange(req.query, 'fromDate', 'toDate'); if (range) f.createdAt = range;
        const [rows, total] = await Promise.all([AuditLog.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), AuditLog.countDocuments(f)]);
        ok(res, { logs: rows.map((x) => ({ ...x, id: String(x._id) })), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    return r;
};
