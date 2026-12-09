import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { round2 } from '../../../../core/pricing/money.js';
import { fromPaise } from '../../../../core/ledger/ledger.js';
import { getBalancePaise } from '../../../../core/wallet/wallet.js';
import { requestPayout, listPayouts, PayoutRequest } from '../../../../core/wallet/payout.js';
import { settings } from '../../../../core/settings/resolver.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { ORDER_STATUS } from '../../../../engines/commerce/orders/orderStatus.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { computeSplit } from '../orders/settlement.service.js';
import { restaurantRef } from './partner.serializers.js';
import { readConfig } from '../admin/adminConfig.model.js';

/**
 * A restaurant partner's money screens: finance summary, withdrawals, daily earnings, and the customer reviews it received.
 *
 * Earnings are read from DELIVERED orders using the same split settlement uses (computeSplit), so what the screen shows is
 * what was or will be credited. The wallet (integer paise, core/wallet) is the only source of what can be withdrawn.
 *
 * WITHDRAWING. The amount arrives in rupees from the app and is converted to whole paise exactly (more than two decimals,
 * NaN, strings like "1e3", negative or zero are refused). The smallest withdrawal is a platform setting (₹100 by default). The payout account must be filled
 * in, and for 24 hours after it was last changed no withdrawal is allowed (the common way a stolen session moves money is
 * to swap the account first). One request can wait at a time; a double tap makes one request (core/wallet/payout).
 * The money leaves the wallet when the request is made and returns if an admin rejects it.
 *
 * Days are Indian days (Asia/Kolkata), so "today" and the daily table match what the owner sees on the clock.
 */
