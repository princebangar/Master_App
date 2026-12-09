import mongoose from 'mongoose';
import { ApiError } from '../../../../../platform/errors/ApiError.js';
import { logger } from '../../../../../platform/logger/logger.js';
import { TaxiDriver } from '../../people/drivers/driver.model.js';
import { settingsService } from '../../settings/settings.service.js';
import { ACCOUNT, toLegs } from '../money.util.js';
import { postOnce } from '../ledgerPost.js';
import { TaxiWithdrawalRequest, TaxiWithdrawalLock } from './finance.models.js';
import { WITHDRAWAL_ACCOUNT, WITHDRAWAL_KIND, wkey, canonicalStatus, WAITING, FILTER_STATES, listStatusWord, toPaise, fromPaise, maskDetail, maskPhone, escapeRegex } from './finance.util.js';

/**
 * Driver withdrawals: the request, the hold, and the admin's approve / pay / reject.
 *
 * MONEY RULES
 *   - The ledger is the only balance (`wallet.balancePaise`); the driver document's cached balance is never read to decide anything.
 *   - HOLD at the request: the amount leaves the driver's wallet at once for `taxi_withdrawal` (see finance.util.js), so what he can still
 *     ask for is simply his balance. Two requests at the same moment are serialised by a short per-driver lock; the second one sees the first's hold.
 *   - Paying out is MANUAL: the admin transfers the money and records the reference; nothing is sent to a bank or gateway from here.
 *   - Every posting is keyed by the request id, so a retry, a double click or a crashed step that is run again writes nothing twice.
 *     The request's status moves by a conditional update (only from the allowed states), so two admins acting together cannot both win.
 *     `ledgerSyncedAt` marks that the ledger matches the status; `repair` (a sweep) finishes any request where it is missing.
 *
 * STATE MACHINE   pending -> approved -> paid     pending | approved -> rejected (reason)     pending -> cancelled (by the driver)
 * A repeat of the move a request is already in answers `duplicate: true` and changes nothing; any other move is a 409.
 * Requests written by the OLD backend (no `amountPaise`, no hold in the ledger) are shown but cannot be moved here.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const LOCK_MS = 10_000;

export const createWithdrawals = ({ wallet, settings = settingsService, now = Date.now, log = logger, notify = null, limits = {} } = {}) => {
    const maxPending = limits.maxPending ?? 3;

    // -------------------------------------------------------------------------------- views
    const requestView = (w) => ({
        _id: String(w._id), id: String(w._id), transactionId: w.transactionId || '', driver_id: String(w.driver_id), createdAt: w.createdAt, updatedAt: w.updatedAt,
        amount: w.amount, requested_currency: w.requested_currency || 'INR', status: canonicalStatus(w.status), payment_method: w.payment_method || 'bank_transfer',
        paymentDetails: w.paymentDetails || null, payoutReference: w.payoutReference || '', reason: w.reason || '',
        approvedAt: w.approvedAt || null, paidAt: w.paidAt || null, rejectedAt: w.rejectedAt || null,
        history: (w.history || []).map((h) => ({ status: h.status, at: h.at, reason: h.reason || '' })),
    });

    const driverView = (d, { balance = null, phoneMasked = false } = {}) => (d ? {
        _id: String(d._id), id: String(d._id), name: d.name || 'Unknown', mobile: phoneMasked ? maskPhone(d.phone) : (d.phone || ''), email: d.email || '',
        wallet: { balance: balance ?? (Number(d.wallet?.balance) || 0), isBlocked: Boolean(d.wallet?.isBlocked) },
    } : null);

    // -------------------------------------------------------------------------------- the per-driver lock
    const acquire = async (driverId) => {
        const t = now();
        const until = new Date(t + LOCK_MS);
        try {
            await TaxiWithdrawalLock.updateOne({ _id: oid(driverId), until: { $lte: new Date(t) } }, { $set: { until } }, { upsert: true });
            return until;
        } catch (err) {
            if (err?.code === 11000) return null; // someone else holds it: their insert/update owns the id
            throw err;
        }
    };
    const release = (driverId, until) => TaxiWithdrawalLock.deleteOne({ _id: oid(driverId), until }).catch(() => {});
    /** Wait a moment for a lock held by a request of the same driver being handled (a double tap): it will be done by then. */
    const lockWait = async (driverId) => {
        for (let i = 0; i < 40; i += 1) { const until = await acquire(driverId); if (until) return until; await new Promise((r) => setTimeout(r, 50)); }
        return null;
    };
    /** Run `fn` while holding the driver's money lock (a withdrawal request and a wallet debit by an admin must not read the same balance together). */
    const withLock = async (driverId, fn) => {
        const until = await lockWait(driverId);
        if (!until) throw ApiError.conflict('This wallet is being changed right now. Please try again in a moment.');
        try { return await fn(); } finally { await release(driverId, until); }
    };

    // -------------------------------------------------------------------------------- the ledger of one request
    const holdLegs = (w) => toLegs([{ account: ACCOUNT.DRIVER, accountId: w.driver_id, amount: -w.amountPaise }, { account: WITHDRAWAL_ACCOUNT, amount: w.amountPaise }]);
    const metaOf = (w, extra = {}) => ({ withdrawalId: String(w._id), driverId: String(w.driver_id), ...extra });

    const ensureHold = async (w) => {
        await postOnce(wkey.hold(w._id), WITHDRAWAL_KIND.HOLD, holdLegs(w), { meta: metaOf(w) });
        if (!w.holdPosted) await TaxiWithdrawalRequest.updateOne({ _id: w._id }, { $set: { holdPosted: true } });
    };

    /** Make the ledger match the request's status. Safe to run any time, any number of times. */
    const syncLedger = async (id) => {
        const w = await TaxiWithdrawalRequest.findById(id).lean();
        if (!w || !(w.amountPaise > 0)) return null; // gone, or an old-backend request: the ledger has nothing for it
        const status = canonicalStatus(w.status);
        await ensureHold(w);
        if (status === 'paid') {
            await postOnce(wkey.paid(w._id), WITHDRAWAL_KIND.PAID, toLegs([{ account: WITHDRAWAL_ACCOUNT, amount: -w.amountPaise }, { account: ACCOUNT.BANK, amount: w.amountPaise }]), { meta: metaOf(w, { reference: w.payoutReference }) });
        } else if (status === 'rejected' || status === 'cancelled') {
            await postOnce(wkey.release(w._id), WITHDRAWAL_KIND.RELEASE, toLegs([{ account: WITHDRAWAL_ACCOUNT, amount: -w.amountPaise }, { account: ACCOUNT.DRIVER, accountId: w.driver_id, amount: w.amountPaise }]), { meta: metaOf(w, { reason: w.reason }) });
        }
        await TaxiWithdrawalRequest.updateOne({ _id: w._id, status: w.status }, { $set: { ledgerSyncedAt: new Date(now()) } });
        await wallet.refreshCache(w.driver_id);
        return w;
    };

    // -------------------------------------------------------------------------------- the driver asks
    /** Details typed for a payout method: short strings only, stored masked. The driver app may send none (the admin pays to the profile's details). */
    const cleanDetails = (details) => {
        if (details === undefined || details === null) return null;
        if (typeof details !== 'object' || Array.isArray(details)) throw ApiError.badRequest('Payment details must be an object');
        const entries = Object.entries(details).slice(0, 12);
        const out = {};
        for (const [k, v] of entries) {
            if (typeof v !== 'string' && typeof v !== 'number') throw ApiError.badRequest('Payment details must be text');
            const label = String(k).trim().slice(0, 40);
            const value = String(v).trim();
            if (label && value) out[label] = maskDetail(value.slice(0, 80));
        }
        return Object.keys(out).length ? out : null;
    };

    const request = async ({ driverId, amount, amountPaise: paiseIn, paymentMethod = 'bank_transfer', paymentDetails = null, idempotencyKey = null }) => {
        const amountPaise = paiseIn ?? toPaise(amount);
        if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw ApiError.badRequest('Enter a valid withdrawal amount.');
        const cfg = await settings.wallet();
        if (!cfg.transferDriver) throw ApiError.forbidden('Withdrawals are disabled by admin.');
        if (cfg.minTransfer > 0 && amountPaise < toPaise(cfg.minTransfer)) throw ApiError.badRequest(`Minimum withdrawal amount is Rs ${cfg.minTransfer}.`);
        const driver = await TaxiDriver.findOne({ _id: driverId, deletedAt: null }).select('name phone status approve').lean();
        if (!driver) throw ApiError.notFound('Driver account not found');
        if (driver.status === 'suspended' || driver.status === 'deactivated') throw ApiError.forbidden('Your account is not active, so money cannot be withdrawn.');
        const method = String(paymentMethod || 'bank_transfer').trim().slice(0, 60) || 'bank_transfer';
        const details = cleanDetails(paymentDetails);

        const existing = async () => (idempotencyKey ? TaxiWithdrawalRequest.findOne({ driver_id: driverId, idempotencyKey }).lean() : null);
        const again = await existing();
        if (again) return { duplicate: true, request: requestView(again) };

        const until = await lockWait(driverId);
        if (!until) throw ApiError.conflict('Another withdrawal request is being processed. Please try again in a moment.');
        try {
            const dup = await existing();
            if (dup) return { duplicate: true, request: requestView(dup) };
            const waiting = await TaxiWithdrawalRequest.countDocuments({ driver_id: driverId, status: { $in: WAITING } });
            if (waiting >= maxPending) throw ApiError.conflict(`You already have ${waiting} withdrawal requests waiting. Please wait for them to be processed.`);
            const balance = await wallet.balancePaise(driverId);
            if (balance <= 0) throw ApiError.conflict('Your wallet has no balance to withdraw.');
            if (amountPaise > balance) throw ApiError.conflict(`Withdrawal amount cannot exceed your available balance of Rs ${fromPaise(balance)}.`);

            const created = await TaxiWithdrawalRequest.create({
                driver_id: driverId, amountPaise, amount: fromPaise(amountPaise), payment_method: method, paymentDetails: details, status: 'pending',
                ...(idempotencyKey ? { idempotencyKey } : {}), history: [{ status: 'pending', at: new Date(now()), by: String(driverId), byType: 'driver' }],
            });
            await TaxiWithdrawalRequest.updateOne({ _id: created._id }, { $set: { transactionId: `WD-${String(created._id).slice(-8).toUpperCase()}` } });
            await syncLedger(created._id);
            const fresh = await TaxiWithdrawalRequest.findById(created._id).lean();
            return { duplicate: false, request: requestView(fresh) };
        } catch (err) {
            if (err?.code === 11000 && idempotencyKey) { const dup = await existing(); if (dup) return { duplicate: true, request: requestView(dup) }; }
            throw err;
        } finally { await release(driverId, until); }
    };

    // -------------------------------------------------------------------------------- the state machine
    /**
     * One move, by a conditional update. A request already in the target state is a harmless repeat; one in any other state is a 409.
     * The ledger is brought in line right after (and by the sweep if this process dies in between).
     */
    const move = async ({ id, filter = {}, from, to, patch = {}, by = '', byType = 'admin', reason = '' }) => {
        if (!mongoose.Types.ObjectId.isValid(String(id))) throw ApiError.notFound('Withdrawal request not found');
        const claimed = await TaxiWithdrawalRequest.findOneAndUpdate(
            { _id: id, ...filter, status: { $in: from }, amountPaise: { $gt: 0 } },
            { $set: { status: to, ledgerSyncedAt: null, ...patch }, $push: { history: { status: to, at: new Date(now()), by: String(by), byType, reason: String(reason || '').slice(0, 300) } } },
            { new: true },
        ).lean();
        if (!claimed) {
            const cur = await TaxiWithdrawalRequest.findOne({ _id: id, ...filter }).lean();
            if (!cur) throw ApiError.notFound('Withdrawal request not found');
            if (!(cur.amountPaise > 0)) throw ApiError.conflict('This request was made before the new wallet and cannot be processed here.');
            if (canonicalStatus(cur.status) === to) { await syncLedger(cur._id); return { duplicate: true, request: requestView(cur), raw: cur }; }
            throw ApiError.conflict(`This request is ${canonicalStatus(cur.status)}; it cannot be moved to ${to}.`);
        }
        await syncLedger(claimed._id);
        const fresh = await TaxiWithdrawalRequest.findById(claimed._id).lean();
        return { duplicate: false, request: requestView(fresh), raw: fresh };
    };

    const tell = async (raw, event) => { try { await notify?.(raw, event); } catch (err) { log.warn(`taxi withdrawal notification failed: ${err?.message}`); } };

    const approve = async (id, { actor }) => {
        const out = await move({ id, from: ['pending'], to: 'approved', patch: { approvedAt: new Date(now()) }, by: actor?.id, reason: '' });
        if (!out.duplicate) await tell(out.raw, 'approved');
        return out;
    };
    const pay = async (id, { actor, reference, note = '' }) => {
        const out = await move({ id, from: ['approved'], to: 'paid', patch: { paidAt: new Date(now()), payoutReference: String(reference).slice(0, 80), payoutNote: String(note || '').slice(0, 200) }, by: actor?.id });
        if (!out.duplicate) await tell(out.raw, 'paid');
        return out;
    };
    const reject = async (id, { actor, reason }) => {
        const out = await move({ id, from: ['pending', 'approved'], to: 'rejected', patch: { rejectedAt: new Date(now()), reason: String(reason).slice(0, 300) }, by: actor?.id, reason });
        if (!out.duplicate) await tell(out.raw, 'rejected');
        return out;
    };
    const cancelByDriver = async (driverId, id) => move({ id, filter: { driver_id: driverId }, from: ['pending'], to: 'cancelled', patch: { rejectedAt: new Date(now()), reason: 'Cancelled by the driver' }, by: driverId, byType: 'driver', reason: 'Cancelled by the driver' });

    // -------------------------------------------------------------------------------- reads
    const bounds = (page, limit, def = 10) => {
        const lim = Math.min(Math.max(Math.floor(Number(limit)) || def, 1), 100);
        const pg = Math.min(Math.max(Math.floor(Number(page)) || 1, 1), 1_000_000);
        return { page: pg, limit: lim, skip: (pg - 1) * lim };
    };
    const statesOf = (status) => (status && status !== 'all' ? (FILTER_STATES[status] || [status]) : null);

    const listForDriver = async (driverId, { page = 1, limit = 10, status = '' } = {}) => {
        const b = bounds(page, limit);
        const filter = { driver_id: oid(driverId), ...(statesOf(status) ? { status: { $in: statesOf(status) } } : {}) };
        const [rows, total] = await Promise.all([TaxiWithdrawalRequest.find(filter).sort({ createdAt: -1, _id: -1 }).skip(b.skip).limit(b.limit).lean(), TaxiWithdrawalRequest.countDocuments(filter)]);
        return { results: rows.map(requestView), total, ...b };
    };
    const recentFor = async (driverId, n = 5) => (await TaxiWithdrawalRequest.find({ driver_id: oid(driverId) }).sort({ createdAt: -1, _id: -1 }).limit(n).lean()).map(requestView);

    /** The admin's per-driver list: one row per driver with what they asked for (the shape the old Withdrawal Requests page reads). */
    const listGrouped = async ({ page = 1, limit = 10, status = 'pending', search = '', phoneMasked = false } = {}) => {
        const b = bounds(page, limit);
        const states = statesOf(status);
        const match = { ...(states ? { status: { $in: states } } : {}) };
        const q = String(search || '').trim();
        if (q) {
            const rx = new RegExp(escapeRegex(q.slice(0, 60)), 'i');
            const ids = (await TaxiDriver.find({ deletedAt: null, $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(500).lean()).map((d) => d._id);
            match.driver_id = { $in: ids };
        }
        const [out] = await TaxiWithdrawalRequest.aggregate([
            { $match: match }, { $sort: { createdAt: -1, _id: -1 } },
            { $group: { _id: '$driver_id', pending_amount: { $sum: '$amount' }, count: { $sum: 1 }, last_request_at: { $max: '$createdAt' }, latest: { $first: '$$ROOT' } } },
            { $sort: { last_request_at: -1, _id: 1 } },
            { $facet: { rows: [{ $skip: b.skip }, { $limit: b.limit }], total: [{ $count: 'n' }] } },
        ]);
        const rows = out?.rows || [];
        const drivers = new Map((await TaxiDriver.find({ _id: { $in: rows.map((r) => r._id) } }).select('name phone email wallet').lean()).map((d) => [String(d._id), d]));
        return {
            results: rows.map((r) => ({
                driver_id: String(r._id), driver: driverView(drivers.get(String(r._id)), { phoneMasked }), pending_amount: Math.round(r.pending_amount * 100) / 100, request_count: r.count,
                last_request_at: r.last_request_at, status: listStatusWord(r.latest.status), state: canonicalStatus(r.latest.status), latest_request_id: String(r.latest._id),
            })),
            total: out?.total?.[0]?.n || 0, ...b,
        };
    };

    /** Every request as a flat list (the combined "withdrawals" overview). */
    const listFlat = async ({ page = 1, limit = 20, status = 'all', search = '', from = '', to = '', driverId = '', phoneMasked = false } = {}) => {
        const b = bounds(page, limit, 20);
        const states = statesOf(status);
        const filter = { ...(states ? { status: { $in: states } } : {}) };
        if (driverId) filter.driver_id = oid(driverId);
        const range = {};
        if (from && !Number.isNaN(Date.parse(from))) range.$gte = new Date(from);
        if (to && !Number.isNaN(Date.parse(to))) range.$lte = new Date(to);
        if (Object.keys(range).length) filter.createdAt = range;
        const q = String(search || '').trim();
        if (q) {
            const rx = new RegExp(escapeRegex(q.slice(0, 60)), 'i');
            const ids = (await TaxiDriver.find({ deletedAt: null, $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(500).lean()).map((d) => d._id);
            filter.$or = [{ driver_id: { $in: ids } }, { transactionId: rx }, { payoutReference: rx }];
        }
        const [rows, total, sums] = await Promise.all([
            TaxiWithdrawalRequest.find(filter).sort({ createdAt: -1, _id: -1 }).skip(b.skip).limit(b.limit).lean(),
            TaxiWithdrawalRequest.countDocuments(filter),
            TaxiWithdrawalRequest.aggregate([{ $match: filter }, { $group: { _id: '$status', amount: { $sum: '$amount' }, count: { $sum: 1 } } }]),
        ]);
        const drivers = new Map((await TaxiDriver.find({ _id: { $in: rows.map((r) => r.driver_id) } }).select('name phone email wallet').lean()).map((d) => [String(d._id), d]));
        const totals = {};
        for (const s of sums) { const k = canonicalStatus(s._id); totals[k] = { count: (totals[k]?.count || 0) + s.count, amount: Math.round(((totals[k]?.amount || 0) + s.amount) * 100) / 100 }; }
        return { results: rows.map((r) => ({ ...requestView(r), driver: driverView(drivers.get(String(r.driver_id)), { phoneMasked }) })), total, totals, ...b };
    };

    /** One driver's requests with their identity and LEDGER balance (the detail page). */
    const forDriver = async (driverId, { page = 1, limit = 10, status = '', phoneMasked = false } = {}) => {
        const d = await TaxiDriver.findOne({ _id: driverId }).select('name phone email wallet').lean();
        if (!d) throw ApiError.notFound('Driver not found');
        const [list, balance] = await Promise.all([listForDriver(driverId, { page, limit, status }), wallet.balancePaise(driverId)]);
        return { driver: driverView(d, { balance: fromPaise(balance), phoneMasked }), ...list };
    };
    const driverIdOfRequest = async (id) => {
        if (!mongoose.Types.ObjectId.isValid(String(id))) throw ApiError.notFound('Withdrawal request not found');
        const w = await TaxiWithdrawalRequest.findById(id).select('driver_id').lean();
        if (!w) throw ApiError.notFound('Withdrawal request not found');
        return String(w.driver_id);
    };

    // -------------------------------------------------------------------------------- the sweep
    /** Finish any request whose ledger does not yet match its status (a crash between the two), older than a short grace so a request being created now is left alone. */
    const repair = async ({ limit = 50, graceMs = 30_000 } = {}) => {
        const rows = await TaxiWithdrawalRequest.find({ amountPaise: { $gt: 0 }, ledgerSyncedAt: null, updatedAt: { $lte: new Date(Date.now() - graceMs) } }).sort({ updatedAt: 1 }).limit(limit).select('_id').lean();
        let fixed = 0;
        for (const r of rows) { try { await syncLedger(r._id); fixed += 1; } catch (err) { log.warn(`taxi withdrawal repair ${r._id}: ${err?.message}`); } }
        return { checked: rows.length, fixed };
    };

    return { withLock, request, approve, pay, reject, cancelByDriver, syncLedger, repair, listForDriver, recentFor, listGrouped, listFlat, forDriver, driverIdOfRequest, requestView };
};
