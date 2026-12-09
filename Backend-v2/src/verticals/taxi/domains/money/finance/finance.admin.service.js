import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { Customer } from '../../../../../core/customers/customer.model.js';
import { TaxiRide } from '../../rides/ride.model.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { TaxiZone } from '../../catalog/models/geo.models.js';
import { TaxiPayment } from '../money.models.js';
import { fromPaise } from '../money.util.js';
import { TaxiPaymentMethod, TaxiWithdrawalRequest } from './finance.models.js';
import { maskPhone, escapeRegex, maskDetail } from './finance.util.js';
import { rangeOf } from './earnings.service.js';

/**
 * Reads and small writes behind the admin finance screens: a driver's wallet history, the negative-balance list, the payments list, a ride's
 * refunds, and the payout methods an admin defines. The money moves themselves live in driverWallet / withdrawals / refunds.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const bounds = (page, limit, def = 20) => {
    const lim = Math.min(Math.max(Math.floor(Number(limit)) || def, 1), 100);
    const pg = Math.min(Math.max(Math.floor(Number(page)) || 1, 1), 1_000_000);
    return { page: pg, limit: lim, skip: (pg - 1) * lim };
};

export const createFinanceAdmin = ({ wallet, withdrawals }) => {
    // ------------------------------------------------------------------------------------ a driver's wallet
    /** Ledger rows the way the wallet screen reads them: `type` is credit | debit, `entryType` the specific kind. */
    const driverHistory = async (driverId, { page = 1, limit = 20 } = {}) => {
        if (!(await TaxiDriver.exists({ _id: driverId }))) throw ApiError.notFound('Driver not found');
        const [list, balance] = await Promise.all([wallet.listLedger(driverId, { page, limit }), wallet.balancePaise(driverId)]);
        return {
            results: list.results.map((r) => ({ ...r, entryType: r.type, type: r.kind })), total: list.total, page: list.page, limit: list.limit,
            balance: fromPaise(balance), balancePaise: balance,
        };
    };

    /** Drivers who owe the platform (ledger below zero), most in debt first, searchable, paged. Looks at the 200 largest debts. */
    const negativeBalance = async ({ page = 1, limit = 10, search = '', phoneMasked = false } = {}) => {
        const b = bounds(page, limit, 10);
        const debts = await wallet.negativeBalanceDrivers({ limit: 200 });
        const drivers = await TaxiDriver.find({ _id: { $in: debts.map((d) => oid(d.driverId)) }, deletedAt: null }).select('name phone email approve registerFor zoneId').lean();
        const byId = new Map(drivers.map((d) => [String(d._id), d]));
        const zones = new Map((await TaxiZone.find({ _id: { $in: drivers.map((d) => d.zoneId).filter(Boolean) } }).select('name').lean()).map((z) => [String(z._id), z.name]));
        const q = String(search || '').trim().toLowerCase().slice(0, 60);
        const rows = debts.filter((d) => byId.has(d.driverId)).map((d) => {
            const dr = byId.get(d.driverId);
            return { _id: d.driverId, id: d.driverId, name: dr.name || 'Unknown', mobile: phoneMasked ? maskPhone(dr.phone) : (dr.phone || ''), email: dr.email || '', approve: Boolean(dr.approve), transport_type: dr.registerFor || 'taxi', service_location_name: zones.get(String(dr.zoneId)) || '', balance: d.balance, outstanding: -d.balance };
        }).filter((r) => !q || `${r.name} ${r.email} ${r.mobile}`.toLowerCase().includes(q));
        const total = rows.length;
        return { results: rows.slice(b.skip, b.skip + b.limit), total, summary: { total_outstanding: Math.round(rows.reduce((s, r) => s + r.outstanding, 0) * 100) / 100 }, ...b };
    };

    // ------------------------------------------------------------------------------------ payments and refunds
    const paymentView = (p, { ride = null, user = null } = {}) => {
        const refunded = (p.refunds || []).filter((r) => r.status !== 'failed').reduce((s, r) => s + r.amountPaise, 0);
        return {
            _id: String(p._id), id: String(p._id), purpose: p.purpose, via: p.via, status: p.status, amount: fromPaise(p.amountPaise), fare: fromPaise(p.farePaise), tip: fromPaise(p.tipPaise),
            refunded: fromPaise(refunded), refundable: p.status === 'paid' ? fromPaise(p.amountPaise - refunded) : 0, rideId: p.rideId ? String(p.rideId) : null, requestId: ride?.request_id || '',
            userName: user?.name || '', userPhone: user?.phone || '', createdAt: p.createdAt, paidAt: p.paidAt, verifiedBy: p.verifiedBy || '',
            razorpayPaymentId: p.razorpayPaymentId ? `${'*'.repeat(6)}${String(p.razorpayPaymentId).slice(-6)}` : '',
            refunds: (p.refunds || []).map((r) => ({ amount: fromPaise(r.amountPaise), status: r.status, reason: r.reason, at: r.at })),
        };
    };

    /** The passengers' payments (read only), filterable and bounded. Phones are masked unless the admin may read passengers. */
    const payments = async ({ page = 1, limit = 20, status = '', via = '', purpose = '', from = '', to = '', rideId = '', userId = '', search = '', phoneMasked = false } = {}) => {
        const b = bounds(page, limit);
        const f = { purpose: { $in: ['ride', 'tip'] } };
        if (['created', 'paid', 'failed'].includes(status)) f.status = status;
        if (['razorpay', 'wallet'].includes(via)) f.via = via;
        if (['ride', 'tip'].includes(purpose)) f.purpose = purpose;
        if (isId(rideId)) f.rideId = oid(rideId);
        if (isId(userId)) f.userId = oid(userId);
        const range = rangeOf({ from, to });
        if (Object.keys(range).length) f.createdAt = range;
        const q = String(search || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            const [rides, users] = await Promise.all([TaxiRide.find({ request_id: rx }).select('_id').limit(200).lean(), Customer.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(200).lean()]);
            f.$or = [{ rideId: { $in: rides.map((r) => r._id) } }, { userId: { $in: users.map((u) => u._id) } }];
        }
        const [rows, total] = await Promise.all([TaxiPayment.find(f).sort({ createdAt: -1, _id: -1 }).skip(b.skip).limit(b.limit).lean(), TaxiPayment.countDocuments(f)]);
        const [rides, users] = await Promise.all([
            TaxiRide.find({ _id: { $in: rows.map((r) => r.rideId).filter(Boolean) } }).select('request_id').lean(),
            Customer.find({ _id: { $in: rows.map((r) => r.userId).filter(Boolean) } }).select('name phone').lean(),
        ]);
        const rm = new Map(rides.map((r) => [String(r._id), r])); const um = new Map(users.map((u) => [String(u._id), u]));
        return {
            results: rows.map((p) => { const u = um.get(String(p.userId)); return paymentView(p, { ride: rm.get(String(p.rideId)), user: u ? { ...u, phone: phoneMasked ? maskPhone(u.phone) : u.phone } : null }); }),
            total, ...b,
        };
    };

    /** The payments of one ride and what has been refunded on each (3B's ride detail can show this). */
    const refundsOfRide = async (rideId) => {
        if (!isId(String(rideId))) throw ApiError.notFound('Ride not found');
        const rows = await TaxiPayment.find({ rideId: oid(rideId), purpose: { $in: ['ride', 'tip'] } }).sort({ createdAt: 1 }).lean();
        return rows.map((p) => paymentView(p));
    };

    /** The payment a refund for this ride should act on: the one that paid the final fare. */
    const rideRefundTarget = async (rideId) => {
        if (!isId(String(rideId))) throw ApiError.notFound('Ride not found');
        const ride = await TaxiRide.findById(rideId).select('payment paymentMethod paymentStatus request_id').lean();
        if (!ride) throw ApiError.notFound('Ride not found');
        const paymentId = ride.payment?.paymentId;
        if (!paymentId || !mongoose.Types.ObjectId.isValid(String(paymentId))) throw ApiError.conflict('This ride has no online payment to refund (it was paid in cash or is unpaid).');
        return { ride, paymentId: String(paymentId) };
    };

    // ------------------------------------------------------------------------------------ payout methods
    const methodView = (m) => ({ _id: String(m._id), id: String(m._id), name: m.name, fields: (m.fields || []).map((f) => ({ type: f.type, name: f.name, placeholder: f.placeholder, is_required: Boolean(f.is_required) })), active: m.active !== false, createdAt: m.createdAt, updatedAt: m.updatedAt });

    const listMethods = async ({ activeOnly = false, search = '' } = {}) => {
        const f = activeOnly ? { active: { $ne: false } } : {};
        const q = String(search || '').trim().slice(0, 60);
        if (q) f.name = new RegExp(escapeRegex(q), 'i');
        return (await TaxiPaymentMethod.find(f).sort({ name: 1 }).limit(200).lean()).map(methodView);
    };
    const sameName = (name, exceptId = null) => TaxiPaymentMethod.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, 'i'), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('_id').lean();
    const createMethod = async ({ name, fields, active = true }) => {
        if (await sameName(name)) throw ApiError.conflict('A payment method with this name already exists.');
        return methodView(await TaxiPaymentMethod.create({ name, fields, active }));
    };
    const updateMethod = async (id, patch) => {
        if (!isId(String(id))) throw ApiError.notFound('Payment method not found');
        if (patch.name && (await sameName(patch.name, oid(id)))) throw ApiError.conflict('A payment method with this name already exists.');
        const set = {};
        for (const k of ['name', 'fields', 'active']) if (patch[k] !== undefined) set[k] = patch[k];
        const m = await TaxiPaymentMethod.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
        if (!m) throw ApiError.notFound('Payment method not found');
        return methodView(m);
    };
    const deleteMethod = async (id) => {
        if (!isId(String(id))) throw ApiError.notFound('Payment method not found');
        const m = await TaxiPaymentMethod.findById(id).lean();
        if (!m) throw ApiError.notFound('Payment method not found');
        // Requests keep the method NAME they were made with; a method that still has waiting requests is switched off instead of removed.
        if (await TaxiWithdrawalRequest.exists({ payment_method: m.name, status: { $in: ['pending', 'approved'] } })) throw ApiError.conflict('Withdrawal requests are still waiting on this method. Turn it off instead.');
        await TaxiPaymentMethod.deleteOne({ _id: m._id });
        return { deleted: true };
    };

    /** The method a driver named (by id or name), if the admin defined one, and the details they must give for it. */
    const resolveMethod = async (nameOrId) => {
        const v = String(nameOrId || '').trim();
        if (!v) return null;
        const m = isId(v) ? await TaxiPaymentMethod.findById(v).lean() : await TaxiPaymentMethod.findOne({ name: new RegExp(`^${escapeRegex(v)}$`, 'i') }).lean();
        return m && m.active !== false ? m : null;
    };
    /** Required fields of the chosen method must be present; the result is the details to store (masked by the withdrawal service). */
    const checkDetails = (method, details) => {
        if (!method) return;
        const missing = (method.fields || []).filter((f) => f.is_required && !String(details?.[f.name] ?? '').trim()).map((f) => f.name);
        if (missing.length) throw ApiError.badRequest(`Please fill in: ${missing.join(', ')}`);
    };

    return { driverHistory, negativeBalance, payments, paymentView, refundsOfRide, rideRefundTarget, listMethods, createMethod, updateMethod, deleteMethod, resolveMethod, checkDetails, methodView, maskDetail };
};
