import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { Customer } from '../../../../core/customers/customer.model.js';
import { credit } from '../../../../core/wallet/customerWallet.js';
import { LedgerEntry, postEntries, fromPaise } from '../../../../core/ledger/ledger.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { uploadLimits } from '../../../../core/files/files.module.js';
import { FoodOrder } from '../../../../engines/commerce/orders/order.model.js';
import { FoodDeliveryPartner } from '../delivery/deliveryPartner.model.js';
import { images as defaultImages } from '../partner/images.js';
import { PHONE, PAN } from '../partner/partner.validators.js';
import { FoodCashbackSettings, FoodWalletBonus, FoodPageMeta, PAGE_META_KEYS } from './adminPages.models.js';
import { readConfig, writeConfig } from './adminConfig.model.js';
import { CHANNEL_BY_KEY, TEMPLATE_BY_STATUS, channelsView, templatesView, invalidateNotificationPrefs } from './notificationPrefs.js';
import { ok, parse, oid, isId, qs, pageOf, metaOf, searchRe, dateRange, moneyInput, rupeesToPaise } from './lib/kit.js';
import { makeReferralCode } from '../../../../core/referrals/referralCode.js';

/**
 * The admin pages that used to be screens only:
 *   /cashback-offers        Cashback page (promotions)            the offers that the delivery hook in cashback.js pays
 *   /wallet-bonuses         Wallet Bonus page (wallet)            extra money on a top-up, paid in walletBonus.js
 *   /wallet/add-fund        Add Fund page (wallet)                admin gift into a customer wallet, keyed, ledgered
 *   /reports/expense        Expense Report (reports)              what the platform paid for: coupons, free delivery, cashback, gifts, bonuses
 *   /page-meta              Page Meta Data (cms)                  SEO words per public page (public read: /v1/food/page-meta/:key)
 *   /notification-channels  Notification Channels (settings)      which pushes are sent
 *   /push-templates         Firebase Notification page (settings) the customer's order-status words
 *   POST /delivery/partners Add Deliveryman (delivery)            an admin-entered rider
 * Every write is audited.
 */
const text = (max) => z.string().trim().max(max);
const optDate = z.union([z.string().trim(), z.null()]).optional().transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid date' }); return z.NEVER; }
    return d;
});
const typeIn = z.string().trim().toLowerCase().transform((v) => (['flat', 'amount', 'fixed'].includes(v) || v.startsWith('amount') ? 'flat' : 'percentage'));
const boolIn = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((v) => v === true || v === 'true');
const endOfDay = (d) => { if (!d) return d; const x = new Date(d); if (x.getUTCHours() === 0 && x.getUTCMinutes() === 0) x.setUTCHours(23, 59, 59, 999); return x; };

const checkWindow = (start, end) => { if (start && end && end < start) throw ApiError.badRequest('The end date is before the start date'); };
const checkPercent = (type, value) => { if (type === 'percentage' && value > 100) throw ApiError.badRequest('A percentage cannot be more than 100'); };

export const ADD_FUND_MAX_RUPEES = 10_000;

