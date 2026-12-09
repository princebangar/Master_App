import mongoose from 'mongoose';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { LedgerEntry } from '../../../../core/ledger/ledger.js';
import { TaxiDriver } from '../people/drivers/driver.model.js';
import { settingsService } from '../settings/settings.service.js';
import { ACCOUNT, KIND, key, toPaise, fromPaise, toLegs } from './money.util.js';
import { postOnce, driverBalancePaise } from './ledgerPost.js';
import { walletBlockReason } from './walletBlock.js';

/**
 * A taxi driver's wallet.
 *
 * SOURCE OF TRUTH: the core ledger, account `taxi_driver` (accountId = the driver), integer paise, credits minus debits,
 * and it MAY BE NEGATIVE: a cash ride debits the commission from a wallet the driver never funded. Core's earnings wallet
 * (`wallets`) cannot be used: its owner types are food's and its balance cannot go below zero.
 *
 * CACHE: the driver document's `wallet.balance` (rupees) and `wallet.isBlocked` are a denormalised copy, rebuilt from the ledger
 * by `refreshCache` right after every movement and by the settle sweep. It exists only so dispatch can filter drivers without
 * an aggregation per candidate (see walletBlock.js). Nothing that moves money reads it: withdrawals, adjustments and
 * settlement use `balancePaise` (the ledger). A stale cache can only make eligibility slightly late, never move money.
 *
 * Functions for Slice 4B (withdrawals, admin finance): `balancePaise`, `adjust`, `listLedger`, `negativeBalanceDrivers`, `refreshCache`.
 */
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const TYPE_OF = (kind, direction) => {
    if (kind === KIND.SETTLEMENT) return direction === 'credit' ? 'ride_earning' : 'commission_deduction';
    if (kind === KIND.TIP) return 'ride_tip';
    if (kind === KIND.TOPUP) return 'top_up';
    return 'adjustment';
};
const DESCRIPTION = {
    [KIND.SETTLEMENT]: { credit: 'Earning credited for an online ride', debit: 'Commission deducted for a cash ride' },
    [KIND.TIP]: { credit: 'Tip from a rider', debit: 'Tip reversed' },
    [KIND.TOPUP]: { credit: 'Wallet top-up', debit: 'Wallet top-up reversed' },
    [KIND.CANCEL_FEE]: { credit: 'Cancellation fee for a ride the rider cancelled', debit: 'Cancellation fee reversed' },
    [KIND.DRIVER_CANCEL]: { credit: 'Cancellation fee reversed', debit: 'Fee for cancelling a ride after accepting it' },
    [KIND.ADJUST]: { credit: 'Adjustment by support', debit: 'Adjustment by support' },
    // A payout request: the amount is set aside when it is asked, goes back when it is cancelled or refused, and is paid out once.
    'taxi.withdrawal.hold': { credit: 'Payout request cancelled', debit: 'Payout requested' },
    'taxi.withdrawal.release': { credit: 'Payout request returned to your wallet', debit: 'Payout request returned to your wallet' },
    'taxi.withdrawal.paid': { credit: 'Payout sent to your bank', debit: 'Payout sent to your bank' },
};

/** A ledger row as the driver app's wallet screen reads it (rupees, `type` from its filter list). */
export const transactionView = (e) => ({
    _id: String(e._id), id: String(e._id), type: TYPE_OF(e.kind, e.direction), kind: e.direction, amount: fromPaise(e.amountPaise),
    description: e.meta?.note || DESCRIPTION[e.kind]?.[e.direction] || 'Wallet movement', status: 'Completed', title: DESCRIPTION[e.kind]?.[e.direction] || '',
    rideId: e.meta?.rideId ? String(e.meta.rideId) : null, createdAt: e.createdAt, postingKey: e.postingKey,
});