/** The smallest withdrawal in paise: the `finance.minimumWithdrawal` setting (rupees), ₹100 unless an admin changed it. */
export const minimumPayoutPaise = async () => Math.round((Number((await settings.get('finance.minimumWithdrawal', { vertical: 'food' })).value) || 100) * 100);
export const BANK_CHANGE_HOLD_MS = 24 * 3600_000;
const IST_OFFSET_MS = 5.5 * 3600_000;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const mask = (n) => (n ? `${'*'.repeat(Math.max(0, String(n).length - 4))}${String(n).slice(-4)}` : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Rupees as typed by a person to whole paise, or null when it is not an exact amount of money. */
export const rupeesToPaise = (value) => {
    const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : typeof value === 'string' ? value.trim() : '';
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
    const [whole, frac = ''] = text.split('.');
    const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
};

const istDay = (d) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const istMidnight = (dayString) => new Date(Date.parse(`${dayString}T00:00:00.000Z`) - IST_OFFSET_MS);

export const createPartnerFinance = ({ now = () => new Date() } = {}) => {
    const restaurant = async (rid) => {
        const r = await FoodRestaurant.findOne({ _id: oid(rid), deletedAt: null }).lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        return r;
    };

    const shareOf = (o, pct) => {
        const split = computeSplit(o, pct);
        const commission = o.settledAt ? round2(o.pricing?.restaurantCommission || 0) : split.commission;
        // Settled: what was really credited is the food less the discount less the commission STORED at settlement. Working it back
        // from `split.restaurant + split.commission` goes wrong once the clamp at zero bites or the standing percent was edited since.
        const earning = o.settledAt ? Math.max(0, round2(computeSplit(o, 0).restaurant - commission)) : split.restaurant;
        return { commission, earning, sales: round2(o.pricing?.subtotal || 0), total: split.total };
    };

    const deliveredBetween = (rid, from, to, limit = 20_000) => FoodOrder.find({
        restaurantId: oid(rid), orderStatus: ORDER_STATUS.DELIVERED, 'deliveryState.deliveredAt': { $gte: from, $lt: to },
    }).select('order_id orderId pricing payment riderTotalPayout settledAt deliveryState createdAt').sort({ 'deliveryState.deliveredAt': -1 }).limit(limit).lean();

    const toRow = (o, pct) => {
        const s = shareOf(o, pct);
        return {
            _id: o._id, orderId: o.order_id || o.orderId, totalAmount: s.total, orderTotal: s.total, payout: s.earning, restaurantEarning: s.earning,
            commission: s.commission, paymentMethod: o.payment?.method || null, date: o.deliveryState?.deliveredAt || o.createdAt, status: 'delivered',
        };
    };

    const cycleOf = (date) => {
        const day = istDay(date);
        const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
        const start = istMidnight(istDay(new Date(istMidnight(day).getTime() - dow * 86400_000)));
        const end = new Date(start.getTime() + 7 * 86400_000);
        const part = (d) => { const s = new Date(d.getTime() + IST_OFFSET_MS); return { day: String(s.getUTCDate()), month: MONTHS[s.getUTCMonth()], year: s.getUTCFullYear() }; };
        return { start, end, startLabel: part(start), endLabel: part(new Date(end.getTime() - 1)) };
    };

    const finance = async (rid, q = {}) => {
        const r = await restaurant(rid);
        const pct = r.commissionPercent;
        const cycle = cycleOf(now());
        const rows = (await deliveredBetween(rid, cycle.start, cycle.end)).map((o) => toRow(o, pct));
        const balance = await getBalancePaise('RESTAURANT', rid);
        const minimum = await minimumPayoutPaise();
        const pending = await PayoutRequest.aggregate([{ $match: { ownerType: 'RESTAURANT', ownerId: oid(rid), status: { $in: ['pending', 'approved'] } } }, { $group: { _id: null, n: { $sum: '$amountPaise' } } }]);
        const out = {
            restaurant: { name: r.restaurantName, restaurantId: restaurantRef(r), address: [r.addressLine1, r.area, r.city].filter(Boolean).join(', ') },
            currentCycle: {
                start: cycle.startLabel, end: cycle.endLabel, totalOrders: rows.length, orders: rows,
                estimatedPayout: round2(rows.reduce((a, x) => a + x.payout, 0)),
                netAvailable: fromPaise(balance), minimumWithdrawalAmount: minimum / 100,
                payoutDate: new Date(cycle.end.getTime() + 2 * 86400_000),
            },
            wallet: { balance: fromPaise(balance), pendingWithdrawal: fromPaise(pending[0]?.n || 0) },
            commission: { type: 'percentage', value: Number(pct) || 0 },
        };
        const from = q.startDate ? new Date(q.startDate) : null;
        const to = q.endDate ? new Date(q.endDate) : null;
        if (from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && to > from && to - from <= 366 * 86400_000) {
            const past = (await deliveredBetween(rid, from, to)).map((o) => toRow(o, pct));
            out.pastCycles = { orders: past, totalOrders: past.length, totalPayout: round2(past.reduce((a, x) => a + x.payout, 0)) };
        }
        return out;
    };

    const serializePayout = (p) => ({
        id: p._id, _id: p._id, amount: fromPaise(p.amountPaise), amountPaise: p.amountPaise,
        status: { pending: 'Pending', approved: 'Approved', processed: 'Processed', rejected: 'Rejected', cancelled: 'Cancelled' }[p.status] || p.status,
        requestedAt: p.createdAt, processedAt: p.processedAt, reference: p.reference || '', rejectionReason: p.rejectionReason || '',
        account: p.bank ? { accountHolderName: p.bank.accountHolderName, accountNumber: mask(p.bank.accountNumber), ifscCode: p.bank.ifscCode } : null,
    });

    const withdrawals = async (rid, q = {}) => {
        await restaurant(rid);
        const page = Math.max(1, Math.floor(Number(q.page)) || 1);
        const limit = Math.min(100, Math.max(1, Math.floor(Number(q.limit)) || 50));
        const { rows, total } = await listPayouts('RESTAURANT', rid, { page, limit });
        return { withdrawals: rows.map(serializePayout), meta: { total, page, limit } };
    };

    const withdraw = async (rid, body) => {
        const paise = rupeesToPaise(body?.amount);
        if (paise === null) throw ApiError.badRequest('Enter the amount in rupees, with at most two decimals');
        const r = await restaurant(rid);
        if (r.status !== 'approved') throw ApiError.forbidden('Withdrawals open once your restaurant is approved');
        if ((await readConfig('restaurant_withdrawal', { isEnabled: true })).isEnabled === false) throw ApiError.forbidden('Withdrawals are switched off by the platform for now', { code: 'WITHDRAWALS_DISABLED' });
        if (!r.accountNumber || !r.ifscCode || !r.accountHolderName) throw ApiError.badRequest('Add your bank details first', { code: 'BANK_REQUIRED' });
        if (r.bankUpdatedAt && now().getTime() - new Date(r.bankUpdatedAt).getTime() < BANK_CHANGE_HOLD_MS) {
            throw ApiError.conflict('You changed your bank details recently. For your safety, withdrawals reopen 24 hours after a change.', { code: 'BANK_RECENTLY_CHANGED' });
        }
        const req = await requestPayout({
            ownerType: 'RESTAURANT', ownerId: rid, amountPaise: paise, minPaise: await minimumPayoutPaise(),
            bank: { accountHolderName: r.accountHolderName, accountNumber: r.accountNumber, ifscCode: r.ifscCode, accountType: r.accountType || '', upiId: r.upiId || '' },
        });
        return { withdrawal: serializePayout(req) };
    };

    // ------------------------------------------------------------------ daily earnings
    const dailyEarnings = async (rid, q = {}) => {
        const r = await restaurant(rid);
        const days = [7, 30, 90].includes(Number(q.days)) ? Number(q.days) : 30;
        const today = istDay(now());
        const firstDay = istDay(new Date(istMidnight(today).getTime() - (days - 1) * 86400_000));
        const from = istMidnight(firstDay);
        const to = new Date(istMidnight(today).getTime() + 86400_000);
        const monthStart = istMidnight(`${today.slice(0, 8)}01`);
        const lower = monthStart < from ? monthStart : from;

        const delivered = await deliveredBetween(rid, lower, to);
        const cancelled = await FoodOrder.find({
            restaurantId: oid(rid), orderStatus: { $in: [ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_ADMIN] }, cancelledAt: { $gte: lower, $lt: to },
        }).select('cancelledAt').limit(20_000).lean();

        const empty = () => ({ orders: 0, cancelled: 0, sales: 0, commission: 0, earnings: 0 });
        const byDay = new Map();
        const bucket = (d) => { if (!byDay.has(d)) byDay.set(d, empty()); return byDay.get(d); };
        for (const o of delivered) {
            const s = shareOf(o, r.commissionPercent);
            const b = bucket(istDay(new Date(o.deliveryState.deliveredAt)));
            b.orders += 1; b.sales = round2(b.sales + s.sales); b.commission = round2(b.commission + s.commission); b.earnings = round2(b.earnings + s.earning);
        }
        for (const o of cancelled) bucket(istDay(new Date(o.cancelledAt))).cancelled += 1;

        const daily = [];
        for (let i = 0; i < days; i += 1) {
            const d = istDay(new Date(from.getTime() + i * 86400_000));
            daily.push({ date: d, ...(byDay.get(d) || empty()) });
        }
        const sum = (list) => list.reduce((a, x) => ({ orders: a.orders + x.orders, cancelled: a.cancelled + x.cancelled, sales: round2(a.sales + x.sales), commission: round2(a.commission + x.commission), earnings: round2(a.earnings + x.earnings) }), empty());
        const get = (d) => ({ date: d, ...(byDay.get(d) || empty()) });
        const yesterday = istDay(new Date(istMidnight(today).getTime() - 86400_000));
        const last7 = Array.from({ length: 7 }, (_, i) => get(istDay(new Date(istMidnight(today).getTime() - i * 86400_000))));
        const thisMonth = [...byDay.entries()].filter(([d]) => d >= `${today.slice(0, 8)}01` && d <= today).map(([, v]) => v);
        return { days, daily, summary: { today: get(today), yesterday: get(yesterday), last7Days: sum(last7), thisMonth: sum(thisMonth), range: sum(daily) } };
    };

    // ------------------------------------------------------------------ reviews
    const reviewRows = async (filter, { page, limit, owner }) => {
        const [rows, total] = await Promise.all([
            FoodOrder.find(filter).sort({ 'ratings.restaurant.ratedAt': -1 }).skip((page - 1) * limit).limit(limit).select('order_id orderId ratings.restaurant customerName items').lean(),
            FoodOrder.countDocuments(filter),
        ]);
        return {
            total,
            reviews: rows.map((o) => ({
                _id: o._id, rating: o.ratings.restaurant.rating, comment: o.ratings.restaurant.comment || '', createdAt: o.ratings.restaurant.ratedAt,
                reply: o.ratings.restaurant.reply || '', repliedAt: o.ratings.restaurant.repliedAt || null,
                // The public sees a first name at most; the owner also gets the order to look up.
                customerName: (o.customerName || 'Customer').split(/\s+/)[0],
                ...(owner ? { orderId: o.order_id || o.orderId, items: (o.items || []).map((i) => i.name).slice(0, 5) } : {}),
            })),
        };
    };
    const paging = (q) => ({ page: Math.max(1, Math.floor(Number(q.page)) || 1), limit: Math.min(100, Math.max(1, Math.floor(Number(q.limit)) || 20)) });

    const reviews = async (rid, q = {}) => {
        const r = await restaurant(rid);
        const p = paging(q);
        const out = await reviewRows({ restaurantId: oid(rid), 'ratings.restaurant.rating': { $gte: 1 } }, { ...p, owner: true });
        // How many ratings of each star (all of them, not just this page), for the bars on the reviews screen.
        const stars = await FoodOrder.aggregate([{ $match: { restaurantId: oid(rid), 'ratings.restaurant.rating': { $gte: 1 } } }, { $group: { _id: '$ratings.restaurant.rating', n: { $sum: 1 } } }]);
        const breakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        for (const x of stars) if (breakdown[x._id] !== undefined) breakdown[x._id] = x.n;
        return { reviews: out.reviews, summary: { rating: r.rating || 0, totalRatings: r.totalRatings || 0, breakdown }, meta: { total: out.total, ...p } };
    };

    /** Customers' low ratings (1 or 2 stars), as the complaints list. */
    const complaints = async (rid, q = {}) => {
        await restaurant(rid);
        const p = paging(q);
        const out = await reviewRows({ restaurantId: oid(rid), 'ratings.restaurant.rating': { $gte: 1, $lte: 2 } }, { ...p, owner: true });
        return { complaints: out.reviews, meta: { total: out.total, ...p } };
    };

    /** Public: GET /restaurant/restaurants/:id/reviews for an approved restaurant. */
    const publicReviews = async (rid, q = {}) => {
        if (!mongoose.Types.ObjectId.isValid(String(rid)) || String(rid).length !== 24) throw ApiError.notFound('Restaurant not found');
        const r = await FoodRestaurant.findOne({ _id: rid, status: 'approved', deletedAt: null }).select('rating totalRatings').lean();
        if (!r) throw ApiError.notFound('Restaurant not found');
        const p = paging(q);
        const out = await reviewRows({ restaurantId: r._id, 'ratings.restaurant.rating': { $gte: 1 } }, { ...p, owner: false });
        return { reviews: out.reviews, summary: { rating: r.rating || 0, totalRatings: r.totalRatings || 0 }, meta: { total: out.total, ...p } };
    };

    // ------------------------------------------------------------------ analytics (old admin getRestaurantAnalytics shape)
    /**
     * GET /analytics (restaurant) and GET /admin/restaurants/:id/analytics. The old shape: `analytics` (totals, rates,
     * month/year figures, customers), `paymentSummary` (delivered orders' money) plus `statusBreakdown` with the buckets
     * the Analytics page draws (total, preparing, outForDelivery, delivered, cancelled, rejected, pending) and a daily series.
     * Money is the restaurant's real share (same split the payout screen uses), never a percentage assumed here.
     * Optional ?startDate&endDate (at most 366 days) narrows everything to that window; month/year use India time.
     * Online orders still waiting for payment are not the restaurant's and are not counted.
     */
    const BUCKET = {
        created: 'pending', confirmed: 'preparing', preparing: 'preparing', ready_for_pickup: 'preparing',
        reached_pickup: 'outForDelivery', picked_up: 'outForDelivery', reached_drop: 'outForDelivery', delivered: 'delivered',
        cancelled_by_user: 'cancelled', cancelled_by_admin: 'cancelled', cancelled_by_restaurant: 'rejected',
    };
    const analytics = async (rid, q = {}) => {
        const r = await restaurant(rid);
        const match = { restaurantId: oid(rid), orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } };
        const from = q.startDate ? new Date(q.startDate) : null;
        const to = q.endDate ? new Date(q.endDate) : null;
        let period = null;
        if (from || to) {
            if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw ApiError.badRequest('Give both startDate and endDate, with the end after the start');
            if (to - from > 366 * 86400_000) throw ApiError.badRequest('The window can be at most a year');
            match.createdAt = { $gte: from, $lte: to };
            period = { startDate: from, endDate: to };
        }
        const orders = await FoodOrder.find(match).select('userId orderStatus createdAt pricing payment riderTotalPayout settledAt deliveryState').sort({ createdAt: 1 }).limit(50_000).lean();
        const t = now();
        const ist = (d) => new Date(new Date(d).getTime() + IST_OFFSET_MS);
        const nowIst = ist(t);
        const sameMonth = (d) => { const x = ist(d); return x.getUTCFullYear() === nowIst.getUTCFullYear() && x.getUTCMonth() === nowIst.getUTCMonth(); };
        const sameYear = (d) => ist(d).getUTCFullYear() === nowIst.getUTCFullYear();

        const statusBreakdown = { total: orders.length, pending: 0, preparing: 0, outForDelivery: 0, delivered: 0, cancelled: 0, rejected: 0 };
        const statusCounts = {};
        const customers = new Map();
        const pay = { subtotal: 0, tax: 0, packagingFee: 0, deliveryFee: 0, platformFee: 0, discount: 0, total: 0, restaurantShare: 0, restaurantCommission: 0 };
        let monthlyProfit = 0; let yearlyProfit = 0; let delivered = 0;
        const daily = new Map();
        for (const o of orders) {
            statusCounts[o.orderStatus] = (statusCounts[o.orderStatus] || 0) + 1;
            const b = BUCKET[o.orderStatus]; if (b) statusBreakdown[b] += 1;
            customers.set(String(o.userId), (customers.get(String(o.userId)) || 0) + 1);
            const day = istDay(new Date(o.createdAt));
            const d = daily.get(day) || { date: day, orders: 0, delivered: 0, cancelled: 0, sales: 0, earnings: 0 };
            d.orders += 1;
            if (o.orderStatus === ORDER_STATUS.DELIVERED) {
                delivered += 1;
                const s = shareOf(o, r.commissionPercent);
                const p = o.pricing || {};
                pay.subtotal += Number(p.subtotal) || 0; pay.tax += Number(p.tax) || 0; pay.packagingFee += Number(p.packagingFee) || 0;
                pay.deliveryFee += Number(p.deliveryFee) || 0; pay.platformFee += Number(p.platformFee) || 0; pay.discount += Number(p.discount) || 0;
                pay.total += s.total; pay.restaurantShare += s.earning; pay.restaurantCommission += s.commission;
                const when = o.deliveryState?.deliveredAt || o.createdAt;
                if (sameMonth(when)) monthlyProfit += s.earning;
                if (sameYear(when)) yearlyProfit += s.earning;
                d.delivered += 1; d.sales += s.sales; d.earnings += s.earning;
            } else if (BUCKET[o.orderStatus] === 'cancelled' || BUCKET[o.orderStatus] === 'rejected') d.cancelled += 1;
            daily.set(day, d);
        }
        for (const k of Object.keys(pay)) pay[k] = round2(pay[k]);
        const cancelled = statusBreakdown.cancelled + statusBreakdown.rejected;
        const total = orders.length;
        const pct = (n) => (total > 0 ? round2((n / total) * 100) : 0);
        return {
            restaurant: { id: String(r._id), _id: r._id, restaurantName: r.restaurantName, name: r.restaurantName, status: r.status, rating: Number(r.rating || 0), totalRatings: Number(r.totalRatings || 0), createdAt: r.createdAt },
            period,
            analytics: {
                totalOrders: total, completedOrders: delivered, cancelledOrders: cancelled,
                averageRating: Number(r.rating || 0), totalRatings: Number(r.totalRatings || 0),
                commissionPercentage: r.commissionPercent != null ? Number(r.commissionPercent) : (pay.subtotal > 0 ? round2((pay.restaurantCommission / pay.subtotal) * 100) : 0),
                totalRevenue: pay.total, totalCommission: pay.restaurantCommission, restaurantEarning: pay.restaurantShare, restaurantProfit: pay.restaurantShare,
                averageOrderValue: delivered ? round2(pay.total / delivered) : 0,
                monthlyProfit: round2(monthlyProfit), yearlyProfit: round2(yearlyProfit), averageMonthlyProfit: round2(monthlyProfit), averageYearlyProfit: round2(yearlyProfit),
                monthlyOrders: orders.filter((o) => sameMonth(o.createdAt)).length, yearlyOrders: orders.filter((o) => sameYear(o.createdAt)).length,
                status: r.status === 'approved' ? 'active' : 'inactive', joinDate: r.createdAt,
                totalCustomers: customers.size, repeatCustomers: [...customers.values()].filter((n) => n > 1).length,
                cancellationRate: pct(cancelled), completionRate: pct(delivered),
            },
            paymentSummary: { ...pay, currency: 'INR' },
            statusBreakdown, statusCounts,
            daily: [...daily.values()].map((x) => ({ ...x, sales: round2(x.sales), earnings: round2(x.earnings) })),
        };
    };

    // ------------------------------------------------------------------ insights (the home screen)
    const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
    const MAX_PREP_MIN = 240; // a ready time hours after the start is a forgotten tap, not cooking
    /**
     * GET /insights?days=7|30: what the home screen shows besides money (/earnings/daily and /finance have the money):
     * the best sellers, the busiest hours, how many orders were turned away and why, how long the kitchen takes, and how
     * often orders were accepted. Best sellers, cancellations, prep time and acceptance cover the last `days` days (7 by
     * default); the hourly pattern always covers 30 days so a few quiet days do not move it. Hours are India time.
     */
    const insights = async (rid, q = {}) => {
        await restaurant(rid);
        const days = Number(q.days) === 30 ? 30 : 7;
        const to = new Date(istMidnight(istDay(now())).getTime() + 86400_000);
        const from30 = new Date(to.getTime() - 30 * 86400_000);
        const fromN = new Date(to.getTime() - days * 86400_000);
        const todayStart = new Date(to.getTime() - 86400_000);
        const orders = await FoodOrder.find({ restaurantId: oid(rid), createdAt: { $gte: from30, $lt: to }, orderStatus: { $ne: ORDER_STATUS.PENDING_PAYMENT } })
            .select('orderStatus createdAt items cancelledBy cancellationReason cancelledAt statusHistory').limit(50_000).lean();

        const byHour = Array(24).fill(0);
        const sellers = new Map();
        const reasons = new Map();
        const cancellations = { total: 0, byRestaurant: 0, byCustomer: 0, byAdmin: 0, today: 0, topReasons: [] };
        let total = 0; let turnedAway = 0; let prepSum = 0; let prepCount = 0;
        for (const o of orders) {
            const created = new Date(o.createdAt);
            byHour[new Date(created.getTime() + IST_OFFSET_MS).getUTCHours()] += 1;
            if (created < fromN) continue;
            total += 1;
            if (o.orderStatus === ORDER_STATUS.DELIVERED) {
                for (const it of o.items || []) {
                    const name = String(it.name || '').trim();
                    if (!name) continue;
                    const s = sellers.get(name) || { name, quantity: 0, revenue: 0 };
                    s.quantity += Number(it.quantity) || 0; s.revenue += (Number(it.price) || 0) * (Number(it.quantity) || 0);
                    sellers.set(name, s);
                }
            }
            const byWho = { [ORDER_STATUS.CANCELLED_BY_RESTAURANT]: 'byRestaurant', [ORDER_STATUS.CANCELLED_BY_USER]: 'byCustomer', [ORDER_STATUS.CANCELLED_BY_ADMIN]: 'byAdmin' }[o.orderStatus];
            if (byWho) {
                cancellations.total += 1; cancellations[byWho] += 1;
                if (o.cancelledAt && new Date(o.cancelledAt) >= todayStart) cancellations.today += 1;
                if (byWho === 'byRestaurant') {
                    turnedAway += 1;
                    const why = String(o.cancellationReason || '').trim().slice(0, 80);
                    if (why) reasons.set(why, (reasons.get(why) || 0) + 1);
                }
            }
            const hist = o.statusHistory || [];
            const start = hist.find((h) => h.to === ORDER_STATUS.PREPARING);
            const ready = hist.find((h) => h.to === ORDER_STATUS.READY_FOR_PICKUP && start && new Date(h.at) >= new Date(start.at));
            if (start && ready) {
                const minutes = (new Date(ready.at) - new Date(start.at)) / 60_000;
                if (minutes > 0 && minutes <= MAX_PREP_MIN) { prepSum += minutes; prepCount += 1; }
            }
        }
        cancellations.topReasons = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, count]) => ({ reason, count }));
        return {
            days,
            orders: total,
            topItems: [...sellers.values()].sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue).slice(0, 3).map((s) => ({ ...s, revenue: round2(s.revenue) })),
            peakHours: byHour.map((n, h) => ({ hour: h, label: hourLabel(h), orders: n })).filter((x) => x.orders > 0).sort((a, b) => b.orders - a.orders || a.hour - b.hour).slice(0, 3),
            byHour,
            cancellations,
            avgPrepMinutes: prepCount ? Math.round((prepSum / prepCount) * 10) / 10 : null,
            prepSamples: prepCount,
            acceptanceRate: total ? round2(((total - turnedAway) / total) * 100) : null,
        };
    };

    /**
     * POST /reviews/:id/reply { reply }: the owner answers a customer's rating of THIS restaurant (the id is the order that was rated). The reply is
     * public, shows under the review, and can be edited by sending it again. Someone else's order, or one that was not rated, is a 404.
     */
    const replyToReview = async (rid, orderId, body) => {
        await restaurant(rid);
        const reply = typeof body?.reply === 'string' ? body.reply.trim() : '';
        if (reply.length < 2 || reply.length > 500) throw ApiError.badRequest('Write a reply of 2 to 500 characters');
        if (!mongoose.Types.ObjectId.isValid(String(orderId)) || String(orderId).length !== 24) throw ApiError.notFound('Review not found');
        const done = await FoodOrder.findOneAndUpdate(
            { _id: orderId, restaurantId: oid(rid), 'ratings.restaurant.rating': { $gte: 1 } },
            { $set: { 'ratings.restaurant.reply': reply, 'ratings.restaurant.repliedAt': now() } },
            { new: true },
        ).select('ratings.restaurant').lean();
        if (!done) throw ApiError.notFound('Review not found');
        return { reply: done.ratings.restaurant.reply, repliedAt: done.ratings.restaurant.repliedAt };
    };

    // ------------------------------------------------------------------ monthly statements
    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    /**
     * GET /invoices[?months=6]: one statement per Indian calendar month (newest first), from the delivered orders and the same split settlement
     * uses: orders, gross sales (before tax and fees), commission and what the restaurant earned. A month still running is `open`; earlier ones
     * are `closed`. Whether a month's money was paid out is shown by the withdrawals list, not guessed here.
     */
    const invoices = async (rid, q = {}) => {
        const r = await restaurant(rid);
        const months = Math.min(12, Math.max(1, Math.floor(Number(q.months)) || 6));
        const today = istDay(now());
        const [y, m] = today.split('-').map(Number);
        const keys = Array.from({ length: months }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - i, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; });
        const from = istMidnight(`${keys[keys.length - 1]}-01`);
        const delivered = await deliveredBetween(rid, from, new Date(istMidnight(today).getTime() + 86400_000), 50_000);
        const by = new Map(keys.map((k) => [k, { orders: 0, sales: 0, commission: 0, earnings: 0 }]));
        for (const o of delivered) {
            const k = istDay(new Date(o.deliveryState.deliveredAt)).slice(0, 7);
            const b = by.get(k);
            if (!b) continue;
            const s = shareOf(o, r.commissionPercent);
            b.orders += 1; b.sales = round2(b.sales + s.sales); b.commission = round2(b.commission + s.commission); b.earnings = round2(b.earnings + s.earning);
        }
        return {
            invoices: keys.map((k) => {
                const [yy, mm] = k.split('-').map(Number);
                return { id: `INV-${k}`, month: `${MONTH_NAMES[mm - 1]} ${yy}`, key: k, status: k === today.slice(0, 7) ? 'open' : 'closed', ...by.get(k) };
            }),
        };
    };

    // ------------------------------------------------------------------ the earnings and sales report (any period, one outlet or all)
    const DAY_MS = 86400_000;
    const parseDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? String(v) : null);
    const addDays = (day, n) => istDay(new Date(istMidnight(day).getTime() + n * DAY_MS));

    /** The period asked for, as Indian days: [from, to] inclusive. */
    const periodOf = (q) => {
        const today = istDay(now());
        const range = ['today', 'week', 'month', 'year', 'custom'].includes(q.range) ? q.range : 'week';
        let from; let to = today;
        if (range === 'today') from = today;
        else if (range === 'week') from = addDays(today, -6);
        else if (range === 'month') from = `${today.slice(0, 8)}01`;
        else if (range === 'year') from = `${today.slice(0, 5)}01-01`;
        else {
            from = parseDay(q.from); to = parseDay(q.to);
            if (!from || !to) throw ApiError.badRequest('Choose a start and an end date (YYYY-MM-DD)');
            if (from > to) throw ApiError.badRequest('The start date must not be after the end date');
            if (to > today) to = today;
            if (from > to) throw ApiError.badRequest('That period has not started yet');
            if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS >= 366) throw ApiError.badRequest('Choose a period of at most 366 days');
        }
        const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
        return { range, from, to, days };
    };

    /** The outlets the report covers: every outlet on the owner's phone, or one of them. */
    const scopeOf = async (rid, outlet) => {
        const me = await restaurant(rid);
        const all = me.ownerPhoneLast10 ? await FoodRestaurant.find({ ownerPhoneLast10: me.ownerPhoneLast10, deletedAt: null }).select('restaurantName outletName commissionPercent').lean() : [me];
        if (!outlet || outlet === 'all') return { all, picked: all };
        const one = all.find((o) => String(o._id) === String(outlet));
        if (!one) throw ApiError.forbidden('That outlet is not on your account');
        return { all, picked: [one] };
    };

    const totalsOf = (rows, pctOf) => {
        const t = { orders: 0, sales: 0, commission: 0, earnings: 0, customerPaid: 0, other: 0 };
        for (const o of rows) {
            const s = shareOf(o, pctOf.get(String(o.restaurantId)));
            t.orders += 1; t.sales = round2(t.sales + s.sales); t.commission = round2(t.commission + s.commission); t.earnings = round2(t.earnings + s.earning); t.customerPaid = round2(t.customerPaid + s.total);
        }
        // What sits between "sales minus commission" and "earnings": the packaging (and GST) the restaurant owns, less any discount it funded.
        t.other = round2(t.earnings - (t.sales - t.commission));
        return t;
    };

    /**
     * GET /report?range=today|week|month|year|custom[&from=YYYY-MM-DD&to=YYYY-MM-DD][&outlet=all|<outlet id>]
     * What the owner earned and sold in a period, for one outlet or all of theirs: totals next to the period just before it, a series
     * (per day, or per month for a long period), the best-selling items, the busiest hours, how customers paid and, for "all", each outlet.
     * Money is the restaurant's real share (the split the payout screen uses). Orders still waiting for payment are not counted. Indian days.
     */
    const report = async (rid, q = {}) => {
        const period = periodOf(q);
        const { all, picked } = await scopeOf(rid, q.outlet);
        const ids = picked.map((o) => o._id);
        const pctOf = new Map(all.map((o) => [String(o._id), o.commissionPercent]));
        const fromAt = istMidnight(period.from);
        const toAt = new Date(istMidnight(period.to).getTime() + DAY_MS);
        const prevFrom = istMidnight(addDays(period.from, -period.days));

        const fetchDelivered = (a, b) => FoodOrder.find({ restaurantId: { $in: ids }, orderStatus: ORDER_STATUS.DELIVERED, 'deliveryState.deliveredAt': { $gte: a, $lt: b } })
            .select('restaurantId pricing payment riderTotalPayout settledAt deliveryState createdAt items').limit(100_000).lean();
        const cancelledIn = (a, b) => FoodOrder.countDocuments({ restaurantId: { $in: ids }, orderStatus: { $in: [ORDER_STATUS.CANCELLED_BY_RESTAURANT, ORDER_STATUS.CANCELLED_BY_USER, ORDER_STATUS.CANCELLED_BY_ADMIN] }, cancelledAt: { $gte: a, $lt: b } });
        const [rows, before, cancelled, cancelledBefore] = await Promise.all([fetchDelivered(fromAt, toAt), fetchDelivered(prevFrom, fromAt), cancelledIn(fromAt, toAt), cancelledIn(prevFrom, fromAt)]);

        const cur = totalsOf(rows, pctOf);
        const prev = totalsOf(before, pctOf);
        const growth = (a, b) => (b > 0 ? round2(((a - b) / b) * 100) : null);
        const totals = {
            ...cur, cancelled, avgOrderValue: cur.orders ? round2(cur.customerPaid / cur.orders) : 0,
            cancellationRate: cur.orders + cancelled ? round2((cancelled / (cur.orders + cancelled)) * 100) : 0,
        };
        const previous = { ...prev, cancelled: cancelledBefore };
        const change = { sales: growth(cur.sales, prev.sales), orders: growth(cur.orders, prev.orders), earnings: growth(cur.earnings, prev.earnings) };

        // The series: a point per day, or per month when the period is long.
        const byMonth = period.days > 62;
        const key = (o) => { const d = istDay(new Date(o.deliveryState.deliveredAt)); return byMonth ? d.slice(0, 7) : d; };
        const points = new Map();
        if (byMonth) {
            let [y, m] = period.from.split('-').map(Number);
            const [ty, tm] = period.to.split('-').map(Number);
            while (y < ty || (y === ty && m <= tm)) { points.set(`${y}-${String(m).padStart(2, '0')}`, { orders: 0, sales: 0, commission: 0, earnings: 0 }); m += 1; if (m > 12) { m = 1; y += 1; } }
        } else {
            for (let i = 0; i < period.days; i += 1) points.set(addDays(period.from, i), { orders: 0, sales: 0, commission: 0, earnings: 0 });
        }
        for (const o of rows) {
            const b = points.get(key(o));
            if (!b) continue;
            const s = shareOf(o, pctOf.get(String(o.restaurantId)));
            b.orders += 1; b.sales = round2(b.sales + s.sales); b.commission = round2(b.commission + s.commission); b.earnings = round2(b.earnings + s.earning);
        }
        const series = [...points.entries()].map(([date, v]) => ({ date, ...v }));

        const sellers = new Map();
        const hours = Array(24).fill(0);
        const pay = new Map();
        for (const o of rows) {
            for (const it of o.items || []) {
                const k = it.name || 'Item';
                const s = sellers.get(k) || { name: k, quantity: 0, revenue: 0 };
                s.quantity += Number(it.quantity) || 0; s.revenue += (Number(it.price) || 0) * (Number(it.quantity) || 0);
                sellers.set(k, s);
            }
            hours[new Date(new Date(o.createdAt).getTime() + IST_OFFSET_MS).getUTCHours()] += 1;
            const m = String(o.payment?.method || '').toLowerCase() === 'cash' ? 'cash' : 'online';
            pay.set(m, (pay.get(m) || 0) + 1);
        }
        const itemRevenue = [...sellers.values()].reduce((a, x) => a + x.revenue, 0);
        const topItems = [...sellers.values()].sort((a, b) => b.revenue - a.revenue || b.quantity - a.quantity).slice(0, 5)
            .map((x) => ({ name: x.name, quantity: x.quantity, revenue: round2(x.revenue), percent: itemRevenue ? round2((x.revenue / itemRevenue) * 100) : 0 }));
        const hourLabelOf = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
        const peakHours = hours.map((n, h) => ({ hour: h, label: `${hourLabelOf(h)} - ${hourLabelOf((h + 1) % 24)}`, orders: n, percent: rows.length ? round2((n / rows.length) * 100) : 0 }))
            .filter((x) => x.orders > 0).sort((a, b) => b.orders - a.orders || a.hour - b.hour).slice(0, 4);
        const paymentMix = [...pay.entries()].map(([method, orders]) => ({ method: method === 'cash' ? 'Cash on delivery' : 'Online (UPI / card)', orders, percent: rows.length ? round2((orders / rows.length) * 100) : 0 })).sort((a, b) => b.orders - a.orders);

        let byOutlet = [];
        if (picked.length > 1) {
            byOutlet = picked.map((o) => ({ id: String(o._id), name: o.restaurantName, ...totalsOf(rows.filter((x) => String(x.restaurantId) === String(o._id)), pctOf) }))
                .map(({ customerPaid, ...x }) => x).sort((a, b) => b.sales - a.sales);
        }
        return {
            period: { ...period, granularity: byMonth ? 'month' : 'day' },
            outlet: q.outlet && q.outlet !== 'all' ? String(picked[0]._id) : 'all',
            outlets: all.map((o) => ({ id: String(o._id), name: o.restaurantName })),
            totals, previous, change, series, topItems, peakHours, paymentMix, byOutlet,
        };
    };

    return { finance, withdrawals, withdraw, dailyEarnings, report, reviews, complaints, publicReviews, replyToReview, invoices, analytics, insights };
};
