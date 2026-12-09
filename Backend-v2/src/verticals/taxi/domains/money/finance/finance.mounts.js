import { logger } from '../../../../../platform/logger/logger.js';
import { getPushService } from '../../../../../core/notifications/push.js';
import { createWithdrawals } from './withdrawals.service.js';
import { createEarnings } from './earnings.service.js';
import { createFinanceAdmin } from './finance.admin.service.js';
import { createFinanceAdminRouters } from './finance.admin.routes.js';
import { createDriverFinanceRouters } from './finance.driver.routes.js';

/**
 * Taxi finance (Slice 4B), on top of the money engine: driver withdrawals, the admin's wallet/earnings/refund/payout-method screens.
 * Built ONCE by createTaxiMoney (it has a sweep job).
 *
 *   finance.withdrawals   request, approve, pay, reject, cancelByDriver, listForDriver, recentFor, listGrouped, listFlat, forDriver, repair, withLock
 *   finance.earnings      summary, breakdowns, list, daily, ledgerTotals   (from the settlement records and the ledger; Slice 5's dashboard reuses these)
 *   finance.admin         driverHistory, negativeBalance, payments, refundsOfRide, payout methods
 *   finance.jobs          [{ name: 'taxi-withdrawal-repair' }]: finishes any request whose ledger does not match its status
 *   finance.mounts({ auth, limiters })  -> { driverMounts, adminMounts }
 */
const WORDS = {
    approved: ['Withdrawal approved', (w) => `Your withdrawal of Rs ${w.amount} was approved and will be paid out soon.`],
    paid: ['Withdrawal paid', (w) => `Your withdrawal of Rs ${w.amount} was paid${w.payoutReference ? ` (reference ${w.payoutReference})` : ''}.`],
    rejected: ['Withdrawal rejected', (w) => `Your withdrawal of Rs ${w.amount} was rejected${w.reason ? `: ${w.reason}` : ''}. The amount is back in your wallet.`],
};

export const createTaxiFinance = ({ wallet, refunds, settings, now = Date.now, log = logger, push = () => getPushService(), repairEveryMs = 60_000, limits } = {}) => {
    // Best effort and never in the way: a push problem is logged and the money move stands (the withdrawal service wraps this too).
    const notify = async (w, event) => {
        const [title, text] = WORDS[event] || [];
        if (!title) return;
        await push().deliver({ type: 'DRIVER', id: String(w.driver_id) }, {
            title, message: text(w), link: '/taxi/driver/wallet', category: 'wallet', dedupeKey: `taxi:withdrawal:${w._id}:${event}`, data: { type: 'taxi_withdrawal', withdrawalId: String(w._id), status: event },
        });
    };
    const withdrawals = createWithdrawals({ wallet, settings, now, log, notify, ...(limits ? { limits } : {}) });
    const earnings = createEarnings();
    const admin = createFinanceAdmin({ wallet, withdrawals });
    const jobs = [{ name: 'taxi-withdrawal-repair', everyMs: repairEveryMs, run: () => withdrawals.repair() }];

    const mounts = ({ auth, limiters }) => {
        const a = createFinanceAdminRouters({ auth, limiters, wallet, withdrawals, earnings, refunds, admin });
        const d = createDriverFinanceRouters({ auth, limiters, withdrawals, admin });
        return {
            driverMounts: [
                { path: '/v1/taxi/drivers/wallet/withdrawals', handlers: [d.withdrawals] },
                { path: '/v1/taxi/drivers/wallet/payment-methods', handlers: [d.methods] },
            ],
            adminMounts: [
                { path: '/v1/taxi/admin/wallet/drivers', handlers: [a.drivers] },
                { path: '/v1/taxi/admin/wallet/withdrawals', handlers: [a.flat] },
                { path: '/v1/taxi/admin/wallet/payments', handlers: [a.payments] },
                { path: '/v1/taxi/admin/dashboard/admin-earnings', handlers: [a.earn] },
                { path: '/v1/taxi/admin/finance', handlers: [a.overview] },
                { path: '/v1/taxi/admin/payment-methods', handlers: [a.methods] },
                { path: '/v1/taxi/admin/rides', handlers: [a.rides] },
            ],
        };
    };

    return { withdrawals, earnings, admin, jobs, mounts };
};
