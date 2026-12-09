import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';
import { postEntries, fromPaise, toPaise } from '../../../../core/ledger/ledger.js';
import { Wallet, WalletTransaction, creditWallet } from '../../../../core/wallet/wallet.js';
import { PayoutRequest } from '../../../../core/wallet/payout.js';
import { settings as settingsResolver } from '../../../../core/settings/resolver.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { FoodDeliveryCommissionRule } from './pricingConfig.models.js';
import { FoodCashSettlement } from './cashSettlement.model.js';
import { FoodDeliveryInstruction, instructionView } from '../orders/deliveryInstruction.model.js';
import { FoodRestaurant } from '../restaurants/restaurant.model.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, rupeesToPaise, moneyInput } from './lib/kit.js';
import { listPayouts, decidePayout } from './lib/payouts.js';
import { tellAccount } from '../../../../core/notifications/accountNotice.js';
import { createDriverServices, SERVICES } from '../../../../core/riders/driverServices.js';
import { rewardRiderReferral } from '../rider/riderReferral.js';
import { DOC_KEYS, RIDER_DOCS, docLabel } from '../../../../core/riders/riderDocs.js';
import { privateLink } from '../../../../core/files/storage.js';
import { makeReferralCode } from '../../../../core/referrals/referralCode.js';

const mask = (v) => (v ? `${'•'.repeat(Math.max(0, String(v).length - 4))}${String(v).slice(-4)}` : v);
const ACTIVE = ['confirmed', 'preparing', 'ready_for_pickup', 'reached_pickup', 'picked_up', 'reached_drop'];
// Turning an application away: a reason for the whole application, or reasons for the specific photos that must be sent again (or both).
const rejectBody = z.object({
    reason: z.string().trim().max(500).default(''),
    docs: z.array(z.object({ key: z.enum(DOC_KEYS), reason: z.string().trim().min(3, 'Say what is wrong with this photo').max(300) })).max(DOC_KEYS.length).default([]),
}).refine((b) => b.reason.length >= 3 || b.docs.length > 0, { message: 'Give a reason, or pick the photos that must be sent again' });
const editBody = z.object({
    name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email().max(254).or(z.literal('')), address: z.string().trim().max(300), city: z.string().trim().max(80), state: z.string().trim().max(80),
    vehicleType: z.string().trim().max(30), vehicleBrand: z.string().trim().max(60), vehicleNumber: z.string().trim().max(20), isOnline: z.boolean(),
}).partial();
const bonusBody = z.object({ deliveryPartnerId: z.string().refine(isId, 'Invalid rider id'), amount: moneyInput, reference: z.string().trim().max(200).optional() });
const settlementBody = z.object({
    deliveryPartnerId: z.string().refine(isId, 'Invalid rider id'), amount: moneyInput, method: z.enum(['cash', 'upi', 'bank']).default('cash'), reference: z.string().trim().max(120).optional(),
});
const ruleBody = z.object({
    name: z.string().trim().max(80).optional(), minDistance: z.coerce.number().finite().min(0).max(1000), maxDistance: z.coerce.number().finite().min(0).max(1000).nullable().optional(),
    userDeliveryFee: z.coerce.number().finite().min(0).max(10000), commissionPerKm: z.coerce.number().finite().min(0).max(10000), basePayout: z.coerce.number().finite().min(0).max(10000),
    status: z.boolean().optional(),
});

/** Public shape of a rider: no push tokens; bank and ID numbers masked (the detail view shows them in full). */
const present = (p, { full = false } = {}) => {
    const o = { ...p, id: String(p._id) };
    delete o.fcmTokens;
    if (!full) {
        if (o.bank?.accountNumber) o.bank = { ...o.bank, accountNumber: mask(o.bank.accountNumber) };
        if (o.aadharNumber) o.aadharNumber = mask(o.aadharNumber);
    }
    return o;
};

