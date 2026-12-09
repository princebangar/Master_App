import express from 'express';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { verifyRefreshToken } from '../../../../core/auth/token.js';
import { FoodDeliveryInstruction, instructionView } from '../orders/deliveryInstruction.model.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { publicFeeSettings, cashbackSettings } from './customerExtras.service.js';
import { referralSettings } from './referral.js';
import { razorpay as paymentGateway } from '../../../../core/payments/razorpay.js';
import { enabledPaymentMethods, PAYMENT_METHOD_LABELS, requireWalletOn, isWalletEnabled } from '../../../../core/orders/paymentMethods.js';
import { mapSettings } from '../../../../core/settings/mapSettings.js';
import { firebaseWebConfig } from '../../../../core/settings/firebaseWebConfig.js';
import { PlatformProfile } from '../../../../core/settings/platformProfile.model.js';
import { getFeatureFlags } from '../../../../core/settings/featureFlags.js';
import { ttlMemo } from '../../../../platform/cache/ttlMemo.js';

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const roleOfRefresh = (token) => { try { return String(verifyRefreshToken(String(token || '')).role).toUpperCase(); } catch { return null; } };

/**
 * Customer sign-in. Mounted at /v1/food/auth (the customer app) and, for sign-in only, at /v1/auth/unified (the shared login screen).
 *
 *   POST /user/request-otp   { phone }
 *   POST /user/verify-otp    { phone, otp, name?, ref?, fcmToken?, platform? } -> { accessToken, refreshToken, user, isNewUser, needsNamePrompt }
 *   POST /refresh-token | /logout | GET /me     customer tokens only (the food router has already rate-limited them); any other role falls through (next('router')) to its own router
 */
export const createCustomerAuthRouter = ({ limiters, authenticate, customerAuth, unified = false }) => {
    const router = express.Router();
    const guard = limiters.authRateLimiter;
    const send = (message, fn) => [guard, asyncHandler(async (req, res) => sendResponse(res, 200, message, await fn(req.body || {})))];
    const request = send('Code sent', (b) => customerAuth.requestOtp(b.phone));
    const verify = send('Verified', (b) => customerAuth.verifyOtp(b.phone, b.otp, {
        name: b.name, ref: str(b.ref, 40), fcmToken: str(b.fcmToken, 4096), platform: b.platform === 'mobile' ? 'mobile' : 'web',
    }));
    // The shared login screen names its routes without the `user/` segment.
    router.post(unified ? '/request-otp' : '/user/request-otp', ...request);
    router.post(unified ? '/verify-otp' : '/user/verify-otp', ...verify);
    if (unified) return router;

    const mine = (req, _res, next) => (roleOfRefresh(req.body?.refreshToken) === 'USER' ? next() : next('router'));

    router.post('/refresh-token', mine, asyncHandler(async (req, res) => {
        if (typeof req.body?.refreshToken !== 'string') throw ApiError.badRequest('refreshToken is required');
        return sendResponse(res, 200, 'Token refreshed', await customerAuth.refresh(req.body.refreshToken));
    }));

    router.post('/logout', mine, asyncHandler(async (req, res) => {
        await customerAuth.logout(str(req.body?.refreshToken, 2000), { fcmToken: str(req.body?.fcmToken, 4096) });
        return sendResponse(res, 200, 'Logged out', null);
    }));

    router.get('/me', authenticate, asyncHandler(async (req, res, next) => {
        if (req.user.role !== 'USER') return next('router');
        return sendResponse(res, 200, 'Profile fetched', await customerAuth.me(req.user.userId));
    }));

    return router;
};

