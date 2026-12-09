import { logger } from '../../../../../platform/logger/logger.js';
import { settingsService } from '../../settings/settings.service.js';
import { initPromoModels } from './promo.models.js';
import { createPromoService } from './promo.service.js';
import { createPromoAdmin } from './promo.admin.routes.js';
import { createPromoPublicRouter } from './promo.public.routes.js';
import { createBannerAdminRouter, createBannerPublicRouter } from './banner.routes.js';
import { createReferrals } from './referral.service.js';
import { createReferralAdminRouter, createReferralPublicRouter } from './referral.routes.js';
import { createBroadcasts } from './broadcast.service.js';
import { createBroadcastAdminRouter } from './broadcast.routes.js';

/**
 * Taxi promos, referrals, banners and admin notifications (Slice 5C). Built ONCE (`createPromos`) next to the ride engine because it
 * installs into it and subscribes to its events:
 *
 *   installs   engine.hooks.applyPromo({ userId, code, fare, context, reserve? })  the ONE check the quote, the validate call and the booking
 *                                       use; without `reserve` it only answers (what the quote shows), with `reserve: { rideId, idempotencyKey }`
 *                                       it also takes a use atomically and returns what the booking charges.
 *              engine.hooks.releasePromo({ rideId })  gives the use back (a booking that failed after the use was taken).
 *   listens    ride.completed       the use stays (reserved -> applied)
 *              ride.cancelled / ride.no_driver   the use goes back (reserved -> cancelled), once
 *              money.settled        referral rewards (after the referee's settled ride)
 *   jobs       taxi-promo-reconcile (releases/applies reservations an event missed), taxi-referral-catchup, taxi-broadcast-send
 *
 * Mounts (all under /api/v1/taxi): admin `/admin/promos`, `/admin/promotions/bootstrap`, `/admin/banners`, `/admin/notifications`,
 * `/admin/referral` and `/admin/referrals` (same router, both spellings); passenger `/promos`; public `/banners`, `/common/referrals`.
 *
 * `createPromos({ engine, realtime, money, ...deps })`: tests inject `now`, `push` (the push service) and `broadcast` options.
 */
export const createPromos = ({ engine, money = null, now = engine?.now || Date.now, settings = null, push, broadcast = {}, log = logger } = {}) => {
    const service = createPromoService({ now, ...(settings ? { settings } : {}), log });
    const referrals = createReferrals({ money, now, log });
    const broadcasts = createBroadcasts({ now, ...(push ? { push } : {}), ...broadcast, log });
    const guard = async (name, fn) => { try { await fn(); } catch (err) { log.warn(`taxi ${name} failed: ${err?.message}`); } };

    // ---- the engine hooks
    const applyPromo = async ({ userId, code, fare, context = {}, reserve = null }) => {
        const ev = await service.evaluate({ userId, code, fare, context });
        if (!reserve) return service.publicView(ev);
        const taken = await service.reserve({ evaluation: ev, userId, rideId: reserve.rideId, idempotencyKey: reserve.idempotencyKey || '', context });
        return { promoId: taken.promoId, code: taken.code, discount: taken.discount, payable: ev.payable };
    };
    if (engine?.hooks) { engine.hooks.applyPromo = applyPromo; engine.hooks.releasePromo = ({ rideId }) => service.release({ rideId }); }

    // ---- the events
    const offs = [];
    if (engine?.events) {
        offs.push(engine.events.on('ride.completed', ({ rideId }) => guard('promo consume', () => service.consume({ rideId }))));
        offs.push(engine.events.on('ride.cancelled', ({ rideId }) => guard('promo release', () => service.release({ rideId }))));
        offs.push(engine.events.on('ride.no_driver', ({ rideId }) => guard('promo release', () => service.release({ rideId }))));
        offs.push(engine.events.on('money.settled', ({ rideId }) => guard('referral reward', () => referrals.process({ rideId }))));
    }
    const stop = () => { offs.splice(0).forEach((off) => off?.()); };

    const jobs = [
        { name: 'taxi-promo-reconcile', everyMs: 5 * 60_000, run: () => service.reconcile() },
        { name: 'taxi-referral-catchup', everyMs: 5 * 60_000, run: () => referrals.catchUp() },
        { name: 'taxi-broadcast-send', everyMs: 10_000, run: () => broadcasts.run() },
    ];

    const mounts = ({ auth, limiters = {} }) => {
        const admin = createPromoAdmin({ auth });
        const referralAdmin = createReferralAdminRouter({ auth, referrals, now });
        return [
            { path: '/v1/taxi/admin/promos', handlers: [admin.router] },
            { path: '/v1/taxi/admin/promotions', handlers: [admin.bootstrap] },
            { path: '/v1/taxi/admin/banners', handlers: [createBannerAdminRouter({ auth })] },
            { path: '/v1/taxi/admin/notifications', handlers: [createBroadcastAdminRouter({ auth, broadcasts })] },
            { path: '/v1/taxi/admin/referral', handlers: [referralAdmin] },
            { path: '/v1/taxi/admin/referrals', handlers: [createReferralAdminRouter({ auth, referrals, now })] },
            { path: '/v1/taxi/promos', handlers: [createPromoPublicRouter({ auth, limiters, promos: service, fare: engine.fare })] },
            { path: '/v1/taxi/banners', handlers: [createBannerPublicRouter({ now, limiters })] },
            { path: '/v1/taxi/common/referrals', handlers: [createReferralPublicRouter({ referrals, limiters })] },
        ];
    };

    return { applyPromo, promos: service, referrals, broadcasts, mounts, jobs, stop, init: initPromoModels, settingsService };
};
