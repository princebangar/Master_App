import express from 'express';
import { createAdminStockRouter } from '../stock/stock.routes.js';
import { requireRoles, ROLES } from '../../../../core/auth/guards.js';
import { loadAdmin } from '../../../../core/identity/adminGuard.js';
import { AdminAccount, publicAdmin } from '../../../../core/identity/admin.model.js';
import { servicesAccessOf } from '../../../../core/identity/permissions.js';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { ok } from './lib/kit.js';
import { createAdminAuth } from './adminAuth.routes.js';
import { createAdminAccountsRouter } from './adminAccounts.routes.js';
import { createRestaurantsAdminRouter } from './restaurants.admin.routes.js';
import { createPartnerDocumentsAdminRouter } from '../../../../core/partners/partnerDocuments.routes.js';
import { createRestaurantMenuToolsAdminRouter } from './restaurantMenuTools.admin.routes.js';
import { createMenuAdminRouter } from './menu.admin.routes.js';
import { createOrdersAdminRouter } from './orders.admin.routes.js';
import { createDeliveryAdminRouter } from './delivery.admin.routes.js';
import { createRiderOpsAdminRouter } from './riderOps.admin.routes.js';
import { createCustomersAdminRouter } from './customers.admin.routes.js';
import { createOffersAdminRouter } from './offers.admin.routes.js';
import { createMoneyToolsAdminRouter } from './moneyTools.admin.routes.js';
import { createZonesAdminRouter } from './zones.admin.routes.js';
import { createDashboardAdminRouter } from './dashboard.admin.routes.js';
import { createEngageAdminRouter } from './engage.admin.routes.js';
import { createCancellationAdminRouter } from './cancellation.admin.routes.js';
import { createPricingAdminRouter, createBusinessAdminRouter, createBusinessPublicRouter, createPlatformSettingsRouter, createPublicEnvRouter } from './settings.admin.routes.js';
import { createCmsAdminRouter, createLandingMounts } from '../landing/landing.routes.js';
import { createAdminPagesRouter, createPageMetaPublicRouter } from './adminPages.admin.routes.js';

/** Bodies that are HTML by design (CMS pages); xss-clean would show visible tags and compound on every save. */
export const ADMIN_XSS_EXEMPT = [/\/qc\/admin\/pages-social-media\//, /\/admin\/landing-page\/settings/, /\/platform\/settings\/profile/];

/** The /qc/admin router with every area mounted. Exported so a test can walk every route. */
export const buildAdminRouter = ({ lifecycle, dispatch, deps = {} }) => {
    const admin = express.Router();
    admin.use('/admin-management', createAdminAccountsRouter(deps.accounts || {}));
    // The panel registers this device for push (a web push token, at most 20 devices kept): same as the Food panel, same admin account.
    admin.post('/fcm-tokens/save', asyncHandler(async (req, res) => {
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        if (!token || token.length > 4096) throw ApiError.badRequest('A valid token is required');
        await AdminAccount.updateOne({ _id: req.admin.id }, { $pull: { fcmTokens: token } });
        await AdminAccount.updateOne({ _id: req.admin.id }, { $push: { fcmTokens: { $each: [token], $slice: -20 } } });
        ok(res, null, 'Token saved');
    }));
    const removeToken = asyncHandler(async (req, res) => {
        const token = String(req.params.token || req.body?.token || '').trim();
        if (token) await AdminAccount.updateOne({ _id: req.admin.id }, { $pull: { fcmTokens: token } });
        ok(res, null, 'Token removed');
    });
    admin.delete('/fcm-tokens/remove/:token', removeToken);
    admin.delete('/fcm-tokens/remove', removeToken);
    // Order matters where a fixed path would otherwise be read as an id (/delivery/support-tickets vs /delivery/:id).
    admin.use(createEngageAdminRouter());
    admin.use(createAdminPagesRouter(deps.pages || {})); // cashback, wallet bonus/add fund, expense report, SEO, notification settings, add rider
    admin.use(createCmsAdminRouter());
    admin.use(createDashboardAdminRouter());
    admin.use(createZonesAdminRouter());
    admin.use(createPartnerDocumentsAdminRouter('qc')); // the documents a partner uploads at sign-up: /partner-documents
    admin.use(createRestaurantsAdminRouter());
    admin.use(createRestaurantMenuToolsAdminRouter()); // /restaurants/:id/{analytics,combos,menu}
    admin.use(createMoneyToolsAdminRouter()); // commission schedules, global price adjustment, /foods/:id/standing-adjustment (before /foods/:id)
    admin.use('/stock', createAdminStockRouter()); // per-size stock of every store (a product permission)
    admin.use(createMenuAdminRouter());
    admin.use(createOrdersAdminRouter({ lifecycle }));
    admin.use(createRiderOpsAdminRouter(dispatch ? { dispatch } : {})); // before /delivery/:id
    admin.use(createDeliveryAdminRouter());
    admin.use(createCustomersAdminRouter());
    admin.use(createOffersAdminRouter());
    admin.use(createPricingAdminRouter());
    admin.use(createCancellationAdminRouter());
    admin.use(createBusinessAdminRouter(deps.business || {}));
    return admin;
};

/**
 * Every admin-panel mount of the food vertical, in one list for food.module.js to spread in.
 *
 * Auth paths are public (login) or admin-token-only; everything under /qc/admin sits behind
 * `auth.authenticate` -> ADMIN role -> `loadAdmin` (re-reads the account every request) and each route then names the
 * permission it needs. Admin tokens that fail those checks never reach a route.
 */
export const createAdminMounts = ({ auth, limiters, lifecycle, dispatch, deps = {} }) => {
    const adminAuth = createAdminAuth({ auth, limiters, ...(deps.auth || {}) });
    const guard = [auth.authenticate, requireRoles(ROLES.ADMIN), loadAdmin];
    const landing = createLandingMounts({ auth });

    const admin = buildAdminRouter({ lifecycle, dispatch, deps });

    const platform = express.Router();
    platform.use('/settings', createPlatformSettingsRouter());
    // What the panel may show this admin: the sidebar filters its menu by this record.
    platform.get('/admins/me', asyncHandler(async (req, res) => {
        const a = await AdminAccount.findById(req.admin.id).lean();
        const isSuperAdmin = req.admin.isSuper;
        ok(res, {
            ...publicAdmin(a),
            isSuperAdmin,
            zoneIds: req.admin.zoneIds,
            servicesAccess: servicesAccessOf(a),
        });
    }));

    // Admin SIGN-IN, accounts and the /platform area stay Food's and the platform's (one admin identity for every panel): QC only mounts
    // its own business routes here.
    return [
        { path: '/v1/qc/admin/business-settings/public', handlers: [createBusinessPublicRouter()] },
        { path: '/v1/qc/page-meta', handlers: [createPageMetaPublicRouter()] },
        ...landing.mounts,
        { path: '/v1/qc/admin', handlers: [...guard, admin] },
    ];
};
