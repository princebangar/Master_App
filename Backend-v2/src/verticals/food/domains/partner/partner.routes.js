import express from 'express';
import { createPartnerDocumentsPublicRouter } from '../../../../core/partners/partnerDocuments.routes.js';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { sendResponse } from '../../../../platform/http/response.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { requireRoles, ROLES } from '../../../../core/auth/guards.js';
import { idempotency } from '../../../../core/idempotency/idempotency.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { uploadLimits, requireFile } from '../../../../core/files/files.module.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { z } from 'zod';
import { FeedbackExperience } from '../admin/engage.models.js';
import { createComboService } from '../menu/comboService.js';
import { readStore99 } from '../menu/store99.js';
import { listActiveBrands } from '../menu/itemBrands.js';
import { images as defaultImages } from './images.js';
import { config as defaultConfig } from '../../../../platform/config/env.js';
import { hmacSha256Hex, safeSignatureEqual } from '../../../../platform/util/safeCompare.js';

/**
 * The restaurant partner's endpoints under /v1/food/restaurant. Three are public (sign-up, the sign-up document upload and
 * the customer-facing reviews list); everything else requires sign-in as a RESTAURANT and acts on the token's own restaurant.
 * The restaurant id is NEVER read from the request path or body.
 *
 * Mounted AFTER the public browsing router: paths that router owns (/restaurants, /deals, /categories/public) are answered
 * there, everything else reaches this one. Anything unmatched falls through to the 404 handler.
 */
const send = (res, message, data, status = 200) => sendResponse(res, status, message, data);

// Where a sign-up document goes: identity papers are private, everything else is a public photo.
const PRIVATE_FOLDERS = new Set(['pan', 'gst', 'fssai', 'documents', 'kyc', 'bank']);
const folderWord = (raw) => String(raw || '').toLowerCase().split(/[\\/]+/).pop().replace(/[^a-z0-9_-]/g, '');

