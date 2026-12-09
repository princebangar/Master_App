import express from 'express';
import { sendResponse } from '../../platform/http/response.js';
import { defineModule } from '../../platform/modules/defineModule.js';
import { requireRoles, requireVerticalRider, ROLES } from '../../core/auth/guards.js';
import { createAddressRouter } from '../../core/customers/address.routes.js';
import { QCSeller } from './domains/restaurants/restaurant.model.js';
import { QCDeliveryPartner } from './domains/delivery/deliveryPartner.model.js';
import { createPublicCategoryRouter } from './domains/menu/category.routes.js';
import { createPublicZonesRouter } from './domains/restaurants/publicZones.routes.js';
import { createWishlistRouter } from './domains/wishlist/wishlist.routes.js';
import { createCheckoutRouter } from './domains/checkout/checkout.routes.js';
import { createPublicRestaurants } from './domains/restaurants/publicRestaurants.service.js';
import { createPublicRestaurantsRouter, createSearchRouter } from './domains/restaurants/publicRestaurants.routes.js';
import { createOrderLifecycle } from './domains/orders/orderLifecycle.service.js';
import { createCustomerOrders } from './domains/orders/customerOrders.service.js';
import { createRestaurantOrders } from './domains/orders/restaurantOrders.service.js';
import { createSettlementService } from './domains/orders/settlement.service.js';
import { createCustomerOrdersRouter, createPaymentWebhookRouter, createRestaurantOrdersRouter } from './domains/orders/orders.routes.js';
import { createDispatchService } from './domains/delivery/dispatch.service.js';
import { createRiderOrders } from './domains/delivery/riderOrders.service.js';
import { createDeliveryRouter } from './domains/delivery/delivery.routes.js';
import { createOrderRefuseRouter } from '../../core/orders/offerRefuse.routes.js';
import { registerLocationTarget } from '../../core/tracking/locationSharing.js';
import { createAdminMounts, ADMIN_XSS_EXEMPT } from './domains/admin/admin.routes.js';
import { createQCAuth } from './domains/auth/foodAuth.service.js';
import { createQCAuthRouter, createPushTokenRouter } from './domains/auth/foodAuth.routes.js';
import { createPartnerAccount } from './domains/partner/partnerAccount.service.js';
import { createPartnerStore } from './domains/partner/partnerStore.service.js';
import { createPartnerZones } from './domains/partner/partnerZones.service.js';
import { createPartnerReferral } from './domains/partner/restaurantReferral.js';
import { createPartnerMenu } from './domains/partner/partnerMenu.service.js';
import { createPartnerOffers } from './domains/partner/partnerOffers.service.js';
import { createPartnerFinance } from './domains/partner/partnerFinance.service.js';
import { createPartnerRouter } from './domains/partner/partner.routes.js';
import { createRiderAccount } from './domains/rider/riderAccount.service.js';
import { createRiderMoney } from './domains/rider/riderMoney.service.js';
import { createRiderPublicRouter, createRiderRouter } from './domains/rider/rider.routes.js';
import { createRiderQr } from './domains/delivery/riderQr.service.js';
import { createCustomerAuth } from './domains/customer/customerAuth.service.js';
import { createCustomerProfile } from './domains/customer/customerProfile.service.js';
import { createCustomerAuthRouter, createCustomerAccountRouter, createCustomerPublicMounts } from './domains/customer/customer.routes.js';
import { createCustomerExtras } from './domains/customer/customerExtras.service.js';
import { createDiningPublicRouter } from './domains/dining/diningPublic.routes.js';
import { createWalletTopup } from '../../core/wallet/walletTopup.js';
import { createSupportService } from '../../core/support/tickets.js';
import { createInboxRouter } from '../../core/notifications/inbox.js';
import { reconcilePayouts } from '../../core/wallet/payout.js';
import { createReconciliation } from '../../core/payments/reconciliation.js';
import { QCOrder } from './domains/orders/order.model.js';
import { createPartnerOnboarding } from './domains/partner/onboarding.service.js';
import { createPartnerOnboardingRouter } from './domains/partner/onboarding.routes.js';
import { createPartnerStockRouter } from './domains/stock/stock.routes.js';
import { registerQCPushTokens, attachQCSockets } from './sockets/food.realtime.js';
import { startCashbackOnDelivery } from './domains/admin/cashback.js';
import { applyTopupBonus } from './domains/admin/walletBonus.js';
// import { registerQCNotificationPrefs } from './domains/admin/notificationPrefs.js';
import { createChatService } from './domains/chat/chat.service.js';
import { createChatRouter } from './domains/chat/chat.routes.js';
import { createReturnsService } from './domains/returns/returns.service.js';
import { createCustomerReturnsRouter, createStoreReturnsRouter, createRiderReturnsRouter } from './domains/returns/returns.routes.js';