export const createDriverWallet = ({ settings = settingsService, log = console } = {}) => {
    const balancePaise = driverBalancePaise;

    /** Rebuild the cached balance and block flag from the ledger. Safe to run any time, any number of times. */
    const refreshCache = async (driverId) => {
        const paise = await balancePaise(driverId);
        const d = await TaxiDriver.findById(driverId).select('wallet').lean();
        if (!d) return null;
        const balance = fromPaise(paise);
        const isBlocked = Boolean(walletBlockReason({ wallet: { ...(d.wallet || {}), balance } }));
        await TaxiDriver.updateOne({ _id: driverId }, { $set: { 'wallet.balance': balance, 'wallet.isBlocked': isBlocked } });
        return { balancePaise: paise, balance, isBlocked };
    };

    /** The `GET /drivers/wallet` body: the wallet, the newest ledger rows, and the earnings summary the screen shows. */
    const view = async (driverId, { page = 1, limit = 20 } = {}) => {
        const driver = await TaxiDriver.findOne({ _id: driverId, deletedAt: null }).select('wallet').lean();
        if (!driver) throw ApiError.notFound('Driver account not found');
        const cfg = await settings.wallet();
        const paise = await balancePaise(driverId);
        const balance = fromPaise(paise);
        const cashLimit = Math.max(0, Number(driver.wallet?.cashLimit ?? 500));
        const reason = walletBlockReason({ wallet: { ...(driver.wallet || {}), balance } });
        const lim = Math.min(Math.max(Math.floor(Number(limit)) || 20, 1), 100);
        const pg = Math.max(Math.floor(Number(page)) || 1, 1);
        const match = { account: ACCOUNT.DRIVER, accountId: oid(driverId) };
        const [rows, total, sums] = await Promise.all([
            LedgerEntry.find(match).sort({ createdAt: -1, _id: -1 }).skip((pg - 1) * lim).limit(lim).lean(),
            LedgerEntry.countDocuments(match),
            LedgerEntry.aggregate([{ $match: match }, { $group: { _id: { kind: '$kind', direction: '$direction' }, total: { $sum: '$amountPaise' } } }]),
        ]);
        const sum = (kind, direction) => fromPaise(sums.find((s) => s._id.kind === kind && s._id.direction === direction)?.total || 0);
        const cashInHand = Math.max(0, -balance);
        return {
            wallet: {
                balance, cashInHand, cashLimit, availableCashLimit: Math.max(0, cashLimit - cashInHand),
                minimumBalanceForOrders: cfg.driverMinBalanceForRide, availableForOrders: balance - cfg.driverMinBalanceForRide,
                isWalletEnabled: true, isTransferEnabled: cfg.transferDriver, minimumTopUpAmount: cfg.minTopup, minimumTransferAmount: cfg.minTransfer,
                isBlocked: Boolean(reason), blockReason: reason ? 'cash_limit_reached' : '', blockMessage: reason || '',
            },
            transactions: rows.map(transactionView),
            withdrawalRequests: [], // Slice 4B
            settings: { driver_wallet_minimum_amount_to_get_an_order: cfg.driverMinBalanceForRide, minimum_amount_added_to_wallet: cfg.minTopup, minimum_wallet_amount_for_transfer: cfg.minTransfer },
            summary: {
                totalAppEarnings: sum(KIND.SETTLEMENT, 'credit') + sum(KIND.TIP, 'credit'), onlineRideEarnings: sum(KIND.SETTLEMENT, 'credit'),
                cashRideCommission: sum(KIND.SETTLEMENT, 'debit'), totalTips: sum(KIND.TIP, 'credit'),
            },
            paginator: { current_page: pg, per_page: lim, total, last_page: Math.max(1, Math.ceil(total / lim)) },
        };
    };

    /**
     * An admin's correction of a driver's wallet (support, a cash handed in at the office, a goodwill credit). `amountPaise`
     * is signed (credit positive). Keyed by `requestId`: a retried request changes nothing. The platform account takes the
     * other side, so the posting balances. Returns { applied, balance }.
     */
    const adjust = async ({ driverId, amountPaise, requestId, reason = '', actor = null }) => {
        if (!Number.isSafeInteger(amountPaise) || amountPaise === 0) throw ApiError.badRequest('Adjustment must be a non-zero whole number of paise');
        if (!requestId || typeof requestId !== 'string') throw ApiError.badRequest('A requestId is required so a retry cannot apply the adjustment twice');
        if (!(await TaxiDriver.exists({ _id: driverId }))) throw ApiError.notFound('Driver not found');
        const out = await postOnce(key.adjust(requestId), KIND.ADJUST, toLegs([
            { account: ACCOUNT.DRIVER, accountId: oid(driverId), amount: amountPaise },
            { account: ACCOUNT.PLATFORM, amount: -amountPaise },
        ]), { meta: { driverId: String(driverId), note: String(reason || 'Adjustment').slice(0, 200), by: actor ? String(actor) : null } });
        const cache = await refreshCache(driverId);
        return { applied: out.posted, balance: cache?.balance ?? fromPaise(await balancePaise(driverId)) };
    };

    /** Ledger rows of one driver, newest first, bounded (admin finance screens). */
    const listLedger = async (driverId, { page = 1, limit = 20 } = {}) => {
        const lim = Math.min(Math.max(Math.floor(Number(limit)) || 20, 1), 100);
        const pg = Math.max(Math.floor(Number(page)) || 1, 1);
        const match = { account: ACCOUNT.DRIVER, accountId: oid(driverId) };
        const [rows, total] = await Promise.all([LedgerEntry.find(match).sort({ createdAt: -1, _id: -1 }).skip((pg - 1) * lim).limit(lim).lean(), LedgerEntry.countDocuments(match)]);
        return { results: rows.map(transactionView), total, page: pg, limit: lim };
    };

    /** Drivers whose ledger balance is below zero, most in debt first (the "negative balance drivers" screen). Computed from the ledger, bounded. */
    const negativeBalanceDrivers = async ({ limit = 50 } = {}) => {
        const rows = await LedgerEntry.aggregate([
            { $match: { account: ACCOUNT.DRIVER } },
            { $group: { _id: '$accountId', net: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amountPaise', { $multiply: ['$amountPaise', -1] }] } } } },
            { $match: { net: { $lt: 0 } } }, { $sort: { net: 1 } }, { $limit: Math.min(Math.max(Number(limit) || 50, 1), 200) },
        ]);
        return rows.map((r) => ({ driverId: String(r._id), balancePaise: r.net, balance: fromPaise(r.net) }));
    };

    return { balancePaise, refreshCache, view, adjust, listLedger, negativeBalanceDrivers, toPaise, fromPaise };
};