export const createAdminPagesRouter = ({ images = defaultImages } = {}) => {
    const r = express.Router();

    // ===================================================================================================== cashback offers
    const cashbackBody = z.object({
        title: text(120).min(2, 'Give the offer a title'), cashbackType: typeIn.default('percentage'), cashbackValue: moneyInput.refine((n) => n > 0, 'Enter the cashback amount'),
        minOrderValue: moneyInput.default(0), maxCashback: moneyInput.default(0), firstOrderOnly: boolIn.default(false),
        perUserLimit: z.coerce.number().int().min(0).max(1000).default(0), startDate: optDate, endDate: optDate, isEnabled: boolIn.default(true),
    }).strip();
    const cashbackView = (c, stats = {}) => ({
        ...c, id: String(c._id), name: c.title, status: Boolean(c.isEnabled),
        awardedCount: stats.count || 0, awardedAmount: fromPaise(stats.paise || 0),
    });
    const cashbackStats = async (ids) => {
        if (!ids.length) return new Map();
        const rows = await LedgerEntry.aggregate([
            { $match: { kind: 'customer.cashback', account: 'customer', 'meta.offerId': { $in: ids.map(String) } } },
            { $group: { _id: '$meta.offerId', count: { $sum: 1 }, paise: { $sum: '$amountPaise' } } },
        ]);
        return new Map(rows.map((x) => [x._id, x]));
    };
    r.get('/cashback-offers', need('promotions'), asyncHandler(async (req, res) => {
        const f = { isActive: true };
        const s = searchRe(qs(req.query, 'search'));
        if (s) f.title = s;
        const type = qs(req.query, 'cashbackType', 20).toLowerCase();
        if (type === 'percentage') f.cashbackType = 'percentage'; else if (['flat', 'amount'].includes(type)) f.cashbackType = 'flat';
        const rows = await FoodCashbackSettings.find(f).sort({ createdAt: -1 }).limit(200).lean();
        const stats = await cashbackStats(rows.map((x) => x._id));
        ok(res, { offers: rows.map((x) => cashbackView(x, stats.get(String(x._id)))) });
    }));
    r.post('/cashback-offers', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const b = parse(cashbackBody, req.body);
        b.endDate = endOfDay(b.endDate);
        checkWindow(b.startDate, b.endDate); checkPercent(b.cashbackType, b.cashbackValue);
        const doc = await FoodCashbackSettings.create({ ...b, startDate: b.startDate ?? null, endDate: b.endDate ?? null, createdBy: req.admin.id });
        await recordAudit(req, 'cashback.create', { entity: 'cashback', entityId: doc._id, after: b });
        ok(res, { offer: cashbackView(doc.toObject()) }, 'Cashback offer created', 201);
    }));
    r.patch('/cashback-offers/:id', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'offer id');
        const b = parse(cashbackBody.partial(), req.body);
        if (b.endDate) b.endDate = endOfDay(b.endDate);
        const cur = await FoodCashbackSettings.findOne({ _id: id, isActive: true }).lean();
        if (!cur) throw ApiError.notFound('Cashback offer not found');
        const next = { ...cur, ...b };
        checkWindow(next.startDate, next.endDate); checkPercent(next.cashbackType, next.cashbackValue);
        const doc = await FoodCashbackSettings.findOneAndUpdate({ _id: id, isActive: true }, { $set: b }, { new: true }).lean();
        await recordAudit(req, 'cashback.update', { entity: 'cashback', entityId: id, before: cur, after: b });
        ok(res, { offer: cashbackView(doc) }, 'Cashback offer updated');
    }));
    r.patch('/cashback-offers/:id/status', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'offer id');
        const { isEnabled } = parse(z.object({ isEnabled: boolIn }), req.body);
        const doc = await FoodCashbackSettings.findOneAndUpdate({ _id: id, isActive: true }, { $set: { isEnabled } }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Cashback offer not found');
        await recordAudit(req, 'cashback.status', { entity: 'cashback', entityId: id, after: { isEnabled } });
        ok(res, { offer: cashbackView(doc) }, isEnabled ? 'Cashback offer switched on' : 'Cashback offer switched off');
    }));
    r.delete('/cashback-offers/:id', need('promotions', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'offer id');
        // Kept (switched off) so a past credit still names its offer.
        const doc = await FoodCashbackSettings.findOneAndUpdate({ _id: id, isActive: true }, { $set: { isActive: false, isEnabled: false } }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Cashback offer not found');
        await recordAudit(req, 'cashback.delete', { entity: 'cashback', entityId: id });
        ok(res, null, 'Cashback offer deleted');
    }));

    // ===================================================================================================== wallet bonuses
    const bonusBody = z.object({
        bonusTitle: text(120).min(2, 'Give the bonus a title'), shortDescription: text(300).default(''), bonusType: typeIn.default('percentage'),
        bonusAmount: moneyInput.refine((n) => n > 0, 'Enter the bonus amount'), minAddMoney: moneyInput.default(0), maxBonus: moneyInput.default(0),
        startDate: optDate, expireDate: optDate, isEnabled: boolIn.default(true),
    }).strip();
    const bonusView = (b) => ({ ...b, id: String(b._id), status: Boolean(b.isEnabled) });
    r.get('/wallet-bonuses', need('wallet'), asyncHandler(async (req, res) => {
        const f = { isActive: true };
        const s = searchRe(qs(req.query, 'search'));
        if (s) f.bonusTitle = s;
        ok(res, { bonuses: (await FoodWalletBonus.find(f).sort({ createdAt: -1 }).limit(200).lean()).map(bonusView) });
    }));
    r.post('/wallet-bonuses', need('wallet', 'write'), asyncHandler(async (req, res) => {
        const b = parse(bonusBody, req.body);
        b.expireDate = endOfDay(b.expireDate);
        checkWindow(b.startDate, b.expireDate); checkPercent(b.bonusType, b.bonusAmount);
        const doc = await FoodWalletBonus.create({ ...b, startDate: b.startDate ?? null, expireDate: b.expireDate ?? null, createdBy: req.admin.id });
        await recordAudit(req, 'wallet_bonus.create', { entity: 'wallet_bonus', entityId: doc._id, after: b });
        ok(res, { bonus: bonusView(doc.toObject()) }, 'Wallet bonus created', 201);
    }));
    r.patch('/wallet-bonuses/:id', need('wallet', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'bonus id');
        const b = parse(bonusBody.partial(), req.body);
        if (b.expireDate) b.expireDate = endOfDay(b.expireDate);
        const cur = await FoodWalletBonus.findOne({ _id: id, isActive: true }).lean();
        if (!cur) throw ApiError.notFound('Wallet bonus not found');
        const next = { ...cur, ...b };
        checkWindow(next.startDate, next.expireDate); checkPercent(next.bonusType, next.bonusAmount);
        const doc = await FoodWalletBonus.findOneAndUpdate({ _id: id, isActive: true }, { $set: b }, { new: true }).lean();
        await recordAudit(req, 'wallet_bonus.update', { entity: 'wallet_bonus', entityId: id, before: cur, after: b });
        ok(res, { bonus: bonusView(doc) }, 'Wallet bonus updated');
    }));
    r.patch('/wallet-bonuses/:id/status', need('wallet', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'bonus id');
        const { isEnabled } = parse(z.object({ isEnabled: boolIn }), req.body);
        const doc = await FoodWalletBonus.findOneAndUpdate({ _id: id, isActive: true }, { $set: { isEnabled } }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Wallet bonus not found');
        await recordAudit(req, 'wallet_bonus.status', { entity: 'wallet_bonus', entityId: id, after: { isEnabled } });
        ok(res, { bonus: bonusView(doc) }, 'Saved');
    }));
    r.delete('/wallet-bonuses/:id', need('wallet', 'write'), asyncHandler(async (req, res) => {
        const id = oid(req.params.id, 'bonus id');
        const doc = await FoodWalletBonus.findOneAndUpdate({ _id: id, isActive: true }, { $set: { isActive: false, isEnabled: false } }, { new: true }).lean();
        if (!doc) throw ApiError.notFound('Wallet bonus not found');
        await recordAudit(req, 'wallet_bonus.delete', { entity: 'wallet_bonus', entityId: id });
        ok(res, null, 'Wallet bonus deleted');
    }));

    // ===================================================================================================== add fund
    const fundBody = z.object({
        customerId: z.string().refine(isId, 'Choose a customer'), amount: moneyInput, reference: text(200).min(3, 'Say why the money is added'),
        // One per form: a double click or a retried request adds the money once.
        requestId: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/, 'requestId is required'),
    }).strip();
    r.post('/wallet/add-fund', need('wallet', 'write'), asyncHandler(async (req, res) => {
        const b = parse(fundBody, req.body);
        const paise = rupeesToPaise(b.amount, { max: ADD_FUND_MAX_RUPEES });
        const uid = new mongoose.Types.ObjectId(b.customerId);
        const customer = await Customer.findOne({ _id: uid, deletedAt: null }).select('name phone isActive').lean();
        if (!customer) throw ApiError.badRequest('Customer not found');
        const key = `admin-fund:${b.customerId}:${b.requestId}`; // per customer, so the wallet key and the ledger key always describe the same move
        const moved = await credit(uid, fromPaise(paise), {
            referenceKey: key, type: 'addition', title: 'Added by support', description: b.reference,
            metadata: { source: 'admin_fund', by: req.admin.id, reference: b.reference },
        });
        await postEntries(key, 'customer.admin_fund', [
            { account: 'platform', accountId: null, direction: 'debit', amountPaise: paise },
            { account: 'customer', accountId: uid, direction: 'credit', amountPaise: paise },
        ], { meta: { by: req.admin.id, reference: b.reference } });
        if (moved.applied) await recordAudit(req, 'wallet.add_fund', { entity: 'customer', entityId: uid, meta: { amountPaise: paise, reference: b.reference, key } });
        ok(res, { customerId: b.customerId, customerName: customer.name || '', amount: fromPaise(paise), balance: moved.balance, alreadyAdded: moved.duplicate },
            moved.duplicate ? 'This fund was already added' : 'Fund added', moved.duplicate ? 200 : 201);
    }));
    r.get('/wallet/add-fund', need('wallet'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 20, max: 100 });
        const f = { kind: 'customer.admin_fund', account: 'customer' };
        const [rows, total] = await Promise.all([LedgerEntry.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), LedgerEntry.countDocuments(f)]);
        const people = await Customer.find({ _id: { $in: rows.map((x) => x.accountId) } }).select('name phone').lean();
        const by = new Map(people.map((p) => [String(p._id), p]));
        ok(res, {
            funds: rows.map((x) => ({ id: String(x._id), customerId: String(x.accountId), customerName: by.get(String(x.accountId))?.name || '', customerPhone: by.get(String(x.accountId))?.phone || '', amount: fromPaise(x.amountPaise), reference: x.meta?.reference || '', by: x.meta?.by || '', createdAt: x.createdAt })),
            meta: metaOf(total, page, limit),
        });
    }));

    // ===================================================================================================== expense report
    const EXPENSE_TYPES = {
        coupon_discount: 'Coupon discount', free_delivery: 'Free delivery', cashback: 'Cashback', admin_fund: 'Wallet fund by admin', wallet_bonus: 'Wallet top-up bonus',
    };
    const LEDGER_KIND = { 'customer.cashback': 'cashback', 'customer.admin_fund': 'admin_fund', 'customer.topup_bonus': 'wallet_bonus' };
    const CAP = 5000;
    r.get('/reports/expense', need('reports'), asyncHandler(async (req, res) => {
        const { page, limit, skip } = pageOf(req.query, { def: 25, max: 200 });
        const range = dateRange(req.query) || dateRange(req.query, 'from', 'to');
        const type = qs(req.query, 'type', 30);
        if (type && type !== 'all' && !EXPENSE_TYPES[type]) throw ApiError.badRequest('Unknown expense type');
        const want = (t) => !type || type === 'all' || type === t;
        const zoneId = qs(req.query, 'zoneId', 30); const restaurantId = qs(req.query, 'restaurantId', 30);
        if (zoneId && !isId(zoneId)) throw ApiError.badRequest('Invalid zone id');
        if (restaurantId && !isId(restaurantId)) throw ApiError.badRequest('Invalid restaurant id');
        const orderScope = { ...(zoneId ? { zoneId: new mongoose.Types.ObjectId(zoneId) } : {}), ...(restaurantId ? { restaurantId: new mongoose.Types.ObjectId(restaurantId) } : {}) };
        const scoped = Boolean(zoneId || restaurantId);
        let truncated = false;
        const rows = [];

        const orFilters = [];
        if (want('coupon_discount')) orFilters.push({ 'pricing.discountFundedByPlatform': true, 'pricing.discount': { $gt: 0 } });
        if (want('free_delivery')) orFilters.push({ 'pricing.deliveryFeeBreakdown.freeDeliveryApplied': true });
        if (orFilters.length) {
            const orders = await FoodOrder.find({ orderStatus: 'delivered', ...orderScope, ...(range ? { createdAt: range } : {}), $or: orFilters })
                .select('order_id userId restaurantId zoneId pricing.discount pricing.discountFundedByPlatform pricing.couponCode pricing.deliveryFeeBreakdown createdAt')
                .sort({ createdAt: -1 }).limit(CAP + 1).lean();
            if (orders.length > CAP) { truncated = true; orders.length = CAP; }
            for (const o of orders) {
                const p = o.pricing || {};
                if (want('coupon_discount') && p.discountFundedByPlatform && p.discount > 0) rows.push({ type: 'coupon_discount', amount: p.discount, order: o, at: o.createdAt, note: p.couponCode || '' });
                const waived = Number(p.deliveryFeeBreakdown?.waivedDeliveryFee) || 0;
                if (want('free_delivery') && p.deliveryFeeBreakdown?.freeDeliveryApplied && waived > 0) rows.push({ type: 'free_delivery', amount: waived, order: o, at: o.createdAt, note: '' });
            }
        }
        const kinds = Object.entries(LEDGER_KIND).filter(([, t]) => want(t) && (!scoped || t === 'cashback')).map(([k]) => k);
        if (kinds.length) {
            const entries = await LedgerEntry.find({ kind: { $in: kinds }, account: 'customer', direction: 'credit', ...(range ? { createdAt: range } : {}) }).sort({ createdAt: -1 }).limit(CAP + 1).lean();
            if (entries.length > CAP) { truncated = true; entries.length = CAP; }
            const orderIds = entries.filter((e) => e.orderId).map((e) => e.orderId);
            const orders = orderIds.length ? await FoodOrder.find({ _id: { $in: orderIds }, ...orderScope }).select('order_id userId restaurantId zoneId').lean() : [];
            const byOrder = new Map(orders.map((o) => [String(o._id), o]));
            for (const e of entries) {
                const o = e.orderId ? byOrder.get(String(e.orderId)) : null;
                if (scoped && !o) continue;
                rows.push({ type: LEDGER_KIND[e.kind], amount: fromPaise(e.amountPaise), order: o, customerId: e.accountId, at: e.createdAt, note: e.meta?.reference || '' });
            }
        }

        const userIds = [...new Set(rows.map((x) => String(x.customerId || x.order?.userId || '')).filter(isId))];
        const people = await Customer.find({ _id: { $in: userIds } }).select('name phone').lean();
        const who = new Map(people.map((p) => [String(p._id), p]));
        let out = rows.map((x) => {
            const cid = String(x.customerId || x.order?.userId || '');
            return {
                id: `${x.type}:${x.order?._id || x.at?.getTime?.()}:${cid}`, expenseType: EXPENSE_TYPES[x.type], type: x.type, amount: Math.round(x.amount * 100) / 100,
                expenseAmount: Math.round(x.amount * 100) / 100, orderId: x.order?.order_id || '', orderMongoId: x.order ? String(x.order._id) : null,
                customerId: cid || null, customerName: who.get(cid)?.name || '', customerPhone: who.get(cid)?.phone || '', note: x.note, dateTime: x.at, createdAt: x.at,
            };
        });
        const search = qs(req.query, 'search', 80).toLowerCase();
        if (search) out = out.filter((x) => x.orderId.toLowerCase().includes(search) || x.customerName.toLowerCase().includes(search) || x.customerPhone.includes(search));
        out.sort((a, b) => new Date(b.dateTime) - new Date(a.dateTime));
        const byType = Object.fromEntries(Object.keys(EXPENSE_TYPES).map((t) => [t, 0]));
        for (const x of out) byType[x.type] = Math.round((byType[x.type] + x.amount) * 100) / 100;
        const total = Math.round(out.reduce((s, x) => s + x.amount, 0) * 100) / 100;
        ok(res, {
            expenses: out.slice(skip, skip + limit).map((x, i) => ({ ...x, sl: skip + i + 1 })), summary: { totalAmount: total, count: out.length, byType },
            types: Object.entries(EXPENSE_TYPES).map(([value, label]) => ({ value, label })), truncated, meta: metaOf(out.length, page, limit),
        });
    }));

    // ===================================================================================================== page meta (SEO)
    const metaBody = z.object({
        title: text(120), description: text(500), keywords: text(500), metaTitle: text(120), metaDescription: text(320), ogTitle: text(120), ogDescription: text(320),
        ogImage: z.union([z.literal(''), z.string().trim().url('The image must be a full https:// link').max(1000).refine((u) => /^https?:\/\//i.test(u), 'The image must be a web link')]),
    }).partial().strip();
    const metaView = (key, d) => ({ pageKey: key, title: '', description: '', keywords: '', metaTitle: '', metaDescription: '', ogTitle: '', ogDescription: '', ogImage: '', ...(d || {}), _id: undefined, __v: undefined, updatedBy: undefined, saved: Boolean(d) });
    r.get('/page-meta', need('cms'), asyncHandler(async (_req, res) => {
        const saved = new Map((await FoodPageMeta.find({}).lean()).map((d) => [d.pageKey, d]));
        ok(res, { pages: PAGE_META_KEYS.map((k) => metaView(k, saved.get(k))) });
    }));
    r.put('/page-meta/:key', need('cms', 'write'), asyncHandler(async (req, res) => {
        const key = String(req.params.key || '').toLowerCase().replace(/-/g, '_');
        if (!PAGE_META_KEYS.includes(key)) throw ApiError.notFound('Unknown page');
        const b = parse(metaBody, req.body);
        const doc = await FoodPageMeta.findOneAndUpdate({ pageKey: key }, { $set: { ...b, updatedBy: req.admin.id } }, { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }).lean();
        await recordAudit(req, 'cms.page_meta_update', { entity: 'cms', entityId: key, meta: { fields: Object.keys(b) } });
        ok(res, { page: metaView(key, doc) }, 'Saved');
    }));

    // ===================================================================================================== notification channels / push words
    r.get('/notification-channels', need('settings'), asyncHandler(async (_req, res) => ok(res, { channels: await channelsView(), smsAndMail: 'not sent for these events' })));
    r.put('/notification-channels', need('settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ channels: z.record(z.object({ push: z.boolean() }).strip()) }).strip(), req.body);
        const cur = await readConfig('notificationChannels', {});
        const next = { ...cur };
        for (const [key, v] of Object.entries(b.channels)) {
            const c = CHANNEL_BY_KEY.get(key);
            if (!c) throw ApiError.badRequest(`Unknown notification: ${key}`);
            if (c.locked && v.push === false) throw ApiError.badRequest(`${c.topic} cannot be switched off: orders would stop moving`);
            next[key] = { push: v.push };
        }
        await writeConfig('notificationChannels', next, req.admin.id);
        invalidateNotificationPrefs();
        await recordAudit(req, 'settings.notification_channels', { entity: 'settings', entityId: 'notificationChannels', before: cur, after: next });
        ok(res, { channels: await channelsView() }, 'Saved');
    }));
    const templateLine = (max) => text(max).refine((s) => !/\{(?!orderId\}|reason\})\w*\}/.test(s), 'Only {orderId} and {reason} can be used');
    r.get('/push-templates', need('settings'), asyncHandler(async (_req, res) => ok(res, { templates: await templatesView(), placeholders: ['{orderId}', '{reason}'] })));
    r.put('/push-templates', need('settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ templates: z.record(z.object({ enabled: z.boolean().optional(), title: templateLine(80).optional(), message: templateLine(240).optional() }).strip()) }).strip(), req.body);
        const cur = await readConfig('pushTemplates', {});
        const next = { ...cur };
        for (const [status, v] of Object.entries(b.templates)) {
            if (!TEMPLATE_BY_STATUS.has(status)) throw ApiError.badRequest(`Unknown order status: ${status}`);
            next[status] = { enabled: v.enabled ?? cur[status]?.enabled ?? true, title: v.title ?? cur[status]?.title ?? '', message: v.message ?? cur[status]?.message ?? '' };
        }
        await writeConfig('pushTemplates', next, req.admin.id);
        invalidateNotificationPrefs();
        await recordAudit(req, 'settings.push_templates', { entity: 'settings', entityId: 'pushTemplates', meta: { statuses: Object.keys(b.templates) } });
        ok(res, { templates: await templatesView() }, 'Saved');
    }));

    // ===================================================================================================== add a rider
    const VEHICLE_NUMBER = z.string().trim().toUpperCase().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/, 'Vehicle number looks wrong (like MH12AB1234)'));
    const AADHAAR = z.string().trim().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^[2-9]\d{11}$/, 'Aadhaar number is 12 digits and does not start with 0 or 1'));
    const LICENCE = z.string().trim().toUpperCase().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Z0-9]{8,20}$/, 'Driving licence number looks wrong'));
    const riderBody = z.object({
        name: text(80).min(2, 'Enter the rider\'s name'), phone: PHONE, email: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(254)]).default(''),
        address: text(300).min(3, 'Enter the address'), city: text(100).min(2, 'Enter the city'), state: text(100).default(''),
        vehicleType: z.string().trim().toLowerCase().min(2).max(20).default('bike'), vehicleName: text(60).default(''), vehicleNumber: VEHICLE_NUMBER,
        drivingLicenseNumber: LICENCE, panNumber: PAN, aadharNumber: AADHAAR, status: z.enum(['approved', 'pending']).default('approved'),
    }).strip();
    r.post('/delivery/partners', need('delivery', 'write'), multipartBody(uploadLimits()), asyncHandler(async (req, res) => {
        const b = parse(riderBody, req.body);
        const files = req.files || [];
        if (await FoodDeliveryPartner.exists({ phone: b.phone })) throw ApiError.conflict('A rider with this phone number already exists (it may be a removed account).', { code: 'ALREADY_REGISTERED' });
        const [profilePhoto, aadharPhoto, panPhoto, drivingLicensePhoto] = await Promise.all([
            images.one({ files, field: 'profilePhoto', ref: req.body.profilePhoto, visibility: 'public', folder: 'rider-photo' }),
            ...['aadharPhoto', 'panPhoto', 'drivingLicensePhoto'].map((field) => images.one({ files, field, ref: req.body[field], visibility: 'private', folder: 'rider-docs' })),
        ]);
        // An approved rider must have the documents on file: the admin is vouching for them.
        if (b.status === 'approved' && (!aadharPhoto || !panPhoto || !drivingLicensePhoto)) throw ApiError.badRequest('Upload the Aadhaar, PAN and driving licence photos to add an approved rider (or save as pending).');
        const now = new Date();
        const fields = {
            name: b.name, phone: b.phone, countryCode: '+91', email: b.email, address: b.address, city: b.city, state: b.state,
            vehicleType: b.vehicleType, vehicleBrand: b.vehicleName, vehicleNumber: b.vehicleNumber, drivingLicenseNumber: b.drivingLicenseNumber, panNumber: b.panNumber, aadharNumber: b.aadharNumber,
            profilePhoto: profilePhoto || '', aadharPhoto: aadharPhoto || '', panPhoto: panPhoto || '', drivingLicensePhoto: drivingLicensePhoto || '',
            status: b.status, appliedAt: now, approvedAt: b.status === 'approved' ? now : null, isOnline: false, vertical: 'food',
        };
        let saved;
        for (let attempt = 0; ; attempt += 1) {
            try { saved = await FoodDeliveryPartner.create({ ...fields, referralCode: makeReferralCode('DP') }); break; } catch (err) {
                if (err?.code === 11000 && err.keyPattern?.referralCode && attempt < 3) continue;
                if (err?.code === 11000) throw ApiError.conflict('A rider with this phone number already exists.', { code: 'ALREADY_REGISTERED' });
                throw err;
            }
        }
        await recordAudit(req, 'delivery.create', { entity: 'delivery_partner', entityId: saved._id, after: { name: b.name, phone: b.phone, status: b.status } });
        ok(res, { deliveryPartner: { _id: saved._id, id: String(saved._id), name: saved.name, phone: saved.phone, status: saved.status } }, b.status === 'approved' ? 'Rider added and approved' : 'Rider added for review', 201);
    }));

    return r;
};

/** Public: SEO words for one page of the website (/v1/food/page-meta/:key). */
export const createPageMetaPublicRouter = () => {
    const r = express.Router();
    r.get('/:key', asyncHandler(async (req, res) => {
        const key = String(req.params.key || '').toLowerCase().replace(/-/g, '_');
        if (!PAGE_META_KEYS.includes(key)) throw ApiError.notFound('Unknown page');
        const d = await FoodPageMeta.findOne({ pageKey: key }).select('-_id -__v -updatedBy').lean();
        res.setHeader('Cache-Control', 'public, max-age=60');
        ok(res, { page: { pageKey: key, title: '', description: '', keywords: '', metaTitle: '', metaDescription: '', ogTitle: '', ogDescription: '', ogImage: '', ...(d || {}) } });
    }));
    return r;
};