/** The customer's own account: /v1/food/user/profile ... and /v1/food/user/wallet ... (behind authenticate + USER). */
export const createCustomerAccountRouter = ({ limiters = {}, profile, wallet, extras = null }) => {
    const router = express.Router();
    const me = (req) => req.user.userId;
    const sensitive = limiters.sensitiveActionRateLimiter || ((_q, _r, n) => n());
    const moneyLimit = limiters.moneyRateLimiter || sensitive;

    // The checkout chip list the admin manages (Delivery Instructions). Active options only, in the admin's order.
    router.get('/delivery-instructions', asyncHandler(async (_req, res) => sendResponse(res, 200, 'Delivery instructions fetched',
        (await FoodDeliveryInstruction.find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 }).limit(100).lean()).map(instructionView))));
    router.get('/profile', asyncHandler(async (req, res) => sendResponse(res, 200, 'Profile fetched', await profile.get(me(req)))));
    router.patch('/profile', asyncHandler(async (req, res) => sendResponse(res, 200, 'Profile updated', await profile.update(me(req), req.body))));
    router.delete('/profile', sensitive, asyncHandler(async (req, res) => sendResponse(res, 200, 'Account deleted', await profile.remove(me(req)))));
    router.post('/profile/profile-image', sensitive, multipartBody({ maxFiles: 1, maxFields: 5, maxBytes: 6 * 1024 * 1024, maxFileBytes: 5 * 1024 * 1024 }), asyncHandler(async (req, res) =>
        sendResponse(res, 200, 'Profile image updated', await profile.setImage(me(req), req.files.find((f) => f.field === 'file') || req.files[0]))));
    router.post('/profile/phone/request-otp', sensitive, asyncHandler(async (req, res) => sendResponse(res, 200, 'Code sent', await profile.requestPhoneChange(me(req), req.body?.phone))));
    router.post('/profile/phone/verify-otp', sensitive, asyncHandler(async (req, res) => sendResponse(res, 200, 'Phone number updated', await profile.confirmPhoneChange(me(req), req.body?.phone, req.body?.otp))));

    // No wallet (and no cashback, which lands in it) while the admin has the wallet switched off.
    router.use(['/wallet', '/cashback'], requireWalletOn(ApiError));
    router.get('/wallet', asyncHandler(async (req, res) => sendResponse(res, 200, 'Wallet fetched', { wallet: await wallet.wallet(me(req)) })));
    router.get('/wallet/transactions', asyncHandler(async (req, res) => sendResponse(res, 200, 'Transactions fetched', await wallet.transactions(me(req), { page: req.query.page, limit: req.query.limit }))));
    router.post('/wallet/topup/order', moneyLimit, asyncHandler(async (req, res) => sendResponse(res, 200, 'Order created', await wallet.createOrder(me(req), req.body?.amount))));
    router.post('/wallet/topup/verify', moneyLimit, asyncHandler(async (req, res) => {
        const r = await wallet.verify(me(req), req.body);
        return sendResponse(res, 200, r.duplicate ? 'Payment already verified' : 'Money added to wallet', { wallet: { balance: r.balance }, amount: r.amount, balance: r.balance, alreadyCredited: r.duplicate, ...(r.bonus ? { bonus: r.bonus } : {}) });
    }));

    if (extras) {
        const q = (req) => req.query || {};
        // What the cart needs before checkout (cash-on-delivery ceilings). Same answer as the public /admin/fee-settings/public.
        // The payment methods the admin has switched on for this module: the checkout shows only these.
        router.get('/payment-methods', asyncHandler(async (_req, res) => { let methods = await enabledPaymentMethods('food'); /* online is offered only when the gateway has keys */ if (methods.includes('razorpay') && !(await paymentGateway.keyId().catch(() => ''))) methods = methods.filter((m) => m !== 'razorpay'); return sendResponse(res, 200, 'Payment methods fetched', { methods, labels: PAYMENT_METHOD_LABELS }); }));
        router.get('/fee-settings', asyncHandler(async (_req, res) => sendResponse(res, 200, 'Fee settings fetched', await publicFeeSettings())));
        router.get('/cashback', asyncHandler(async (req, res) => sendResponse(res, 200, 'Cashback history fetched', await extras.cashbackHistory(me(req), q(req)))));
        router.get('/refunds', asyncHandler(async (req, res) => sendResponse(res, 200, 'Refund history fetched', await extras.refundHistory(me(req), q(req)))));
        router.get('/referrals/stats', asyncHandler(async (req, res) => sendResponse(res, 200, 'Referral stats fetched successfully', await extras.referralStats(me(req)))));
        router.get('/referrals/details', asyncHandler(async (req, res) => sendResponse(res, 200, 'Referral details fetched successfully', await extras.referralDetails(me(req)))));
        router.post('/safety-emergency-reports', sensitive, asyncHandler(async (req, res) => {
            const r = await extras.createSafetyReport(me(req), req.body);
            return sendResponse(res, r.duplicate ? 200 : 201, 'Safety emergency report submitted successfully', { report: r.report });
        }));
        router.get('/safety-emergency-reports', asyncHandler(async (req, res) => sendResponse(res, 200, 'Safety emergency reports fetched successfully', await extras.listSafetyReports(me(req), q(req)))));
        router.post('/support/ticket', sensitive, asyncHandler(async (req, res) => {
            const r = await extras.createTicket(me(req), req.body);
            return sendResponse(res, r.duplicate ? 200 : 201, 'Ticket created', { ticket: r.ticket });
        }));
        router.get('/support/my-tickets', asyncHandler(async (req, res) => sendResponse(res, 200, 'Tickets fetched', await extras.listTickets(me(req), q(req)))));
        // Cross-device cart continuity only: checkout never prices this snapshot.
        router.put('/cart', asyncHandler(async (req, res) => sendResponse(res, 200, 'Cart synced successfully', await extras.syncCart(me(req), req.body))));
        router.get('/cart', asyncHandler(async (req, res) => sendResponse(res, 200, 'Cart fetched', await extras.getCart(me(req)))));
    }

    return router;
};