export const createPartnerRouter = ({ authenticate, limiters, account, menu, offers, finance, outlets, outletDetails, zones, referral, support, storage = fileStorage, combos = createComboService({ images: defaultImages }), config = defaultConfig, now = Date.now }) => {
    const router = express.Router();
    const mp = multipartBody(uploadLimits());

    // The menu sheet as a short-lived link the phone's browser can download (the app cannot save a file itself; a browser
    // sends no token). The link names the restaurant, the format and an expiry, signed with the server secret.
    const TEMPLATE_LINK_TTL_MS = 10 * 60_000;
    const templateSig = (r, f, exp) => hmacSha256Hex(config.auth.refreshSecret, `menu-template|${r}|${f}|${exp}`);

    // ------------------------------------------------------------------ public
    router.use(createPartnerDocumentsPublicRouter('food')); // GET /documents-config: what the sign-up form asks for
    router.post('/register', limiters.registrationRateLimiter, mp, asyncHandler(async (req, res) =>
        send(res, 'Registration submitted for approval', await account.register(req.body || {}, req.files), 201)));

    // An applicant the admin turned down cannot sign in: with the token the one-time code gave them, they see why and send the documents again.
    const applicantToken = (req) => String(req.headers['x-onboarding-token'] || '').trim();
    router.get('/applicant/documents', asyncHandler(async (req, res) => send(res, 'Application documents', await account.getApplicantDocuments(applicantToken(req)))));
    router.put('/applicant/documents', limiters.registrationRateLimiter, mp, asyncHandler(async (req, res) =>
        send(res, 'Documents sent for review', await account.resubmitApplicantDocuments(applicantToken(req), req.body || {}, req.files))));

    router.get('/bulk-upload/template-file', limiters.apiRateLimiter, asyncHandler(async (req, res) => {
        const r = String(req.query.r || ''); const f = req.query.f === 'csv' ? 'csv' : 'xlsx'; const exp = Number(req.query.exp);
        if (!/^[a-f\d]{24}$/i.test(r) || !Number.isFinite(exp) || exp < now() || !safeSignatureEqual(templateSig(r, f, exp), String(req.query.sig || ''))) {
            throw ApiError.forbidden('This download link is invalid or has expired. Open it again from the app.');
        }
        const t = await menu.bulkTemplate(r, f);
        res.setHeader('Content-Type', t.type);
        res.setHeader('Content-Disposition', `attachment; filename=${t.filename}`);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(t.body);
    }));

    router.post('/upload-attachment', limiters.registrationRateLimiter, mp, asyncHandler(async (req, res) => {
        const file = requireFile(req);
        const folder = folderWord(req.body?.folder) || 'misc';
        const visibility = PRIVATE_FOLDERS.has(folder) ? 'private' : 'public';
        const stored = await storage.put({ buffer: file.buffer, folder: `onboarding/${folder}`, visibility, allow: visibility === 'private' ? undefined : ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
        return send(res, 'Uploaded', { url: stored.url || storage.signedUrl(stored.key), publicId: stored.key, mime: stored.mime }, 201);
    }));

    router.get('/restaurants/:id/reviews', asyncHandler(async (req, res) => send(res, 'Reviews fetched', await finance.publicReviews(req.params.id, req.query))));

    // ------------------------------------------------------------------ signed-in restaurant
    router.use(authenticate, requireRoles(ROLES.RESTAURANT));
    const rid = (req) => req.user.userId;
    const who = (req) => ({ role: ROLES.RESTAURANT, userId: req.user.userId });
    const sensitive = limiters.sensitiveActionRateLimiter;
    const moneyLimit = limiters.moneyRateLimiter || sensitive;

    // one owner, several outlets: list them, switch to one (a normal restaurant session for it), and a glance across all of them
    router.get('/outlets', asyncHandler(async (req, res) => send(res, 'Outlets fetched', await outlets.list(rid(req)))));
    router.get('/outlets/summary', asyncHandler(async (req, res) => send(res, 'Outlets summary fetched', await outlets.summary(rid(req)))));
    router.post('/outlets/switch', sensitive, asyncHandler(async (req, res) => send(res, 'Outlet switched', await outlets.switchTo(rid(req), req.body?.restaurantId))));
    // add an outlet (it waits for the admin), take one off, and set an approved one online / offline without switching to it
    router.post('/outlets', sensitive, asyncHandler(async (req, res) => send(res, 'Outlet submitted for approval', await outlets.create(rid(req), req.body), 201)));
    router.delete('/outlets/:id', sensitive, asyncHandler(async (req, res) => send(res, 'Outlet removed', await outlets.remove(rid(req), req.params.id))));
    router.patch('/outlets/:id/accepting', asyncHandler(async (req, res) => send(res, 'Outlet updated', await outlets.setAccepting(rid(req), req.params.id, req.body?.isAcceptingOrders))));

    // account and profile
    router.get('/current', asyncHandler(async (req, res) => send(res, 'Restaurant fetched', await account.current(rid(req)))));
    router.patch('/profile', mp, asyncHandler(async (req, res) => send(res, 'Profile updated', await account.updateProfile(rid(req), req.body, req.files))));
    router.delete('/profile/account', sensitive, asyncHandler(async (req, res) => send(res, 'Account closed', await account.deleteAccount(rid(req)))));
    // The same close under the name the restaurant app shares with quick commerce (old alias, kept for the apps).
    router.delete('/current', sensitive, asyncHandler(async (req, res) => send(res, 'Account closed', await account.deleteAccount(rid(req)))));
    router.post('/profile/phone/request-otp', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'Code sent', await account.requestPhoneChange(rid(req), req.body))));
    router.post('/profile/phone/verify', limiters.authRateLimiter, asyncHandler(async (req, res) => send(res, 'Phone number updated', await account.verifyPhoneChange(rid(req), req.body))));
    router.post('/profile/profile-image', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Profile image updated', await account.setProfileImage(rid(req), requireFile(req)))));
    router.post('/profile/menu-image', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Image uploaded', await account.storeLooseImage(requireFile(req), 'restaurant-menu'), 201)));
    router.post('/profile/cover-images', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Cover images updated', await account.addImages(rid(req), req.files, 'coverImages', 'restaurant-cover'))));
    router.post('/profile/menu-images', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Menu images updated', await account.addImages(rid(req), req.files, 'menuImages', 'restaurant-menu'))));
    // media: main cover photo and premises gallery (does not send the restaurant back to review)
    router.get('/media', asyncHandler(async (req, res) => send(res, 'Media fetched', await account.getMedia(rid(req)))));
    router.post('/media/cover-image', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Cover image updated', await account.setCoverImage(rid(req), req.files || []))));
    router.post('/media/gallery', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Gallery images uploaded', await account.addGalleryImages(rid(req), req.files || []), 201)));
    router.delete('/media/gallery', asyncHandler(async (req, res) => send(res, 'Gallery image deleted', await account.removeGalleryImage(rid(req), req.body?.imageUrl))));
    router.patch('/availability', asyncHandler(async (req, res) => send(res, 'Availability updated', await account.setAcceptingOrders(rid(req), req.body?.isAcceptingOrders))));
    router.patch('/pause', asyncHandler(async (req, res) => send(res, 'Pause updated', await account.setPause(rid(req), req.body))));
    router.patch('/rush-mode', asyncHandler(async (req, res) => send(res, 'Rush mode updated', await account.setRushMode(rid(req), req.body))));
    router.patch('/preferences', asyncHandler(async (req, res) => send(res, 'Preferences saved', await account.setPreferences(rid(req), req.body))));
    router.patch('/dining-settings', asyncHandler(async (req, res) => send(res, 'Dining settings updated', await account.updateDining(rid(req), req.body))));
    // The signed-in restaurant's own outlet: where it cooks and how it serves (address, pin, zone, hours, food type, delivery).
    router.get('/outlet', asyncHandler(async (req, res) => send(res, 'Outlet fetched', await outletDetails.get(rid(req)))));
    router.put('/outlet', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Outlet saved', await outletDetails.save(rid(req), req.body, req.files, { review: true }))));
    // any one of the owner's outlets, without switching to it. A change to a live outlet waits for the admin (see partnerOutlet.service.js)
    router.get('/outlets/:id/details', asyncHandler(async (req, res) => send(res, 'Outlet fetched', await outletDetails.get(await outlets.owns(rid(req), req.params.id)))));
    router.put('/outlets/:id/details', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Outlet saved', await outletDetails.save(await outlets.owns(rid(req), req.params.id), req.body, req.files, { review: true }))));
    // the owner's delivery zones (circle on the map): a new one, and a change to a live one, waits for the admin; an outlet can only be placed in a live zone
    router.get('/zones', asyncHandler(async (req, res) => send(res, 'Zones fetched', await zones.list(rid(req)))));
    router.post('/zones', sensitive, asyncHandler(async (req, res) => send(res, 'Zone sent for approval', await zones.create(rid(req), req.body), 201)));
    router.patch('/zones/:id', sensitive, asyncHandler(async (req, res) => send(res, 'Zone updated', await zones.update(rid(req), req.params.id, req.body))));
    router.delete('/zones/:id', sensitive, asyncHandler(async (req, res) => send(res, 'Zone deleted', await zones.remove(rid(req), req.params.id))));
    router.get('/outlet-timings', asyncHandler(async (req, res) => {
        const [t, p] = await Promise.all([account.getTimings(rid(req)), outletDetails.pendingTimings(rid(req))]);
        return send(res, 'Outlet timings fetched', { ...t, outletTimings: p.timings || t.outletTimings, review: p.review });
    }));
    // a change to a live outlet's hours waits for the admin (see partnerOutlet.service.js); anything else applies at once
    router.put('/outlet-timings', asyncHandler(async (req, res) => send(res, 'Outlet timings saved', await outletDetails.saveTimings(rid(req), req.body, { review: true }))));
    router.get('/service-radius', asyncHandler(async (req, res) => send(res, 'Service radius fetched', await account.getRadius(rid(req)))));
    router.put('/service-radius', asyncHandler(async (req, res) => send(res, 'Service radius saved', await account.setRadius(rid(req), req.body))));
    router.get('/tax-settings', asyncHandler(async (req, res) => send(res, 'Tax settings fetched', await account.getTax(rid(req)))));
    router.put('/tax-settings', asyncHandler(async (req, res) => send(res, 'Tax settings saved', await account.setTax(rid(req), req.body))));
    router.get('/rules', asyncHandler(async (req, res) => send(res, 'Rules fetched', await account.rules(rid(req)))));
    router.get('/commission', asyncHandler(async (req, res) => send(res, 'Commission fetched', await account.getCommission(rid(req)))));
    router.get('/documents', asyncHandler(async (req, res) => send(res, 'Documents fetched', await account.getDocuments(rid(req)))));
    router.put('/documents', sensitive, mp, asyncHandler(async (req, res) => send(res, 'Sent for review', await account.updateDocuments(rid(req), req.body, req.files))));

    // menu
    router.get('/categories', asyncHandler(async (req, res) => send(res, 'Categories fetched', await menu.listCategories(rid(req), req.query))));
    // which other outlets of this owner a category or dish can also be created for (each copy waits for the admin on its own)
    router.get('/menu/outlets', asyncHandler(async (req, res) => send(res, 'Outlets fetched', { outlets: (await menu.siblingOutlets(rid(req))).map((o) => ({ id: String(o._id), name: o.restaurantName, outletName: o.outletName || '' })) })));
    // `outletIds`: 'all', a list, or a comma separated string (it comes in a multipart form as text)
    const outletIdsOf = (body) => {
        let v = body?.outletIds;
        if (v === undefined || v === null || v === '') return null;
        if (typeof v === 'string' && v !== 'all') { try { const parsed = JSON.parse(v); v = Array.isArray(parsed) ? parsed : v; } catch { /* a plain list */ } }
        if (v === 'all') return 'all';
        return (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean);
    };
    router.post('/categories', mp, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
        const outletIds = outletIdsOf(req.body);
        return send(res, 'Category created', outletIds ? await menu.createCategoryEverywhere(rid(req), req.body, req.files, outletIds) : await menu.createCategory(rid(req), req.body, req.files), 201);
    }));
    router.patch('/categories/:id', mp, asyncHandler(async (req, res) => send(res, 'Category updated', await menu.updateCategory(rid(req), req.params.id, req.body, req.files))));
    router.delete('/categories/:id', asyncHandler(async (req, res) => send(res, 'Category deleted', await menu.deleteCategory(rid(req), req.params.id))));
    // the Brand dropdown of the dish form: every active brand the admin has set up (shared by all restaurants)
    router.get('/item-brands', asyncHandler(async (_req, res) => send(res, 'Brands fetched', { brands: await listActiveBrands() })));
    router.get('/menu', asyncHandler(async (req, res) => {
        const m = await menu.menu(rid(req), req.query);
        return send(res, 'Menu fetched', { ...m, sections: m.menu.sections });
    }));
    // Many dish edits at once; each obeys the dish endpoint's rules (approval, derived price). All or nothing.
    router.patch('/menu', sensitive, asyncHandler(async (req, res) => {
        const r = await menu.saveMenu(rid(req), req.body || {});
        return send(res, r.updated ? 'Menu saved' : 'Nothing to change', { ...r, sections: r.menu.sections });
    }));
    router.post('/foods', mp, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
        const outletIds = outletIdsOf(req.body);
        return send(res, 'Dish created and sent for approval', outletIds ? await menu.createFoodEverywhere(rid(req), req.body, req.files, outletIds) : await menu.createFood(rid(req), req.body, req.files), 201);
    }));
    router.patch('/foods/:id', mp, asyncHandler(async (req, res) => send(res, 'Dish updated', await menu.updateFood(rid(req), req.params.id, req.body, req.files))));
    router.delete('/foods/:id', asyncHandler(async (req, res) => send(res, 'Dish deleted', await menu.deleteFood(rid(req), req.params.id))));
    // `/item-extras` is what the web panel calls (ad blockers drop URLs containing "addons"); `/addons` is the old name the apps use.
    for (const base of ['/item-extras', '/addons']) {
        router.get(base, asyncHandler(async (req, res) => send(res, 'Add-ons fetched', await menu.listAddons(rid(req), req.query))));
        router.post(base, mp, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
            const outletIds = outletIdsOf(req.body);
            return send(res, 'Add-on created and sent for approval', outletIds ? await menu.createAddonEverywhere(rid(req), req.body, req.files, outletIds) : await menu.createAddon(rid(req), req.body, req.files), 201);
        }));
        router.patch(`${base}/:id`, mp, asyncHandler(async (req, res) => send(res, 'Add-on updated', await menu.updateAddon(rid(req), req.params.id, req.body, req.files))));
        router.delete(`${base}/:id`, asyncHandler(async (req, res) => send(res, 'Add-on deleted', await menu.deleteAddon(rid(req), req.params.id))));
    }
    // combos (a combo is a dish: a restaurant's save goes to the approval queue)
    router.get('/combos', asyncHandler(async (req, res) => send(res, 'Combos fetched', await combos.list(rid(req)))));
    router.post('/combos', sensitive, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => {
        // `outletIds` ('all' or a list): the same combo in the owner's other outlets too, each built from that outlet's own dishes and approved on its own
        const outletIds = outletIdsOf(req.body);
        const { before, ...r } = outletIds ? await combos.saveEverywhere(rid(req), req.body, outletIds, { role: ROLES.RESTAURANT }) : await combos.save(rid(req), req.body, { role: ROLES.RESTAURANT });
        return send(res, 'Combo created and sent for approval', r, 201);
    }));
    // switch a combo on or off without deleting it (no approval: it only hides or shows what was already approved)
    router.patch('/combos/:id/status', asyncHandler(async (req, res) => send(res, 'Combo updated', await combos.setActive(rid(req), req.params.id, req.body?.isActive))));
    // the 99 Store as the restaurant sees it: whether it is open, its name and the price ceiling for the special price
    router.get('/store99', asyncHandler(async (req, res) => send(res, '99 Store fetched', { store: await readStore99() })));
    const updateCombo = asyncHandler(async (req, res) => {
        const { before, ...r } = await combos.save(rid(req), req.body, { comboId: req.params.id, role: ROLES.RESTAURANT });
        return send(res, 'Combo updated and sent for approval', r);
    });
    router.put('/combos/:id', sensitive, updateCombo);
    router.patch('/combos/:id', sensitive, updateCombo);
    router.delete('/combos/:id', asyncHandler(async (req, res) => { await combos.remove(rid(req), req.params.id); return send(res, 'Combo deleted', null); }));

    // bulk menu upload: the old .xlsx sheet (or CSV with the same columns); all rows or none
    router.get('/bulk-upload/template', asyncHandler(async (req, res) => {
        const t = await menu.bulkTemplate(rid(req), String(req.query.format || '').toLowerCase());
        res.setHeader('Content-Type', t.type);
        res.setHeader('Content-Disposition', `attachment; filename=${t.filename}`);
        return res.status(200).send(t.body);
    }));
    // A link for the phone's browser to download the sheet (see template-file above). `path` is relative to /api/v1.
    router.get('/bulk-upload/template-link', asyncHandler(async (req, res) => {
        const f = String(req.query.format || '').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
        const r = String(rid(req)); const exp = now() + TEMPLATE_LINK_TTL_MS;
        return send(res, 'Download link ready', { path: `/food/restaurant/bulk-upload/template-file?r=${r}&f=${f}&exp=${exp}&sig=${templateSig(r, f, exp)}`, expiresAt: new Date(exp).toISOString(), format: f });
    }));
    router.post('/bulk-upload', sensitive, mp, asyncHandler(async (req, res) => {
        const r = await menu.bulkUpload(rid(req), requireFile(req, ['file', 'files', 'sheet']));
        return send(res, r.applied ? `Bulk upload completed: ${r.created} added, ${r.updated} updated` : `Nothing was saved: ${r.failed} row${r.failed === 1 ? '' : 's'} need fixing`, r);
    }));

    // promotions
    // `/my-deals` is what the web panel calls (ad blockers drop URLs containing "offers"); `/my-offers` is the old name the apps use.
    for (const base of ['/my-deals', '/my-offers']) {
        router.get(base, asyncHandler(async (req, res) => send(res, 'Coupons fetched', await offers.listCoupons(rid(req)))));
        router.post(base, sensitive, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => send(res, 'Coupon created', await offers.createCoupon(rid(req), req.body), 201)));
        router.patch(`${base}/:id/status`, asyncHandler(async (req, res) => send(res, 'Coupon updated', await offers.setCouponStatus(rid(req), req.params.id, req.body?.status))));
        router.delete(`${base}/:id`, asyncHandler(async (req, res) => send(res, 'Coupon deleted', await offers.deleteCoupon(rid(req), req.params.id))));
    }
    router.get('/bogo-offer', asyncHandler(async (req, res) => send(res, 'Offer fetched', await offers.getBogo(rid(req)))));
    router.put('/bogo-offer', asyncHandler(async (req, res) => send(res, 'Offer saved', await offers.putBogo(rid(req), req.body))));
    router.get('/freebie-offer', asyncHandler(async (req, res) => send(res, 'Offer fetched', await offers.getFreebie(rid(req)))));
    router.put('/freebie-offer', asyncHandler(async (req, res) => send(res, 'Offer saved', await offers.putFreebie(rid(req), req.body))));

    // money
    router.get('/finance', asyncHandler(async (req, res) => send(res, 'Finance fetched', await finance.finance(rid(req), req.query))));
    // refer and earn: the owner's code, what an invite pays and who they invited
    router.get('/referral', asyncHandler(async (req, res) => send(res, 'Referral fetched', await referral.get(rid(req)))));
    router.get('/report', asyncHandler(async (req, res) => send(res, 'Report fetched', await finance.report(rid(req), req.query))));
    router.get('/earnings/daily', asyncHandler(async (req, res) => send(res, 'Earnings fetched', await finance.dailyEarnings(rid(req), req.query))));
    router.get('/withdrawals', asyncHandler(async (req, res) => send(res, 'Withdrawals fetched', await finance.withdrawals(rid(req), req.query))));
    router.post('/withdraw', moneyLimit, idempotency({ implicitWindowMs: 10_000 }), asyncHandler(async (req, res) => send(res, 'Withdrawal requested', await finance.withdraw(rid(req), req.body), 201)));

    // feedback and help
    router.get('/reviews', asyncHandler(async (req, res) => send(res, 'Reviews fetched', await finance.reviews(rid(req), req.query))));
    router.post('/reviews/:id/reply', sensitive, asyncHandler(async (req, res) => send(res, 'Reply saved', await finance.replyToReview(rid(req), req.params.id, req.body))));
    router.get('/invoices', asyncHandler(async (req, res) => send(res, 'Statements fetched', await finance.invoices(rid(req), req.query))));
    router.get('/complaints', asyncHandler(async (req, res) => send(res, 'Complaints fetched', await finance.complaints(rid(req), req.query))));
    router.get('/support/tickets', asyncHandler(async (req, res) => send(res, 'Tickets fetched', await support.list(who(req), req.query))));
    router.post('/support/tickets', sensitive, asyncHandler(async (req, res) => {
        const r = await support.create(who(req), req.body);
        return send(res, r.duplicate ? 'Ticket already raised' : 'Ticket raised', { ticket: r.ticket }, r.duplicate ? 200 : 201);
    }));
    router.get('/support/tickets/:id', asyncHandler(async (req, res) => send(res, 'Ticket fetched', await support.get(who(req), req.params.id))));
    router.get('/insights', asyncHandler(async (req, res) => send(res, 'Insights fetched', await finance.insights(rid(req), req.query))));
    router.get('/analytics', asyncHandler(async (req, res) => send(res, 'Analytics fetched', await finance.analytics(rid(req), req.query))));

    // How the owner rates the restaurant app itself (Share feedback). Lands in the admin's Feedback Experience report.
    // The panel converts its 0-10 scale to 1-5 before sending; the module is always "restaurant" (taken from the token).
    const feedbackBody = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().max(2000).optional().default(''), category: z.string().trim().max(60).optional().default('') });
    router.post('/feedback-experience', sensitive, asyncHandler(async (req, res) => {
        const parsed = feedbackBody.safeParse(req.body || {});
        if (!parsed.success) throw ApiError.badRequest('rating must be a whole number from 1 to 5', { code: 'VALIDATION_ERROR' });
        const row = await FeedbackExperience.create({ userId: rid(req), userModel: 'FoodRestaurant', restaurantId: rid(req), module: 'restaurant', rating: parsed.data.rating, comment: parsed.data.comment, category: parsed.data.category });
        return send(res, 'Feedback submitted', { feedback: { id: String(row._id), rating: row.rating, comment: row.comment, category: row.category || '', module: row.module, createdAt: row.createdAt } }, 201);
    }));

    // Unknown paths reach the app's 404 handler; do not let them fall back to the public router.
    return router;
};
