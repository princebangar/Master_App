import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { getBalancePaise, WalletTransaction } from '../../../../core/wallet/wallet.js';
import { requestPayout, resolvePayout, listPayouts, PayoutRequest } from '../../../../core/wallet/payout.js';
import { postEntries } from '../../../../core/ledger/ledger.js';
import { getSettings } from '../settings/settings.model.js';
import { SVWorker } from './worker.model.js';
import { bankSchema } from './bank.schema.js';
import { SVBooking } from '../booking/booking.model.js';

/**
 * A worker's money, and the admin's side of it.
 *
 *   wallet        balance (withdrawable earnings), what they owe the platform, the cash limit, recent movements, withdrawals.
 *   bank          where withdrawals go (account + IFSC, optional UPI). Shown back with the account number hidden but for its last 4 digits.
 *   withdraw      one request at a time; the amount leaves the wallet at once and waits for the admin (core/wallet/payout.js).
 *                 A worker who still owes the platform cannot withdraw that part of the balance.
 *   admin         approve / pay / turn down a withdrawal, record a cash deposit that clears what a worker owes, and a money summary.
 */
const MIN_WITHDRAW_PAISE = 10_000; // Rs 100: the smallest withdrawal
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const toPaise = (rupees) => Math.round((Number(rupees) + Number.EPSILON) * 100);
const rupeesIn = z.union([z.number(), z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, 'Enter an amount with at most two decimals')]).transform(Number)
    .refine((n) => Number.isFinite(n) && n > 0 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Enter an amount in rupees');
const parse = (schema, input) => {
    const r = schema.safeParse(input ?? {});
    if (!r.success) throw ApiError.badRequest(`${r.error.issues[0].path.length ? `${r.error.issues[0].path.join('.')}: ` : ''}${r.error.issues[0].message}`);
    return r.data;
};

const maskBank = (b) => (b ? { holderName: b.holderName, accountNumberLast4: String(b.accountNumber || '').slice(-4), ifsc: b.ifsc, bankName: b.bankName || '', upiId: b.upiId || '' } : null);
const money = (p) => p / 100;
const presentPayout = (p) => ({ id: String(p._id), amount: money(p.amountPaise), status: p.status, requestedAt: p.createdAt, approvedAt: p.approvedAt || null, processedAt: p.processedAt || null, reference: p.reference || '', rejectionReason: p.rejectionReason || '' });

export const createWorkerMoney = ({ payments, now = () => new Date() } = {}) => {
    // ------------------------------------------------------------------ the worker
    const wallet = async (workerId) => {
        const [w, balance, txns, payouts, settings] = await Promise.all([
            SVWorker.findById(workerId).select('duePaise +bank').lean(),
            getBalancePaise('WORKER', workerId),
            WalletTransaction.find({ ownerType: 'WORKER', ownerId: oid(workerId) }).sort({ createdAt: -1 }).limit(30).lean(),
            listPayouts('WORKER', workerId, { limit: 10 }),
            getSettings(),
        ]);
        if (!w) throw ApiError.notFound('Account not found');
        const due = w.duePaise || 0;
        return {
            balance: money(balance), due: money(due), cashLimit: money(settings.cashLimitPaise || 0),
            overLimit: !!settings.cashLimitPaise && due >= settings.cashLimitPaise,
            withdrawable: money(Math.max(0, balance - due)), minWithdrawal: money(MIN_WITHDRAW_PAISE),
            bank: maskBank(w.bank),
            transactions: txns.map((t) => ({ id: String(t._id), type: t.type, amount: money(t.amountPaise), reason: t.reason, at: t.createdAt })),
            payouts: payouts.rows.map(presentPayout),
        };
    };

    const setBank = async (workerId, body) => {
        const b = parse(bankSchema, body);
        await SVWorker.updateOne({ _id: oid(workerId) }, { $set: { bank: { ...b, updatedAt: now() } } });
        return wallet(workerId);
    };

    const withdraw = async (workerId, body) => {
        const amountPaise = toPaise(parse(z.object({ amount: rupeesIn }).strip(), body).amount);
        const w = await SVWorker.findById(workerId).select('duePaise +bank').lean();
        if (!w?.bank) throw ApiError.badRequest('Add your bank details first.', { code: 'BANK_REQUIRED' });
        await requestPayout({ ownerType: 'WORKER', ownerId: workerId, amountPaise, minPaise: MIN_WITHDRAW_PAISE, holdbackPaise: w.duePaise || 0, bank: { holderName: w.bank.holderName, accountNumber: w.bank.accountNumber, ifsc: w.bank.ifsc, bankName: w.bank.bankName || '', upiId: w.bank.upiId || '' } });
        return wallet(workerId);
    };

    // ------------------------------------------------------------------ the admin
    const payoutRows = async ({ status, page = 1, limit = 30 } = {}) => {
        const filter = { ownerType: 'WORKER', ...(status ? { status } : {}) };
        const [rows, total, counts] = await Promise.all([
            PayoutRequest.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), PayoutRequest.countDocuments(filter),
            PayoutRequest.aggregate([{ $match: { ownerType: 'WORKER' } }, { $group: { _id: '$status', n: { $sum: 1 }, paise: { $sum: '$amountPaise' } } }]),
        ]);
        const ws = new Map((await SVWorker.find({ _id: { $in: rows.map((r) => r.ownerId) } }).select('name phone').lean()).map((w) => [String(w._id), w]));
        return {
            payouts: rows.map((r) => ({ ...presentPayout(r), worker: { id: String(r.ownerId), name: ws.get(String(r.ownerId))?.name || '', phone: ws.get(String(r.ownerId))?.phone || '' }, bank: r.bank ? { holderName: r.bank.holderName, accountNumber: r.bank.accountNumber, ifsc: r.bank.ifsc, bankName: r.bank.bankName, upiId: r.bank.upiId } : null })),
            total, counts: Object.fromEntries(counts.map((c) => [c._id, { count: c.n, amount: money(c.paise) }])),
        };
    };

    const resolve = async (id, action, opts) => {
        if (!isId(id)) throw ApiError.badRequest('Invalid id');
        const p = await PayoutRequest.findOne({ _id: id, ownerType: 'WORKER' }).select('_id').lean();
        if (!p) throw ApiError.notFound('Withdrawal request not found');
        const r = await resolvePayout(id, action, opts);
        return presentPayout(r.request);
    };

    /** The admin received cash from a worker who owed commission: it clears that much of what they owe. */
    const cashDeposit = async (workerId, body, by) => {
        const f = parse(z.object({ amount: rupeesIn, method: z.string().trim().max(40).optional().default('cash'), note: z.string().trim().max(200).optional().default(''), requestId: z.string().trim().max(60).optional() }).strip(), body);
        if (!isId(workerId)) throw ApiError.badRequest('Invalid worker id');
        const paise = toPaise(f.amount);
        const w = await SVWorker.findOne({ _id: workerId, deletedAt: null }).select('duePaise').lean();
        if (!w) throw ApiError.notFound('Worker not found');
        if (paise > (w.duePaise || 0)) throw ApiError.badRequest(`This worker owes only ₹${money(w.duePaise || 0)}.`, { code: 'MORE_THAN_DUE', details: { duePaise: w.duePaise || 0 } });
        const key = `svdep:${workerId}:${f.requestId || crypto.randomBytes(6).toString('hex')}`; // the dialog's own request id: a double click is one deposit
        await postEntries(`${key}:ledger`, 'sv.cash_deposit', [
            { account: 'bank', accountId: null, direction: 'debit', amountPaise: paise },
            { account: 'cod_cash', accountId: oid(workerId), direction: 'credit', amountPaise: paise },
        ], { meta: { by, method: f.method, note: f.note } });
        await payments.applyDue(oid(workerId), -paise, `${key}:due`);
        return { due: money((await SVWorker.findById(workerId).select('duePaise').lean()).duePaise || 0) };
    };

    const summary = async () => {
        const [paid, owing, wallets, settings] = await Promise.all([
            SVBooking.aggregate([{ $match: { status: { $in: ['completed', 'cancelled'] }, finalPaise: { $gt: 0 }, 'payment.status': 'paid', 'payment.method': { $in: ['online', 'cash'] } } }, { $group: { _id: '$payment.method', n: { $sum: 1 }, gross: { $sum: '$finalPaise' }, commission: { $sum: { $ifNull: ['$payment.commissionPaise', 0] } } } }]),
            SVWorker.find({ deletedAt: null, duePaise: { $gt: 0 } }).sort({ duePaise: -1 }).limit(50).select('name phone duePaise status').lean(),
            mongoose.connection.collection('payment_wallets').aggregate([{ $match: { ownerType: 'WORKER' } }, { $group: { _id: null, total: { $sum: '$balancePaise' } } }]).toArray(),
            getSettings(),
        ]);
        const by = (m) => paid.find((p) => p._id === m) || { n: 0, gross: 0, commission: 0 };
        const limit = settings.cashLimitPaise || 0;
        return {
            online: { jobs: by('online').n, gross: money(by('online').gross), commission: money(by('online').commission) },
            cash: { jobs: by('cash').n, gross: money(by('cash').gross), commission: money(by('cash').commission) },
            commissionTotal: money(by('online').commission + by('cash').commission),
            workerBalances: money(wallets[0]?.total || 0),
            owed: money(owing.reduce((n, w) => n + w.duePaise, 0)), cashLimit: money(limit),
            owing: owing.map((w) => ({ id: String(w._id), name: w.name, phone: w.phone, status: w.status, due: money(w.duePaise), overLimit: !!limit && w.duePaise >= limit })),
        };
    };

    return { wallet, setBank, withdraw, payoutRows, resolve, cashDeposit, summary };
};