/**
 * Public figures the customer app reads before anyone signs in. Mounted ahead of the admin guard:
 *   GET /v1/food/admin/fee-settings/public        { codOrderLimit?, maxAvailableCashLimit? }
 *   GET /v1/food/admin/cashback-settings/public   { cashbackSettings }
 *   GET /v1/app-config                            { walletEnabled, enabledServices: { food, rides, dailyneeds, services }, features: { food, taxi, qc, services }, rideServices: { bikeTaxi, parcel, outstation, rental }, heroImages: { food, rides, dailyneeds }, footer: { enabled, brand, food, dailyneeds, rides }, grocery: { searchHint, listHeading }, auth: { loginImage, signupImage, verifyImage, primaryColor, buttonFrom, buttonTo }, legal: { terms, privacy } }   ('' = not set by the admin; legal says which policy pages have text)
 *   GET /v1/food/referral-settings                { referralSettings: { referralRewardUser, referralRewardDelivery, referralLimitUser, referralLimitDelivery } }
 */
// the admin's settings page changes rarely and every app start reads it: 10 s in this process
const appConfigDoc = ttlMemo(10_000, () => PlatformProfile.findById('platform').select('customerApp legal.terms legal.privacy').lean());
export const createCustomerPublicMounts = () => {
    const cache = (res, s) => res.setHeader('Cache-Control', `public, max-age=${s}`);
    const fee = express.Router();
    fee.get('/', asyncHandler(async (_req, res) => { cache(res, 15); return sendResponse(res, 200, 'Fee settings fetched', await publicFeeSettings()); }));
    const cashback = express.Router();
    cashback.get('/', asyncHandler(async (_req, res) => { cache(res, 60); return sendResponse(res, 200, 'Cashback settings fetched', { cashbackSettings: await cashbackSettings() }); }));
    const referral = express.Router();
    referral.get('/', asyncHandler(async (_req, res) => { cache(res, 60); return sendResponse(res, 200, 'Referral settings fetched successfully', { referralSettings: await referralSettings() }); }));
    // What the customer apps switch on or off before anyone signs in (so a guest sees no wallet either).
    const appConfig = express.Router();
    appConfig.get('/', asyncHandler(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        // The pictures behind the top of each home tab, set in Master > Platform settings > Customer app. '' = none set.
        const [doc0, features] = await Promise.all([appConfigDoc(), getFeatureFlags()]);
        const doc = doc0 || {};
        const c = doc.customerApp || {};
        const abs = (u) => (String(u || '').startsWith('/') ? `${req.protocol}://${req.get('host')}${u}` : (u || ''));
        const hex = (x) => (/^#[0-9a-fA-F]{6}$/.test(x || '') ? x : '');
        const has = (html) => String(html || '').replace(/<[^>]*>/g, '').trim().length > 0;
        return sendResponse(res, 200, 'OK', {
            walletEnabled: await isWalletEnabled(),
            // which whole services the app offers (all on until the admin switches one off)
            // A module switched off in Master > Feature flags is off here too, whatever the admin's own switch says.
            enabledServices: { food: features.food && c.enabledServices?.food !== false, rides: features.taxi && c.enabledServices?.rides !== false, dailyneeds: features.qc && c.enabledServices?.dailyneeds !== false, services: features.services && c.enabledServices?.services !== false },
            // which whole modules this deployment offers (Master > Feature flags)
            features,
            heroImages: { food: abs(c.foodHeroUrl), rides: abs(c.ridesHeroUrl), dailyneeds: abs(c.dailyneedsHeroUrl) },
            // which of the four tiles at the top of the Rides tab are shown (all on until the admin switches one off)
            rideServices: { bikeTaxi: c.rideServices?.bikeTaxi !== false, parcel: c.rideServices?.parcel !== false, outstation: c.rideServices?.outstation !== false, rental: c.rideServices?.rental !== false },
            // the closing line of the Food and Dailyneeds home pages (the admin's words, or the built-in ones)
            footer: {
                enabled: c.footerEnabled !== false,
                brand: c.footerBrand || 'aodo',
                food: c.footerFoodTagline || 'Great food, delivered to your door.',
                dailyneeds: c.footerDailyneedsTagline || 'Fresh essentials, delivered to your doorstep.',
                rides: c.footerRidesTagline || 'Safe rides, wherever you are going.',
            },
            // words on the Grocery list screen
            grocery: { searchHint: c.grocerySearchHint || 'Search for products...', listHeading: c.groceryListHeading || 'Popular Products' },
            // the log in / sign up screens: picture, brand colour, button gradient ('' = the app's built-in look), and which policy pages have text
            auth: { loginImage: abs(c.loginImageUrl), signupImage: abs(c.signupImageUrl || c.loginImageUrl), verifyImage: abs(c.verifyImageUrl), primaryColor: hex(c.authPrimaryColor), buttonFrom: hex(c.authButtonFrom), buttonTo: hex(c.authButtonTo) },
            legal: { terms: has(doc.legal?.terms), privacy: has(doc.legal?.privacy) },
        });
    }));
    const env = express.Router();
    env.get('/', asyncHandler(async (_req, res) => { cache(res, 30); return sendResponse(res, 200, 'OK', { VITE_GOOGLE_MAPS_API_KEY: await mapSettings.getGoogleMapsApiKey(), FIREBASE_CONFIG_SOURCE: 'environment', ...firebaseWebConfig() }); }));
    return [
        { path: '/v1/food/admin/fee-settings/public', handlers: [fee] },
        { path: '/v1/food/admin/cashback-settings/public', handlers: [cashback] },
        { path: '/v1/food/referral-settings', handlers: [referral] },
        { path: '/v1/app-config', handlers: [appConfig] },
        // Old name of /v1/env/public (browser-safe keys: the Maps JavaScript key and the Firebase web config).
        { path: '/v1/food/public/env', handlers: [env] },
    ];
};
