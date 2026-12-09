import { logger } from '../../../../platform/logger/logger.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { razorpay as defaultGateway } from '../../../../core/payments/razorpay.js';
import { createWalletTopup } from '../../../../core/wallet/walletTopup.js';
import { settingsService } from '../settings/settings.service.js';
import { createDriverWallet } from './driverWallet.service.js';
import { createSettlement } from './settlement.service.js';
import { createPayments } from './payments.service.js';
import { createRefunds } from './refunds.service.js';
import { createTasks } from './tasks.service.js';
import { createTaxiFinance } from './finance/finance.mounts.js';
import { createRidePaymentsRouter, createDriverWalletRouter, createPassengerWalletRouter, createTaxiWebhookRouter } from './money.routes.js';

/**
 * Taxi money (Slice 4A): settlement of finished rides, passenger payments (cash, wallet, Razorpay), the driver wallet, cancellation
 * fees and refunds. Built ONCE (`createTaxiMoney`) because it subscribes to the ride engine's events and registers a sweep job.
 *
 *   money.wallet       balancePaise, refreshCache, view, adjust, listLedger, negativeBalanceDrivers
 *   money.finance      withdrawals, earnings, admin (Slice 4B: driver withdrawals, admin wallet / earnings / refunds / payout methods; see finance/finance.mounts.js)
 *   money.settlement   settleRide, settleBacklog
 *   money.payments     createRideOrder, createTopupOrder, verify, payByWallet, handleWebhook, finishPending
 *   money.refunds      refundPayment({ paymentId, amountPaise?, reason, requestKey, actor })                (idempotent per requestKey)
 *   money.tasks        enqueue, enqueueRefund, sweep
 *   money.jobs         [{ name: 'taxi-settle-backlog' }]: finishes confirmed payments, settles unsettled rides, runs pending money tasks
 *   money.stop()       unsubscribe from the ride events
 *   money.mounts({ auth, limiters })  -> { ridePayments (a router for the rides mount), mounts: full mount objects }
 *
 * `subscribe: false` lets a test complete a ride WITHOUT the settlement event, to prove the sweep recovers it.
 */
export const createTaxiMoney = ({ engine, gateway = defaultGateway, config = defaultConfig, settings = settingsService, now = Date.now, log = logger, subscribe = true, sweepEveryMs = 60_000 } = {}) => {
    const wallet = createDriverWallet({ settings, log });
    const settlement = createSettlement({ wallet, events: engine?.events, now, log });
    const refunds = createRefunds({ gateway, wallet, now, log });
    const tasks = createTasks({ wallet, refunds, now, log });
    const payments = createPayments({ gateway, config, settings, settlement, wallet, tasks, now, log });
    const topup = createWalletTopup({ gateway, config });
    const finance = createTaxiFinance({ wallet, refunds, settings, now, log });

    const offs = [];
    if (subscribe && engine?.events) {
        // A completed ride is settled right away (cash: the commission is taken now; online: only once it has been paid).
        offs.push(engine.events.on('ride.completed', async ({ rideId }) => { try { await payments.autoPayWalletRide(rideId); await settlement.settleRide(rideId); } catch (err) { log.warn(`taxi settle ${rideId} failed (the sweep will retry): ${err?.message}`); } }));
        offs.push(tasks.subscribe(engine.events));
    }
    const stop = () => { offs.splice(0).forEach((off) => off?.()); };

    const sweep = async () => ({ walletRides: await payments.autoPayBacklog(), payments: await payments.finishPending(), settlement: await settlement.settleBacklog(), tasks: await tasks.sweep() });
    const jobs = [{ name: 'taxi-settle-backlog', everyMs: sweepEveryMs, run: sweep }, ...finance.jobs];

    const mounts = ({ auth, limiters }) => {
        const fin = finance.mounts({ auth, limiters });
        // The driver's wallet screen also lists the driver's own withdrawal requests.
        const driverWallet = { ...wallet, view: async (id, q) => ({ ...(await wallet.view(id, q)), withdrawalRequests: await finance.withdrawals.recentFor(id) }) };
        return {
            ridePayments: createRidePaymentsRouter({ auth, limiters, payments }),
            mounts: [
                ...fin.driverMounts, // sub-paths of /drivers/wallet: ahead of its router
                ...fin.adminMounts,
                // Ahead of the people mounts: these are sub-paths of /users and /drivers, which people.mounts.js owns.
                { path: '/v1/taxi/users/wallet', handlers: [createPassengerWalletRouter({ auth, limiters, topup })] },
                { path: '/v1/taxi/drivers/wallet', handlers: [createDriverWalletRouter({ auth, limiters, wallet: driverWallet, payments })] },
                { path: '/v1/taxi/payments/webhook', handlers: [createTaxiWebhookRouter({ limiters, payments })] },
            ],
        };
    };

    return { finance, wallet, settlement, payments, refunds, tasks, jobs, mounts, stop, sweep };
};