/**
 * Quick Commerce: restaurants and food ordering.
 *
 * Paths are the ones the shipped apps and the admin panel already call (/api/v1/qc/...),
 * so nothing on the client side changes.
 *
 * `createQuickCommerceModule(deps)` lets a test (or another deployment) swap the payment gateway and clock; the registry uses
 * the default `foodModule`.
 */
export const createQuickCommerceModule = ({ gateway, now, admin, otp } = {}) => {
    const clock = now ? { now } : {};
    const dispatch = createDispatchService(clock);
    const riderQr = createRiderQr({ ...(gateway ? { gateway } : {}), ...clock });
    const lifecycle = createOrderLifecycle({ ...(gateway ? { gateway } : {}), ...clock, onPaymentLinkPaid: riderQr.handlePaid, onWalletPayment: (payment) => walletTopup.settleCaptured(payment) });
    const paymentReconciliation = createReconciliation({ vertical: 'quickCommerce', Order: QCOrder, lifecycle, ...(gateway ? { gateway } : {}) });
    const settlement = createSettlementService(clock);
    const customerOrders = createCustomerOrders();
    const returns = createReturnsService({ settlement, ...clock });
    const restaurantOrders = createRestaurantOrders({ lifecycle, dispatch, ...clock });
    const rider = createRiderOrders({ settlement, ...clock });
    registerLocationTarget('rider:qc', (id, fix) => rider.backgroundLocation(id, fix));
    const publicRestaurants = createPublicRestaurants(clock);

    // Restaurant and rider everyday work (slice 2): sign-in, onboarding, profile, menu, offers, money, help.
    const foodAuth = createQCAuth(otp ? { otp } : {});
    const onboarding = createPartnerOnboarding({ foodAuth }); // /v1/qc/partner: the store sign-up
    const customerAuth = createCustomerAuth(otp ? { otp } : {});
    const walletTopup = createWalletTopup({ ...(gateway ? { gateway } : {}), onCredited: applyTopupBonus }); // admin's Wallet Bonus on a top-up
    const support = createSupportService();
    const partner = {
        account: createPartnerAccount({ ...clock, ...(otp ? { otp } : {}) }), menu: createPartnerMenu(clock), offers: createPartnerOffers(clock), finance: createPartnerFinance(clock),
        storeDetails: createPartnerStore(clock), zones: createPartnerZones(), referral: createPartnerReferral(),
    };
    const riderAccount = createRiderAccount(clock);
    const chat = createChatService(now ? { now: () => new Date(+now()) } : {});
    const riderMoney = createRiderMoney({ ...(gateway ? { gateway } : {}), ...clock });

    registerQCPushTokens(); // push can now reach stores' and riders' devices
    startCashbackOnDelivery(); // QC's own Cashback offers, paid once when a QC order is delivered (a Food order id is simply not found here)
    // Not registered: notification wording/channels are one global setting in core today and registering QC's would overwrite Food's (see docs/qc/PLAN.md, open items).

    return defineModule({
        name: 'qc',
        attachSockets: attachQCSockets, // restaurant / rider / tracking / location events (sockets/food.sockets.js)

        // How a RESTAURANT or DELIVERY_PARTNER account is looked up on every request: it must exist and not be
        // rejected. (A store sent back to review keeps its panel but not new orders.)
        accountResolvers: {
            RESTAURANT: async (id) => {
                const r = await QCSeller.findById(id).select('status deletedAt').lean();
                return r && !r.deletedAt ? { vertical: 'quickCommerce', status: r.status } : null; // a closed account is gone
            },
            DELIVERY_PARTNER: async (id) => {
                const p = await QCDeliveryPartner.findById(id).select('status vertical deletedAt').lean();
                return p && !p.deletedAt ? { vertical: p.vertical || 'quickCommerce', status: p.status } : null;
            },
        },

        // The webhook's signature is over the exact bytes, so its route keeps the raw body.
        http: { rawBodyPaths: ['/payments/webhook'], xssExempt: ADMIN_XSS_EXEMPT },

        mounts: ({ auth, limiters }) => {
            const customer = express.Router();
            customer.use(createCustomerAccountRouter({ limiters, profile: createCustomerProfile({ ...(otp ? { otp } : {}), ...(now ? { now: () => +now() } : {}), invalidate: auth.invalidate }), wallet: walletTopup, extras: createCustomerExtras({ support, ...(now ? { now } : {}) }) }));
            customer.use('/addresses', createAddressRouter());
            customer.use(createWishlistRouter());

            const ordersRouter = express.Router();
            ordersRouter.use(createCheckoutRouter({ limiters }));
            ordersRouter.use(createCustomerReturnsRouter({ limiters, returns }));
            ordersRouter.use(createCustomerOrdersRouter({ limiters, lifecycle, customerOrders }));

            const health = express.Router();
            health.get('/', (_req, res) => sendResponse(res, 200, 'OK', { module: 'qc', status: 'UP' }));
            return [
                { path: '/v1/qc/health', handlers: [health] },
                // Admin panel: sign-in, accounts, and every /qc/admin route (slice 3). Listed first so its auth paths win.
                // Public customer figures that live under /qc/admin/... paths: ahead of the admin guard.
                ...createCustomerPublicMounts(),
                ...createAdminMounts({ auth, limiters, lifecycle, dispatch, deps: admin }),
                // Public: the home screen asks for categories, restaurants and offers before the customer signs in.
                { path: '/v1/qc/restaurant/categories/public', handlers: [createPublicCategoryRouter()] },
                { path: '/v1/qc/zones', handlers: [createPublicZonesRouter()] },
                { path: '/v1/qc/dining', handlers: [createDiningPublicRouter()] },
                { path: '/v1/qc/partner', handlers: [createPartnerOnboardingRouter({ onboarding, limiters })] },
                { path: '/v1/qc/restaurant/stock', handlers: [auth.authenticate, requireRoles(ROLES.RESTAURANT), createPartnerStockRouter()] },
                { path: '/v1/qc/restaurant/orders', handlers: [auth.authenticate, requireRoles(ROLES.RESTAURANT), createRestaurantOrdersRouter({ limiters, restaurantOrders })] },
                { path: '/v1/qc/restaurant/returns', handlers: [auth.authenticate, requireRoles(ROLES.RESTAURANT), createStoreReturnsRouter({ limiters, returns })] },
                // Public browsing first (it owns /restaurants, /deals), then the partner's own routes (sign-up, then everything behind sign-in).
                { path: '/v1/qc/restaurant', handlers: [createPublicRestaurantsRouter({ publicRestaurants }), createPartnerRouter({ authenticate: auth.authenticate, limiters, support, ...partner })] },
                // Restaurant and rider sign-in, refresh, logout and /me (admin and customer tokens pass through to their own handlers).
                { path: '/v1/qc/auth', handlers: [createQCAuthRouter({ limiters, authenticate: auth.authenticate, foodAuth }), createCustomerAuthRouter({ limiters, authenticate: auth.authenticate, customerAuth })] },
                { path: '/v1/qc/auth/unified', handlers: [createCustomerAuthRouter({ limiters, authenticate: auth.authenticate, customerAuth, unified: true })] }, // old spelling
                // Order chat (customer, restaurant, rider) and support chat (ADMIN inbox), same paths as the old backend.
                { path: '/v1/qc/chat', handlers: [auth.authenticate, requireRoles(ROLES.USER, ROLES.RESTAURANT, ROLES.DELIVERY_PARTNER, ROLES.ADMIN), createChatRouter({ chat, limiters })] },
                { path: '/v1/qc/notifications', handlers: [auth.authenticate, requireRoles(ROLES.USER, ROLES.RESTAURANT, ROLES.DELIVERY_PARTNER), createInboxRouter()] },
                // GET /check is public (old health check); everything else signs in inside the router.
                { path: '/v1/qc/fcm-tokens', handlers: [createPushTokenRouter({ foodAuth, customerAuth, limiters, authenticate: auth.authenticate, guard: requireRoles(ROLES.USER, ROLES.RESTAURANT, ROLES.DELIVERY_PARTNER) })] },
                { path: '/v1/qc/search', handlers: [createSearchRouter({ publicRestaurants })] },
                { path: '/v1/qc/payments/webhook', handlers: [limiters.webhookRateLimiter, createPaymentWebhookRouter({ lifecycle })] },
                { path: '/v1/qc/user', handlers: [auth.authenticate, requireRoles(ROLES.USER), customer] },
                { path: '/v1/qc/orders', handlers: [auth.authenticate, requireRoles(ROLES.USER), ordersRouter] },
                // Rider: sign-up needs no token; the account and money routes come before the order routes so the ones they name win.
                {
                    path: '/v1/qc/delivery',
                    handlers: [
                        createOrderRefuseRouter({ limiters, dispatch, scope: 'order:qc' }), // the floating request card's Reject (signed pass, no sign-in)
                        createRiderPublicRouter({ limiters, account: riderAccount }),
                        auth.authenticate, requireVerticalRider('quickCommerce'),
                        createRiderRouter({ limiters, account: riderAccount, money: riderMoney, qr: riderQr, support }),
                        createRiderReturnsRouter({ limiters, returns }),
                        createDeliveryRouter({ limiters, dispatch, rider }),
                    ],
                },
            ];
        },

        jobs: [
            { name: 'qc-dispatch-sweep', everyMs: 15_000, run: () => dispatch.sweep() },
            { name: 'qc-settle-backlog', everyMs: 60_000, run: () => settlement.settleBacklog() },
            { name: 'qc-expire-stale-orders', everyMs: 60_000, run: () => lifecycle.expireStale() },
            { name: 'qc-returns-sweep', everyMs: 30_000, run: () => returns.sweep() },
            { name: 'qc-payout-reconcile', everyMs: 60_000, run: () => reconcilePayouts() },
            { name: 'qc-payment-reconcile', everyMs: 5 * 60_000, run: () => paymentReconciliation.sweep() },
        ],
    });
};

export const quickCommerceModule = createQuickCommerceModule();