/**
 * Delivery partners from the admin's side: join requests, approve/reject, edit, deactivate, wallets, withdrawals, cash
 * deposits, bonuses and the per-km pay table.
 *
 * Money rules: everything is integer paise in the ledger and the earnings wallets. A bonus or a cash deposit is entered in
 * rupees, turned into whole paise, applied through a keyed (replay-safe) wallet/ledger write, and protected against a
 * double click by the Idempotency-Key header or, without one, an identical request from the same admin within 10 seconds.
 * A withdrawal moves through core/wallet/payout (one conditional update per step), so approving twice pays once.
 */
export const createDeliveryAdminRouter = ({ Partner = FoodDeliveryPartner, Order = FoodOrder } = {}) => {
    const r = express.Router();
    const guarded = idempotency({ implicitWindowMs: 10_000 });
    const load = async (req, select = '-fcmTokens') => {
        const p = await Partner.findOne({ _id: oid(req.params.id, 'rider id'), deletedAt: null }).select(select).lean();
        if (!p) throw ApiError.notFound('Delivery partner not found');
        return p;
    };

    // --------------------------------------------------------------------------------------------- lists
    const listBy = (statusFilter) => asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 1000 });
        const filter = { deletedAt: null, ...statusFilter(req) };
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ name: search }, { phone: search }, { email: search }, { vehicleNumber: search }];
        const [rows, total] = await Promise.all([
            Partner.find(filter).select('-fcmTokens').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Partner.countDocuments(filter),
        ]);
        const list = rows.map((p) => present(p));
        ok(res, { deliveryPartners: list, requests: list, total, page, limit, meta: metaOf(total, page, limit), pagination: { ...metaOf(total, page, limit), pages: metaOf(total, page, limit).totalPages } });
    });
    r.get('/delivery/join-requests', need('delivery'), listBy((req) => ({ status: ['pending', 'rejected'].includes(qs(req.query, 'status', 12)) ? qs(req.query, 'status', 12) : 'pending' })));
    r.get('/delivery/partners', need('delivery'), listBy((req) => {
        const s = qs(req.query, 'status', 12);
        return { status: ['approved', 'deactivated', 'pending', 'rejected'].includes(s) ? s : { $in: ['approved', 'deactivated'] } };
    }));

    // --------------------------------------------------------------------------------------------- wallets
    r.get('/delivery/wallets', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { deletedAt: null, status: { $in: ['approved', 'deactivated'] } };
        const search = searchRe(qs(req.query, 'search'));
        if (search) filter.$or = [{ name: search }, { phone: search }];
        const [partners, total] = await Promise.all([Partner.find(filter).select('name phone cashInHand status').sort({ name: 1 }).skip(skip).limit(limit).lean(), Partner.countDocuments(filter)]);
        const ids = partners.map((p) => p._id);
        const [wallets, earned, bonus, withdrawn] = await Promise.all([
            Wallet.find({ ownerType: 'DELIVERY_PARTNER', ownerId: { $in: ids } }).lean(),
            WalletTransaction.aggregate([{ $match: { ownerType: 'DELIVERY_PARTNER', ownerId: { $in: ids }, type: 'credit' } }, { $group: { _id: '$ownerId', total: { $sum: '$amountPaise' } } }]),
            WalletTransaction.aggregate([{ $match: { ownerType: 'DELIVERY_PARTNER', ownerId: { $in: ids }, type: 'credit', reason: /^Admin bonus/ } }, { $group: { _id: '$ownerId', total: { $sum: '$amountPaise' } } }]),
            PayoutRequest.aggregate([{ $match: { ownerType: 'DELIVERY_PARTNER', ownerId: { $in: ids }, status: 'processed' } }, { $group: { _id: '$ownerId', total: { $sum: '$amountPaise' } } }]),
        ]);
        const by = (rows) => new Map(rows.map((x) => [String(x._id), x]));
        const w = new Map(wallets.map((x) => [String(x.ownerId), x])); const e = by(earned); const b = by(bonus); const wd = by(withdrawn);
        // The platform-wide cash ceiling (Master setting finance.cashLimit; 0 means no ceiling). A per-rider override is not applied here.
        const cashLimit = Number((await settingsResolver.get('finance.cashLimit', { vertical: 'food' }).catch(() => ({ value: 0 }))).value) || 0;
        const out = partners.map((p) => ({
            _id: p._id, id: String(p._id), deliveryId: p._id, deliveryIdString: String(p._id).slice(-8).toUpperCase(), deliveryName: p.name, name: p.name, phone: p.phone, status: p.status,
            pocketBalance: fromPaise(w.get(String(p._id))?.balancePaise ?? 0), cashCollected: p.cashInHand || 0, cashInHand: p.cashInHand || 0,
            totalEarning: fromPaise(e.get(String(p._id))?.total ?? 0), bonus: fromPaise(b.get(String(p._id))?.total ?? 0), totalWithdrawn: fromPaise(wd.get(String(p._id))?.total ?? 0),
            remainingCashLimit: cashLimit > 0 ? Math.max(0, Math.round((cashLimit - (p.cashInHand || 0)) * 100) / 100) : 0, availableCashLimit: cashLimit > 0 ? Math.max(0, Math.round((cashLimit - (p.cashInHand || 0)) * 100) / 100) : 0, cashLimit,
        }));
        ok(res, { wallets: out, pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } });
    }));

    // --------------------------------------------------------------------------------------------- single rider + decisions

    const decide = async (req, res, to, extra = {}) => {
        const cur = await load(req, 'status');
        if (cur.status === to) return ok(res, { delivery: present(cur), changed: false }, `Delivery partner already ${to}`);
        const set = to === 'approved' ? { status: 'approved', approvedAt: new Date(), rejectedAt: null, rejectionReason: '', rejectedDocs: [] } : { status: 'rejected', rejectedAt: new Date(), rejectionReason: extra.reason || (extra.docs || []).map((d) => `${docLabel(d.key)}: ${d.reason}`).join('; '), rejectedDocs: extra.docs || [] };
        const p = await Partner.findOneAndUpdate({ _id: cur._id, status: { $ne: to }, deletedAt: null }, { $set: set }, { new: true }).select('-fcmTokens').lean();
        if (!p) return ok(res, { delivery: present(cur), changed: false }, `Delivery partner already ${to}`);
        await recordAudit(req, `delivery.${to === 'approved' ? 'approve' : 'reject'}`, { entity: 'delivery_partner', entityId: cur._id, before: { status: cur.status }, after: { status: to, reason: extra.reason, docs: (extra.docs || []).map((d) => d.key) } });
        // The rider who referred this one is paid on approval (once per account; never fails the approval).
        await tellAccount('DELIVERY_PARTNER', cur._id, to === 'approved'
            ? { title: 'You are approved', message: 'Your delivery partner account is approved. Go online to start taking orders.', link: '/delivery', kind: 'rider_approved', key: 'approved' }
            : { title: 'Your application was not approved', message: p.rejectionReason ? `Reason: ${p.rejectionReason}. Open the app to fix it and send it again.` : 'Open the app to see what to fix and send it again.', link: '/delivery', kind: 'rider_rejected', key: `rejected:${Date.now()}` });
        const referral = to === 'approved' ? await rewardRiderReferral(cur._id) : undefined;
        return ok(res, { delivery: present(p), changed: true, ...(referral ? { referral } : {}) }, `Delivery partner ${to}`);
    };
    r.patch('/delivery/:id/approve', need('delivery', 'write'), asyncHandler((req, res) => decide(req, res, 'approved')));
    r.patch('/delivery/:id/reject', need('delivery', 'write'), asyncHandler((req, res) => decide(req, res, 'rejected', parse(rejectBody, req.body))));
    // Services (Food, QC, Rides, Parcel): which ones this driver is on, and adding / removing one. The driver's phone ties the accounts together.
    const driverServices = createDriverServices({ makeCode: () => makeReferralCode('DP') });
    const serviceBody = z.object({ service: z.enum(SERVICES), vehicleTypeId: z.string().trim().regex(/^[a-f\d]{24}$/i).optional(), serviceLocationId: z.string().trim().regex(/^[a-f\d]{24}$/i).optional() }).strip();
    r.get('/delivery/:id/services', need('delivery'), asyncHandler(async (req, res) => ok(res, { services: await driverServices.getServices((await load(req, 'phone')).phone) })));
    r.post('/delivery/:id/services', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(serviceBody, req.body);
        const out = await driverServices.addService((await load(req, 'phone')).phone, b.service, { vehicleTypeId: b.vehicleTypeId, serviceLocationId: b.serviceLocationId }, req.admin?._id);
        if (out.changed) await recordAudit(req, 'delivery.service_add', { entity: 'delivery_partner', entityId: req.params.id, meta: { service: b.service } });
        ok(res, { services: out.services, changed: out.changed }, out.changed ? 'Service added' : 'Already on this service');
    }));
    r.delete('/delivery/:id/services/:service', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const service = parse(serviceBody.shape.service, req.params.service);
        const out = await driverServices.removeService((await load(req, 'phone')).phone, service);
        if (out.changed) await recordAudit(req, 'delivery.service_remove', { entity: 'delivery_partner', entityId: req.params.id, meta: { service } });
        ok(res, { services: out.services, changed: out.changed }, out.changed ? 'Service removed' : 'Not on this service');
    }));
    r.patch('/delivery/:id/capabilities', need('delivery', 'write'), asyncHandler(async (req, res) => {
        await load(req);
        // Food is the only service in this backend so far; accepted so the panel's form does not fail, but nothing else is stored.
        ok(res, { serviceCapabilities: ['delivery'] }, 'Saved');
    }));

    r.patch('/delivery/partners/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(editBody, req.body);
        const cur = await load(req);
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const p = await Partner.findByIdAndUpdate(cur._id, { $set: b }, { new: true, runValidators: true }).select('-fcmTokens').lean();
        await recordAudit(req, 'delivery.update', { entity: 'delivery_partner', entityId: cur._id, after: b });
        ok(res, { delivery: present(p) }, 'Delivery partner updated');
    }));

    r.delete('/delivery/partners/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const cur = await load(req);
        const [wallet, active] = await Promise.all([Wallet.findOne({ ownerType: 'DELIVERY_PARTNER', ownerId: cur._id }).lean(), Order.countDocuments({ 'dispatch.deliveryPartnerId': cur._id, orderStatus: { $in: ACTIVE } })]);
        if (active) throw ApiError.conflict('This rider has a delivery in progress. Wait until it finishes.', { code: 'RIDER_ACTIVE' });
        const owes = { walletPaise: wallet?.balancePaise ?? 0, cashInHand: cur.cashInHand || 0 };
        if ((owes.walletPaise > 0 || owes.cashInHand > 0) && qs(req.query, 'force', 3) !== '1') {
            throw ApiError.conflict('Money is on this rider\'s account. Settle it first, or confirm to remove anyway.', { code: 'RIDER_HAS_MONEY', details: { walletBalance: fromPaise(owes.walletPaise), cashInHand: owes.cashInHand } });
        }
        // Removed from every list and from login, but kept: orders, wallet and ledger rows still point at them.
        await Partner.updateOne({ _id: cur._id }, { $set: { deletedAt: new Date(), status: 'deactivated', isOnline: false } });
        await recordAudit(req, 'delivery.delete', { entity: 'delivery_partner', entityId: cur._id, before: { status: cur.status }, meta: owes });
        await tellAccount('DELIVERY_PARTNER', cur._id, { title: 'Account removed', message: 'Your delivery partner account was removed by the admin. Contact support if this is a mistake.', kind: 'rider_removed', key: 'removed' });
        ok(res, null, 'Delivery partner removed');
    }));

    // --------------------------------------------------------------------------------------------- withdrawals
    r.get('/delivery/withdrawals', need('wallet'), listPayouts('DELIVERY_PARTNER', Partner, 'name'));
    r.patch('/delivery/withdrawals/:id', need('wallet', 'write'), decidePayout('delivery', 'DELIVERY_PARTNER'));

    // --------------------------------------------------------------------------------------------- bonus (platform pays a rider)
    r.post('/delivery/bonus', need('wallet', 'write'), guarded, asyncHandler(async (req, res) => {
        const b = parse(bonusBody, req.body);
        const paise = rupeesToPaise(b.amount, { max: 1_000_000 });
        const pid = oid(b.deliveryPartnerId, 'rider id');
        const p = await Partner.findOne({ _id: pid, status: 'approved', deletedAt: null }).select('name').lean();
        if (!p) throw ApiError.badRequest('Bonuses can only be given to approved riders');
        const bonusId = new mongoose.Types.ObjectId();
        const key = `bonus:${bonusId}`;
        await creditWallet('DELIVERY_PARTNER', pid, paise, { key, reason: `Admin bonus${b.reference ? `: ${b.reference}` : ''}` });
        await postEntries(key, 'rider.bonus', [{ account: 'platform', accountId: null, direction: 'debit', amountPaise: paise }, { account: 'rider', accountId: pid, direction: 'credit', amountPaise: paise }], { meta: { by: req.admin.id, reference: b.reference || '' } });
        await recordAudit(req, 'delivery.bonus', { entity: 'delivery_partner', entityId: pid, meta: { amountPaise: paise, reference: b.reference || '', key } });
        ok(res, { bonus: { id: String(bonusId), deliveryPartnerId: pid, amount: fromPaise(paise), amountPaise: paise } }, 'Bonus added', 201);
    }));
    r.get('/delivery/bonus-transactions', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { ownerType: 'DELIVERY_PARTNER', type: 'credit', reason: /^Admin bonus/ };
        const [rows, total] = await Promise.all([WalletTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), WalletTransaction.countDocuments(filter)]);
        const ps = await Partner.find({ _id: { $in: rows.map((x) => x.ownerId) } }).select('name phone').lean();
        const by = new Map(ps.map((x) => [String(x._id), x]));
        ok(res, { transactions: rows.map((x) => ({ id: String(x._id), _id: x._id, deliveryPartnerId: x.ownerId, deliveryName: by.get(String(x.ownerId))?.name || '', amount: fromPaise(x.amountPaise), reference: x.reason.replace(/^Admin bonus:?\s*/, ''), createdAt: x.createdAt })), total, page, limit, meta: metaOf(total, page, limit) });
    }));

    r.get('/delivery/earnings', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 50, max: 200 });
        const filter = { orderStatus: 'delivered', 'dispatch.deliveryPartnerId': { $ne: null } };
        const rider = qs(req.query, 'deliveryPartnerId', 24);
        if (isId(rider)) filter['dispatch.deliveryPartnerId'] = new mongoose.Types.ObjectId(rider);
        const from = qs(req.query, 'fromDate', 10); const to = qs(req.query, 'toDate', 10);
        const day = (v, end) => { const d = new Date(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}Z`); return Number.isNaN(d.getTime()) ? null : d; };
        const range = {};
        if (from && day(from)) range.$gte = day(from);
        if (to && day(to, true)) range.$lte = day(to, true);
        if (Object.keys(range).length) filter.createdAt = range;
        const search = searchRe(qs(req.query, 'search'));
        if (search) {
            const [riders, rests] = await Promise.all([
                Partner.find({ $or: [{ name: search }, { phone: search }] }).select('_id').limit(200).lean(),
                FoodRestaurant.find({ restaurantName: search }).select('_id').limit(200).lean(),
            ]);
            filter.$or = [{ order_id: search }, { 'dispatch.deliveryPartnerId': { $in: riders.map((x) => x._id) } }, { restaurantId: { $in: rests.map((x) => x._id) } }];
        }
        const [rows, total, sums] = await Promise.all([
            Order.find(filter).select('order_id restaurantId riderTotalPayout riderBasePay riderSurgePay riderIncentivePay pricing.total pricing.deliveryFee orderStatus createdAt dispatch.deliveryPartnerId deliveryState.deliveredAt').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Order.countDocuments(filter),
            Order.aggregate([{ $match: filter }, { $group: { _id: '$dispatch.deliveryPartnerId', n: { $sum: 1 }, earned: { $sum: '$riderTotalPayout' } } }]),
        ]);
        const [riders, rests] = await Promise.all([
            Partner.find({ _id: { $in: rows.map((o) => o.dispatch.deliveryPartnerId) } }).select('name phone').lean(),
            FoodRestaurant.find({ _id: { $in: rows.map((o) => o.restaurantId).filter(Boolean) } }).select('restaurantName').lean(),
        ]);
        const rider_ = new Map(riders.map((x) => [String(x._id), x])); const rest_ = new Map(rests.map((x) => [String(x._id), x]));
        const totalEarnings = sums.reduce((a, x) => a + (x.earned || 0), 0);
        ok(res, {
            earnings: rows.map((o) => ({
                _id: o._id, id: String(o._id), orderId: o.order_id, deliveryPartnerId: o.dispatch.deliveryPartnerId,
                deliveryPartnerName: rider_.get(String(o.dispatch.deliveryPartnerId))?.name || '', deliveryPartnerPhone: rider_.get(String(o.dispatch.deliveryPartnerId))?.phone || '',
                restaurantName: rest_.get(String(o.restaurantId))?.restaurantName || '',
                amount: o.riderTotalPayout || 0, total: o.riderTotalPayout || 0, base: o.riderBasePay, surge: o.riderSurgePay, incentive: o.riderIncentivePay,
                orderTotal: o.pricing?.total || 0, deliveryFee: o.pricing?.deliveryFee || 0, orderStatus: o.orderStatus,
                deliveredAt: o.deliveryState?.deliveredAt || null, createdAt: o.createdAt,
            })),
            summary: { totalDeliveryPartners: sums.length, totalEarnings: Math.round(totalEarnings * 100) / 100, totalOrders: total },
            total, page, limit, meta: metaOf(total, page, limit), pagination: { total, page, limit, pages: metaOf(total, page, limit).totalPages },
        });
    }));

    // --------------------------------------------------------------------------------------------- cash deposits
    r.get('/delivery/cash-limit-settlements', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 20, max: 200 });
        const filter = {};
        const search = qs(req.query, 'search');
        if (search) filter.deliveryPartnerId = { $in: (await Partner.find({ $or: [{ name: searchRe(search) }, { phone: searchRe(search) }] }).select('_id').limit(500).lean()).map((x) => x._id) };
        const [rows, total] = await Promise.all([FoodCashSettlement.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), FoodCashSettlement.countDocuments(filter)]);
        const ps = await Partner.find({ _id: { $in: rows.map((x) => x.deliveryPartnerId) } }).select('name phone').lean();
        const by = new Map(ps.map((x) => [String(x._id), x]));
        ok(res, { transactions: rows.map((x) => ({ _id: x._id, id: String(x._id), deliveryId: x.deliveryPartnerId, deliveryName: by.get(String(x.deliveryPartnerId))?.name || '', deliveryIdString: String(x.deliveryPartnerId).slice(-8).toUpperCase(), amount: fromPaise(x.amountPaise), amountPaise: x.amountPaise, method: x.method, status: 'Completed', razorpayPaymentId: x.reference || '', createdAt: x.createdAt })), pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) } });
    }));

    r.post('/delivery/cash-limit-settlements', need('wallet', 'write'), guarded, asyncHandler(async (req, res) => {
        const b = parse(settlementBody, req.body);
        const paise = rupeesToPaise(b.amount, { max: 10_000_000 });
        const pid = oid(b.deliveryPartnerId, 'rider id');
        const p = await Partner.findOne({ _id: pid, deletedAt: null }).select('cashInHand').lean();
        if (!p) throw ApiError.notFound('Delivery partner not found');
        const rupees = fromPaise(paise);
        if (toPaise(p.cashInHand) < paise) throw ApiError.badRequest(`The rider holds only ${p.cashInHand} in cash`, { code: 'MORE_THAN_CASH_IN_HAND' });
        const id = new mongoose.Types.ObjectId();
        // Take the cash off the rider with a conditional update, so two deposits cannot drive it below zero.
        const taken = await Partner.updateOne({ _id: pid, cashInHand: { $gte: rupees } }, { $inc: { cashInHand: -rupees } });
        if (!taken.modifiedCount) throw ApiError.conflict('The rider\'s cash changed. Reload and try again.', { code: 'CONFLICT' });
        try {
            await FoodCashSettlement.create({ _id: id, deliveryPartnerId: pid, amountPaise: paise, method: b.method, reference: b.reference || '', recordedBy: req.admin.id });
            await postEntries(`cashdeposit:${id}`, 'rider.cash_deposit', [{ account: 'bank', accountId: null, direction: 'debit', amountPaise: paise }, { account: 'cod_cash', accountId: pid, direction: 'credit', amountPaise: paise }], { meta: { by: req.admin.id, method: b.method } });
        } catch (err) {
            await Partner.updateOne({ _id: pid }, { $inc: { cashInHand: rupees } }); // undo: nothing was recorded
            await FoodCashSettlement.deleteOne({ _id: id });
            throw err;
        }
        await recordAudit(req, 'delivery.cash_deposit', { entity: 'delivery_partner', entityId: pid, meta: { amountPaise: paise, method: b.method, reference: b.reference || '', settlementId: id } });
        ok(res, { settlement: { id: String(id), amount: rupees, amountPaise: paise, cashInHand: Math.max(0, Math.round((p.cashInHand - rupees) * 100) / 100) } }, 'Cash deposit recorded', 201);
    }));

    // --------------------------------------------------------------------------------------------- pay table (distance bands)
    const ruleView = (x) => ({ ...x, id: String(x._id) });
    r.get('/delivery/commission-rules', need('fee_settings'), asyncHandler(async (req, res) => {
        const st = qs(req.query, 'status', 6);
        const filter = st === 'true' || st === 'false' ? { status: st === 'true' } : {};
        ok(res, { rules: (await FoodDeliveryCommissionRule.find(filter).sort({ minDistance: 1 }).limit(500).lean()).map(ruleView) });
    }));
    const checkBand = async (b, exceptId = null) => {
        if (b.maxDistance !== null && b.maxDistance !== undefined && b.maxDistance <= b.minDistance) throw ApiError.badRequest('"To" distance must be greater than "from"');
        const others = await FoodDeliveryCommissionRule.find({ status: true, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
        const hi = (v) => (v === null || v === undefined ? Infinity : v);
        for (const o of others) if (b.minDistance < hi(o.maxDistance) && o.minDistance < hi(b.maxDistance)) throw ApiError.conflict(`This band overlaps "${o.name || `${o.minDistance}-${o.maxDistance ?? 'up'} km`}"`);
    };
    r.post('/delivery/commission-rules', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(ruleBody, req.body);
        if (b.status !== false) await checkBand(b);
        const rule = await FoodDeliveryCommissionRule.create(b);
        await recordAudit(req, 'pricing.rule_create', { entity: 'delivery_rule', entityId: rule._id, after: b });
        ok(res, { rule: ruleView(rule.toObject()) }, 'Rule created', 201);
    }));
    r.patch('/delivery/commission-rules/:id/status', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const { status } = parse(z.object({ status: z.boolean() }), req.body);
        const id = oid(req.params.id, 'rule id');
        const cur = await FoodDeliveryCommissionRule.findById(id).lean();
        if (!cur) throw ApiError.notFound('Rule not found');
        if (status && !cur.status) await checkBand(cur, id);
        const rule = await FoodDeliveryCommissionRule.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean();
        await recordAudit(req, 'pricing.rule_status', { entity: 'delivery_rule', entityId: id, before: { status: cur.status }, after: { status } });
        ok(res, { rule: ruleView(rule) }, 'Updated');
    }));
    r.patch('/delivery/commission-rules/:id', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'rule id');
        const cur = await FoodDeliveryCommissionRule.findById(id).lean();
        if (!cur) throw ApiError.notFound('Rule not found');
        const b = parse(ruleBody.partial(), req.body);
        const merged = { ...cur, ...b };
        if (merged.status !== false) await checkBand(merged, id);
        const rule = await FoodDeliveryCommissionRule.findByIdAndUpdate(id, { $set: b }, { new: true, runValidators: true }).lean();
        await recordAudit(req, 'pricing.rule_update', { entity: 'delivery_rule', entityId: id, before: cur, after: b });
        ok(res, { rule: ruleView(rule) }, 'Rule updated');
    }));
    r.delete('/delivery/commission-rules/:id', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const rule = await FoodDeliveryCommissionRule.findByIdAndDelete(oid(req.params.id, 'rule id')).lean();
        if (!rule) throw ApiError.notFound('Rule not found');
        await recordAudit(req, 'pricing.rule_delete', { entity: 'delivery_rule', entityId: rule._id, before: rule });
        ok(res, null, 'Rule deleted');
    }));

    // Last, so a fixed path such as /delivery/withdrawals is never read as an id.
    r.get('/delivery/:id', need('delivery'), asyncHandler(async (req, res) => {
        const p = await load(req);
        const [wallet, activeOrders] = await Promise.all([Wallet.findOne({ ownerType: 'DELIVERY_PARTNER', ownerId: p._id }).lean(), Order.countDocuments({ 'dispatch.deliveryPartnerId': p._id, orderStatus: { $in: ACTIVE } })]);
        // Every photo as a link the reviewer can open (private ones are short-lived signed links), keyed by the name used when turning one away.
        const docLinks = Object.fromEntries(RIDER_DOCS.map((d) => [d.key, p[d.key] ? (d.visibility === 'public' ? p[d.key] : privateLink(p[d.key])) : null]));
        const documents = {
            aadhar: { number: p.aadharNumber || '', document: docLinks.aadharPhoto },
            drivingLicense: { number: p.drivingLicenseNumber || '', expiryDate: p.drivingLicenseExpiry || null, document: docLinks.drivingLicensePhoto },
            vehicleRC: { number: p.vehicleNumber || '', document: docLinks.rcPhoto },
            bankDetails: { accountHolderName: p.bank?.accountHolderName || '', accountNumber: p.bank?.accountNumber || '', ifscCode: p.bank?.ifscCode || '', bankName: p.bank?.bankName || '', upiId: p.bank?.upiId || '' },
        };
        ok(res, { delivery: { ...present(p, { full: true }), docLinks, documents, walletBalance: fromPaise(wallet?.balancePaise ?? 0), activeOrders } });
    }));

    // --------------------------------------------------------------------------------------------- checkout instruction chips
    const instructionBody = z.object({
        label: z.string().trim().min(1, 'Label is required').max(80),
        isActive: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(100000).optional(),
    });
    const sameLabel = (label, exceptId) => FoodDeliveryInstruction.exists({ label: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
    r.get('/delivery-instructions', need('delivery'), asyncHandler(async (_req, res) => {
        ok(res, (await FoodDeliveryInstruction.find({}).sort({ sortOrder: 1, createdAt: 1 }).limit(200).lean()).map(instructionView));
    }));
    r.post('/delivery-instructions', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(instructionBody, req.body);
        if (await sameLabel(b.label)) throw ApiError.conflict('This instruction is already in the list');
        const doc = await FoodDeliveryInstruction.create({ label: b.label, isActive: b.isActive !== false, sortOrder: b.sortOrder ?? (await FoodDeliveryInstruction.countDocuments({})) });
        await recordAudit(req, 'delivery_instruction.create', { entity: 'delivery_instruction', entityId: doc._id, after: { label: doc.label } });
        ok(res, instructionView(doc.toObject()), 'Created', 201);
    }));
    r.patch('/delivery-instructions/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(instructionBody.partial(), req.body);
        const iid = oid(req.params.id, 'instruction id');
        if (b.label && (await sameLabel(b.label, iid))) throw ApiError.conflict('This instruction is already in the list');
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const doc = await FoodDeliveryInstruction.findByIdAndUpdate(iid, { $set: b }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Instruction not found');
        await recordAudit(req, 'delivery_instruction.update', { entity: 'delivery_instruction', entityId: iid, after: b });
        ok(res, instructionView(doc), 'Saved');
    }));
    r.delete('/delivery-instructions/:id', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const iid = oid(req.params.id, 'instruction id');
        const doc = await FoodDeliveryInstruction.findByIdAndDelete(iid).lean();
        if (!doc) throw ApiError.notFound('Instruction not found');
        await recordAudit(req, 'delivery_instruction.delete', { entity: 'delivery_instruction', entityId: iid, before: { label: doc.label } });
        ok(res, { deleted: true }, 'Deleted');
    }));

    return r;
};
