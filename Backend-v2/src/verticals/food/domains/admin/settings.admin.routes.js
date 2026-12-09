import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need, needSuper } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { PlatformProfile } from '../../../../core/settings/platformProfile.model.js';
import { credentials, smsFingerprint } from '../../../../core/settings/credentials.js';
import { renderTemplate, sendViaProvider, missingFields, templateProblem, DEFAULT_URL, DEFAULT_DLT_PARAM, DEFAULT_APP_NAME } from '../../../../core/otp/smsSender.js';
import { mapSettings } from '../../../../core/settings/mapSettings.js';
import { addFirebaseAccountRoutes } from '../../../../core/settings/firebaseAccount.routes.js';
import { firebaseWebConfig } from '../../../../core/settings/firebaseWebConfig.js';
import { catalogue, settings as settingsResolver } from '../../../../core/settings/resolver.js';
import { SCOPE_LEVELS } from '../../../../core/settings/scope.js';
import { PlatformSetting } from '../../../../core/settings/setting.model.js';
import { AdminAccount } from '../../../../core/identity/admin.model.js';
import { PICKUP_KEY, PICKUP_METHODS, PICKUP_METHOD_LABELS, ORDER_TYPES, PickupVerificationLog } from '../../../../core/orders/pickupVerification.js';
import { buildBulkOverview } from '../../../../core/orders/bulkOverview.js';
import { sanitizeHtml } from '../../../../core/content/sanitizeHtml.js';
import { multipartBody } from '../../../../core/files/multipart.js';
import { fileStorage } from '../../../../core/files/storage.js';
import { FoodFeeSettings } from './feeSettings.model.js';
import { FoodZone } from './pricingConfig.models.js';
import { readConfig, writeConfig } from './adminConfig.model.js';
import { readFoodReferralSettings, writeFoodReferralSettings } from '../customer/referral.js';
import { ok, parse, qs } from './lib/kit.js';
import { needAllZones } from './cancellation.admin.routes.js';
import { cancellationPolicy, POLICY_KEY } from '../orders/cancellationPolicy.service.js';
import { LEGACY_KEYS } from '../../../../core/settings/cancellationPolicy.js';

const url = z.string().trim().max(500).refine((v) => v === '' || /^(https?:\/\/|\/)/i.test(v), 'Must be a link starting with http(s):// or /');
const text = (max = 200) => z.string().trim().max(max);
const hexColor = text(7).refine((v) => v === '' || /^#[0-9a-fA-F]{6}$/.test(v), 'Colour must look like #FF6B00');
const nullable = (s) => s.nullable().optional();

// ---------------------------------------------------------------------------------------------------- secrets
const MASK = '•';
const maskSecret = (v) => (v ? `${MASK.repeat(8)}${String(v).slice(-4)}` : '');
/** A secret field in a save: empty or still-masked means "leave what is saved"; null clears; anything else replaces. */
const secretUpdate = (v) => {
    if (v === undefined) return undefined;
    if (v === null) return '';
    const s = String(v).trim();
    if (s === '' || s.startsWith(MASK)) return undefined;
    return s;
};

const profileSchema = z.object({
    brand: z.object({ name: nullable(text(100)), logoUrl: nullable(url), faviconUrl: nullable(url), restaurantLogoUrl: nullable(url), deliveryPartnerLogoUrl: nullable(url) }).strict().optional(),
    contact: z.object({
        email: nullable(text(254).email().or(z.literal(''))), phoneCountryCode: nullable(text(6)), phone: nullable(text(20)), whatsapp: nullable(text(20)),
        address: nullable(text(300)), city: nullable(text(80)), state: nullable(text(80)), pincode: nullable(text(12)),
    }).strict().optional(),
    business: z.object({ legalName: nullable(text(150)), gstin: nullable(text(20)), pan: nullable(text(20)), currencyCode: nullable(text(5)), currencySymbol: nullable(text(4)), region: nullable(text(60)) }).strict().optional(),
    legal: z.object({ terms: nullable(z.string().max(200_000)), privacy: nullable(z.string().max(200_000)), refund: nullable(z.string().max(200_000)), cancellation: nullable(z.string().max(200_000)), shipping: nullable(z.string().max(200_000)) }).strict().optional(),
    partnerApp: z.object({ loginImageUrl: nullable(url), verifyImageUrl: nullable(url), welcomeImageUrl: nullable(url), primaryColor: nullable(hexColor), headerColorFrom: nullable(hexColor), headerColorTo: nullable(hexColor), tagline: nullable(text(80)), promoTitle: nullable(text(60)), promoSubtitle: nullable(text(80)), promoButton: nullable(text(24)), promoImageUrl: nullable(url), orderSoundUrl: nullable(url), rideSoundUrl: nullable(url) }).strict().optional(),
    deliveryApp: z.object({ loginImageUrl: nullable(url), verifyImageUrl: nullable(url), welcomeImageUrl: nullable(url), primaryColor: nullable(hexColor), headerColorFrom: nullable(hexColor), headerColorTo: nullable(hexColor), tagline: nullable(text(80)), requestSoundUrl: nullable(url), mapsApiKey: nullable(text(100)), welcomeTitle: nullable(text(60)), welcomeSubtitle: nullable(text(140)), welcomePerk1: nullable(text(28)), welcomePerk2: nullable(text(28)), welcomePerk3: nullable(text(28)) }).strict().optional(),
    customerApp: z.object({ enabledServices: z.object({ food: z.boolean().optional(), rides: z.boolean().optional(), dailyneeds: z.boolean().optional(), services: z.boolean().optional() }).strict().optional(), rideServices: z.object({ bikeTaxi: z.boolean().optional(), parcel: z.boolean().optional(), outstation: z.boolean().optional(), rental: z.boolean().optional() }).strict().optional(), foodHeroUrl: nullable(url), ridesHeroUrl: nullable(url), dailyneedsHeroUrl: nullable(url), footerEnabled: z.boolean().optional(), footerBrand: nullable(text(24)), footerFoodTagline: nullable(text(80)), footerDailyneedsTagline: nullable(text(80)), footerRidesTagline: nullable(text(80)), grocerySearchHint: nullable(text(40)), groceryListHeading: nullable(text(40)), loginImageUrl: nullable(url), signupImageUrl: nullable(url), verifyImageUrl: nullable(url), authPrimaryColor: nullable(hexColor), authButtonFrom: nullable(hexColor), authButtonTo: nullable(hexColor) }).strict().optional(),
    integrations: z.object({
        razorpay: z.object({ keyId: nullable(text(60)), keySecret: nullable(text(200)), webhookSecret: nullable(text(200)) }).strict().optional(),
        sms: z.object({ enabled: z.boolean().optional(), apiKey: nullable(text(200)), senderId: nullable(text(20)), templateId: nullable(text(40)), templateText: nullable(text(500)), url: nullable(text(300)), gwid: nullable(text(10)), dltParam: nullable(text(30)) }).strict().optional(),
        email: z.object({ host: nullable(text(200)), port: z.coerce.number().int().min(1).max(65535).nullable().optional().or(z.literal('').transform(() => null)), secure: z.boolean().nullable().optional(), user: nullable(text(200)), pass: nullable(text(200)), from: nullable(text(300)) }).strict().optional(),
    }).strict().optional(),
});

/** What the panel gets: plain fields as stored, secrets as bullets plus their last four characters, and what is in force. */
const presentProfile = async (doc) => {
    const d = doc || {};
    const i = d.integrations || {};
    const rz = i.razorpay || {}; const sms = i.sms || {}; const em = i.email || {};
    const inUse = await credentials.razorpay();
    const smsNow = await credentials.sms();
    const smsMissing = missingFields(smsNow);
    return {
        brand: { name: '', logoUrl: '', faviconUrl: '', restaurantLogoUrl: '', deliveryPartnerLogoUrl: '', ...(d.brand || {}) },
        contact: { email: '', phoneCountryCode: '', phone: '', whatsapp: '', address: '', city: '', state: '', pincode: '', ...(d.contact || {}) },
        business: { legalName: '', gstin: '', pan: '', currencyCode: '', currencySymbol: '', region: '', ...(d.business || {}) },
        legal: { terms: '', privacy: '', refund: '', cancellation: '', shipping: '', ...(d.legal || {}) },
        partnerApp: { loginImageUrl: '', verifyImageUrl: '', welcomeImageUrl: '', primaryColor: '', headerColorFrom: '', headerColorTo: '', tagline: '', promoTitle: '', promoSubtitle: '', promoButton: '', promoImageUrl: '', orderSoundUrl: '', rideSoundUrl: '', ...(d.partnerApp || {}) },
        deliveryApp: { loginImageUrl: '', verifyImageUrl: '', welcomeImageUrl: '', primaryColor: '', headerColorFrom: '', headerColorTo: '', tagline: '', requestSoundUrl: '', mapsApiKey: '', welcomeTitle: '', welcomeSubtitle: '', welcomePerk1: '', welcomePerk2: '', welcomePerk3: '', ...(d.deliveryApp || {}) },
        customerApp: { enabledServices: { food: true, rides: true, dailyneeds: true, services: true, ...((d.customerApp || {}).enabledServices || {}) }, rideServices: { bikeTaxi: true, parcel: true, outstation: true, rental: true, ...((d.customerApp || {}).rideServices || {}) }, foodHeroUrl: '', ridesHeroUrl: '', dailyneedsHeroUrl: '', footerEnabled: true, footerBrand: '', footerFoodTagline: '', footerDailyneedsTagline: '', footerRidesTagline: '', grocerySearchHint: '', groceryListHeading: '', loginImageUrl: '', signupImageUrl: '', verifyImageUrl: '', authPrimaryColor: '', authButtonFrom: '', authButtonTo: '', ...(d.customerApp || {}) },
        integrations: {
            razorpay: { keyId: rz.keyId || '', keySecret: maskSecret(rz.keySecret), webhookSecret: maskSecret(rz.webhookSecret), hasKeySecret: Boolean(rz.keySecret), hasWebhookSecret: Boolean(rz.webhookSecret),
                inUse: { source: inUse.source, keyId: inUse.keyId, mode: /^rzp_test_/.test(inUse.keyId || '') ? 'test' : (inUse.keyId ? 'live' : null), configured: Boolean(inUse.keyId && inUse.keySecret) } },
            sms: { enabled: sms.enabled === true, apiKey: maskSecret(sms.apiKey), hasApiKey: Boolean(sms.apiKey), senderId: sms.senderId || '', templateId: sms.templateId || '', templateText: sms.templateText || '',
                url: sms.url || '', gwid: sms.gwid || '', dltParam: sms.dltParam || '',
                defaults: { url: DEFAULT_URL, dltParam: DEFAULT_DLT_PARAM, appName: DEFAULT_APP_NAME },
                // what is really in force: live only when the toggle is on AND nothing is missing (the panel's value, else the SMS_INDIA_HUB_* in .env)
                inUse: { mode: smsNow.enabled && !smsMissing.length && smsNow.verified ? 'live' : 'mock', configured: !smsMissing.length, missing: smsMissing, verified: smsNow.verified, verifiedAt: smsNow.verifiedAt, verifiedTo: smsNow.verifiedTo, senderId: smsNow.senderId, source: smsNow.source } },
            email: { host: em.host || '', port: em.port ?? null, secure: em.secure ?? null, user: em.user || '', pass: maskSecret(em.pass), hasPass: Boolean(em.pass), from: em.from || '',
                inUse: { configured: Boolean(em.host && em.user && em.pass), host: em.host || '', from: em.from || '', source: em.host ? 'master' : 'env' } },
        },
        updatedAt: d.updatedAt || null,
    };
};

const loadProfile = () => PlatformProfile.findById('platform')
    .select('+integrations.razorpay.keySecret +integrations.razorpay.webhookSecret +integrations.sms.apiKey +integrations.sms.verifiedHash +integrations.email.pass').lean();

/**
 * Master / platform settings: brand, contact, legal pages and the keys for payments, SMS and mail.
 *
 *   - Secret keys are NEVER sent back whole: the panel sees bullets and the last four characters. Saving the masked value
 *     (or nothing) leaves the stored secret alone, so re-saving a form can not overwrite a key with its own mask.
 *   - Changing an integration needs a super admin. A new Razorpay key id must be saved with its secret.
 *   - The audit entry lists WHICH fields changed, never their values.
 *   - Legal HTML is cleaned of scripts and event handlers before it is stored.
 */
export const createPlatformSettingsRouter = () => {
    const r = express.Router();

    r.get('/profile', need('settings'), asyncHandler(async (_req, res) => ok(res, await presentProfile(await loadProfile()))));

    r.patch('/profile', need('settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(profileSchema, req.body);
        const set = {}; const changed = [];
        const plain = (section, obj, { html = false } = {}) => {
            for (const [k, v] of Object.entries(obj || {})) {
                if (v === undefined) continue;
                const value = v === null ? (k === 'port' || k === 'secure' ? null : '') : (html ? sanitizeHtml(v) : v);
                set[`${section}.${k}`] = value; changed.push(`${section}.${k}`);
            }
        };
        plain('brand', b.brand); plain('contact', b.contact); plain('business', b.business); plain('legal', b.legal, { html: true }); plain('partnerApp', b.partnerApp); plain('deliveryApp', b.deliveryApp); plain('customerApp', b.customerApp);

        const ig = b.integrations;
        if (ig) {
            if (!req.admin.isSuper) throw ApiError.forbidden('Only a super admin can change payment, SMS or email credentials');
            const rz = ig.razorpay;
            if (rz) {
                const keyId = rz.keyId === undefined ? undefined : (rz.keyId === null ? '' : rz.keyId);
                const secret = secretUpdate(rz.keySecret);
                if (keyId !== undefined && keyId !== '' && !/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/.test(keyId)) throw ApiError.badRequest('The Razorpay key id looks wrong. It starts with rzp_test_ or rzp_live_.');
                const current = await loadProfile();
                const hadSecret = Boolean(current?.integrations?.razorpay?.keySecret);
                if (keyId && keyId !== (current?.integrations?.razorpay?.keyId || '') && !secret && !hadSecret) throw ApiError.badRequest('Save the key secret together with the key id.');
                if (keyId && keyId !== (current?.integrations?.razorpay?.keyId || '') && !secret) throw ApiError.badRequest('A new key id needs its own secret. Enter the secret that goes with it.');
                if (keyId !== undefined) { set['integrations.razorpay.keyId'] = keyId; changed.push('integrations.razorpay.keyId'); }
                if (secret !== undefined) { set['integrations.razorpay.keySecret'] = secret; changed.push('integrations.razorpay.keySecret'); }
                const wh = secretUpdate(rz.webhookSecret);
                if (wh !== undefined) { set['integrations.razorpay.webhookSecret'] = wh; changed.push('integrations.razorpay.webhookSecret'); }
            }
            if (ig.sms) {
                // What the SMS settings would be after this save (the stored values with this save applied, .env filling the gaps).
                const stored = (await loadProfile())?.integrations?.sms || {};
                const merged = { ...stored };
                const key = secretUpdate(ig.sms.apiKey);
                if (key !== undefined) merged.apiKey = key;
                for (const k of ['senderId', 'templateId', 'templateText', 'url', 'gwid', 'dltParam']) if (ig.sms[k] !== undefined) merged[k] = ig.sms[k] ?? '';
                if (ig.sms.enabled !== undefined) merged.enabled = ig.sms.enabled;
                if (ig.sms.templateText != null && ig.sms.templateText !== '' && templateProblem(ig.sms.templateText)) throw ApiError.badRequest(templateProblem(ig.sms.templateText));
                // THE RULE: SMS can be ON only with every field filled AND a real test SMS that succeeded with exactly these settings. This holds for every
                // save (turning it on, and changing anything while it is on): one changed character needs a new test. Off is always allowed.
                const next = await credentials.smsFrom(merged);
                if (next.enabled) {
                    const missing = missingFields(next);
                    if (missing.length) throw ApiError.badRequest(`Fill in ${missing.join(', ')} before turning SMS on.`);
                    if (!next.verified) throw ApiError.badRequest('Send a test SMS to a phone number first and make sure it succeeds. SMS can only be turned on with the exact settings that passed the test (any change needs a new test).');
                }
                if (ig.sms.enabled !== undefined) { set['integrations.sms.enabled'] = ig.sms.enabled; changed.push('integrations.sms.enabled'); }
                if (key !== undefined) { set['integrations.sms.apiKey'] = key; changed.push('integrations.sms.apiKey'); }
                for (const k of ['senderId', 'templateId', 'templateText', 'url', 'gwid', 'dltParam']) if (ig.sms[k] !== undefined) { set[`integrations.sms.${k}`] = ig.sms[k] ?? ''; changed.push(`integrations.sms.${k}`); }
            }
            if (ig.email) {
                const pass = secretUpdate(ig.email.pass);
                if (pass !== undefined) { set['integrations.email.pass'] = pass; changed.push('integrations.email.pass'); }
                for (const k of ['host', 'port', 'secure', 'user', 'from']) if (ig.email[k] !== undefined) { set[`integrations.email.${k}`] = ig.email[k] ?? (k === 'port' || k === 'secure' ? null : ''); changed.push(`integrations.email.${k}`); }
            }
        }
        if (!Object.keys(set).length) return ok(res, await presentProfile(await loadProfile()), 'Nothing changed');
        set.updatedBy = req.admin.id;
        await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
        credentials.invalidateCache();
        await recordAudit(req, 'settings.profile_update', { entity: 'settings', entityId: 'platform-profile', meta: { fields: changed } });
        ok(res, await presentProfile(await loadProfile()), 'Saved');
    }));

    // The Firebase service account for push (moved here from the Taxi panel).
    addFirebaseAccountRoutes(r, { ok });

    // A format check only: nothing here calls the provider, so a "pass" means the values are well-formed, not that they are live.
    r.post('/profile/test/:kind', need('settings', 'write'), needSuper, asyncHandler(async (req, res) => {
        const kind = req.params.kind;
        const cur = await loadProfile();
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (kind === 'razorpay') {
            const keyId = String(body.keyId || cur?.integrations?.razorpay?.keyId || '');
            const sec = secretUpdate(body.keySecret) ?? cur?.integrations?.razorpay?.keySecret ?? '';
            if (!/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/.test(keyId)) throw ApiError.badRequest('The key id is not in Razorpay\'s format');
            if (String(sec).length < 10) throw ApiError.badRequest('The key secret is missing or too short');
            return ok(res, { checked: 'format', mode: keyId.startsWith('rzp_test_') ? 'test' : 'live' }, 'The key looks well-formed (format check only)');
        }
        if (kind === 'email') {
            const host = String(body.host || cur?.integrations?.email?.host || '');
            if (!host || !(secretUpdate(body.pass) ?? cur?.integrations?.email?.pass)) throw ApiError.badRequest('Enter the mail server and password');
            return ok(res, { checked: 'format' }, 'The settings look complete (no mail was sent)');
        }
        if (kind === 'sms') {
            const stored = cur?.integrations?.sms || {};
            const merged = { ...stored };
            const key = secretUpdate(body.apiKey);
            if (key !== undefined) merged.apiKey = key;
            for (const k of ['senderId', 'templateId', 'templateText', 'url', 'gwid', 'dltParam']) if (body[k] !== undefined && body[k] !== null) merged[k] = String(body[k]).trim();
            const cfg = await credentials.smsFrom(merged);
            const missing = missingFields(cfg);
            if (missing.length) throw ApiError.badRequest(`Fill in ${missing.join(', ')} first.`);
            const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
            if (!body.phone) return ok(res, { checked: 'format', verified: false }, 'The form is complete, but no SMS was sent. Enter a phone number and send a test SMS: SMS cannot be turned on without a successful test.');
            if (phone.length !== 10) throw ApiError.badRequest('Enter a 10-digit phone number for the test.');
            // A REAL message (the provider charges for it): sent only when a number is typed, to that number, with a code that is not a login code.
            const text = renderTemplate(cfg.templateText, { code: '123456', appName: cfg.brandName || DEFAULT_APP_NAME });
            try { await sendViaProvider({ cfg, phone, text }); } catch (e) { throw ApiError.badRequest(`The test message was not sent: ${e.message}`); }
            // It went through: remember exactly which settings passed, so the toggle can be switched on with them (and only them).
            await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: { 'integrations.sms.verifiedHash': smsFingerprint(cfg), 'integrations.sms.verifiedAt': new Date(), 'integrations.sms.verifiedTo': `***${phone.slice(-4)}`, updatedBy: req.admin.id } }, { upsert: true, setDefaultsOnInsert: true });
            credentials.invalidateCache();
            await recordAudit(req, 'settings.sms_test', { entity: 'settings', entityId: 'platform-profile', meta: { to: `***${phone.slice(-4)}`, result: 'sent' } });
            return ok(res, { checked: 'sent', verified: true, to: `***${phone.slice(-4)}`, preview: text }, `The test SMS was accepted for ***${phone.slice(-4)}. Check the phone: if it arrived, these settings can now be turned on.`);
        }
        throw ApiError.notFound('Unknown integration');
    }));

    // ------------------------------------------------------------------------------------------ the settings registry
    r.get('/catalogue', need('settings'), (_req, res) => ok(res, catalogue()));
    r.post('/cache/invalidate', need('settings', 'write'), asyncHandler(async (req, res) => {
        settingsResolver.invalidateCache(); credentials.invalidateCache(); mapSettings.invalidateCache();
        await recordAudit(req, 'settings.cache_invalidate', { entity: 'settings' });
        ok(res, null, 'Cache cleared');
    }));
    r.get('/zones/:module', need('settings'), asyncHandler(async (req, res) => {
        // This router serves /platform/settings for every panel, so the module in the path decides whose zones come back: Quick
        // Commerce orders and stores are keyed by QC zone ids, and offering Food's here would save an override that never matches.
        const Zone = req.params.module === 'quickCommerce' && mongoose.models.QCZone ? mongoose.models.QCZone : FoodZone;
        const zones = await Zone.find().select('name zoneName isActive').sort({ name: 1 }).limit(1000).lean();
        ok(res, zones.map((z) => ({ id: String(z._id), name: z.zoneName || z.name, active: z.isActive !== false })));
    }));
    const ctx = (q) => ({ vertical: qs(q, 'vertical', 30) || undefined, zoneId: qs(q, 'zoneId', 24) || undefined, partnerId: qs(q, 'partnerId', 24) || undefined });
    const wrapSettingsError = (err) => (err.statusCode === 409 ? ApiError.conflict(err.message) : err.statusCode ? ApiError.badRequest(err.message) : err);
    r.get('/resolve', need('settings'), asyncHandler(async (req, res) => {
        const keys = catalogue().map((c) => c.key);
        ok(res, await settingsResolver.getMany(keys, ctx(req.query)));
    }));
    // What a module pays its riders and charges for delivery under the Master settings. Food's Fee Settings page reads it to
    // say when a Master formula has replaced its own distance table. Nothing set means the module keeps its own table.
    const EARNING_VERTICALS = ['food', 'quickCommerce', 'medical', 'taxi', 'serviceProvider'];
    r.get('/earnings/:vertical', need('settings'), asyncHandler(async (req, res) => {
        const vertical = req.params.vertical;
        if (!EARNING_VERTICALS.includes(vertical)) throw ApiError.badRequest(`Unknown module "${String(vertical).slice(0, 40)}"`);
        const c = { vertical, zoneId: qs(req.query, 'zoneId', 24) || undefined };
        const [formula, slabs, incentive] = await Promise.all(['earnings.formula', 'earnings.distanceSlabs', 'earnings.incentive'].map((k) => settingsResolver.explainKey(k, c)));
        ok(res, {
            vertical, zoneId: c.zoneId || null,
            formula: formula.effective ?? null, formulaSource: formula.effective ? formula.source : null,
            slabs: slabs.effective ?? null, slabSource: slabs.effective ? slabs.source : null,
            incentive: incentive.effective ?? null,
        });
    }));
    // Master > Cancellation Policy: what each service uses now and which of it the Master keys set.
    r.get('/cancellation/overview', need('settings'), asyncHandler(async (_req, res) => {
        const { policy, version, overriddenByMaster } = await cancellationPolicy.resolve();
        const hold = await settingsResolver.get('orders.holdSeconds', { vertical: 'food' });
        const field = (f) => (overriddenByMaster.includes(f) ? 'master' : 'own');
        ok(res, { services: [{
            vertical: 'food', holdSeconds: hold.value, allowAfterAccept: policy.allowAfterAccept, windowMinutes: policy.afterAcceptWindowMinutes, windowUnlimited: policy.afterAcceptWindowMinutes === null,
            stopWhenPreparing: policy.stopWhenPreparing, policyVersion: version,
            source: { holdSeconds: hold.isDefault ? 'own' : 'master', allowAfterAccept: field('allowAfterAccept'), windowMinutes: field('afterAcceptWindowMinutes'), stopWhenPreparing: field('stopWhenPreparing') },
        }] });
    }));
    // Every place the pickup-verification method is set (global, per module, per restaurant / store), who changed it and when, and how
    // pickups have been going: everything the Pickup Verification page shows. The setting itself is saved with PUT /:key as usual.
    r.get('/overview/pickup-verification', need('settings'), asyncHandler(async (_req, res) => {
        const rows = await PlatformSetting.find({ key: PICKUP_KEY }).sort({ updatedAt: -1 }).limit(500).lean();
        const adminIds = [...new Set(rows.map((x) => x.updatedBy).filter((v) => /^[a-f0-9]{24}$/.test(String(v))))];
        const admins = adminIds.length ? await AdminAccount.find({ _id: { $in: adminIds } }).select('name email').lean() : [];
        const adminName = new Map(admins.map((a) => [String(a._id), a.name || a.email || '']));
        const partnerIds = rows.filter((x) => x.level === 'partner' && /^[a-f0-9]{24}$/.test(x.scopeId)).map((x) => new mongoose.Types.ObjectId(x.scopeId));
        const names = new Map();
        if (partnerIds.length) {
            for (const [model, kind] of [['FoodRestaurant', 'food'], ['QCSeller', 'quickCommerce']]) {
                const M = mongoose.models[model];
                if (!M) continue;
                for (const r0 of await M.find({ _id: { $in: partnerIds } }).select('restaurantName').lean()) names.set(String(r0._id), { name: r0.restaurantName || '', module: kind });
            }
        }
        const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
        const activity = await PickupVerificationLog.aggregate([{ $match: { at: { $gte: since } } }, { $group: { _id: { method: '$method', result: '$result' }, n: { $sum: 1 } } }]);
        ok(res, {
            methods: PICKUP_METHODS.map((key) => ({ key, label: PICKUP_METHOD_LABELS[key] })),
            orderTypes: ORDER_TYPES,
            rows: rows.map((x) => ({
                level: x.level, scopeId: x.scopeId, value: x.value, reason: x.reason || '',
                updatedAt: x.updatedAt, updatedBy: x.updatedBy || '', updatedByName: adminName.get(String(x.updatedBy)) || '',
                ...(x.level === 'partner' ? { restaurantName: names.get(x.scopeId)?.name || '', module: names.get(x.scopeId)?.module || '' } : {}),
            })),
            activity: activity.map((a) => ({ method: a._id.method, result: a._id.result, count: a.n })),
        });
    }));
    // Everything the Bulk Orders page shows: where the rules are set, the vehicle types, and how bulk orders have been going.
    // The setting itself is saved with PUT /:key as usual.
    r.get('/overview/bulk-orders', need('settings'), asyncHandler(async (_req, res) => { ok(res, await buildBulkOverview()); }));
    r.get('/:key/explain', need('settings'), asyncHandler(async (req, res) => {
        try { ok(res, await settingsResolver.explainKey(req.params.key, ctx(req.query))); } catch (err) { throw wrapSettingsError(err); }
    }));
    r.put('/:key', need('settings', 'write'), (req, res, next) => (req.params.key === POLICY_KEY || Object.hasOwn(LEGACY_KEYS, req.params.key) ? needAllZones(req, res, next) : next()), asyncHandler(async (req, res) => {
        const b = parse(z.object({ level: z.enum(SCOPE_LEVELS), scopeId: z.string().max(60).optional(), value: z.any(), reason: z.string().trim().max(300).optional() }), req.body);
        const before = await PlatformSetting.findOne({ key: req.params.key, level: b.level, scopeId: b.level === 'global' ? '*' : String(b.scopeId || '') }).lean();
        let out;
        try { out = await settingsResolver.set(req.params.key, { ...b, updatedBy: req.admin.id }); } catch (err) { throw wrapSettingsError(err); }
        await recordAudit(req, 'settings.set', { entity: 'setting', entityId: req.params.key, before: before && { value: before.value }, after: { level: b.level, scopeId: b.scopeId, value: b.value, reason: b.reason } });
        ok(res, out, out.cleared ? 'Override cleared' : 'Saved');
    }));

    return r;
};

// ---------------------------------------------------------------------------------------------------- business + map
const businessSchema = z.object({
    companyName: text(150).min(1).optional(), email: text(254).email().or(z.literal('')).optional(),
    phone: z.object({ countryCode: text(6).optional(), number: text(20).optional() }).optional(),
    address: text(300).optional(), state: text(80).optional(), pincode: text(12).optional(), region: text(60).optional(),
});

const businessView = (d) => ({
    companyName: d?.brand?.name || '', email: d?.contact?.email || '', phone: { countryCode: d?.contact?.phoneCountryCode || '+91', number: d?.contact?.phone || '' },
    address: d?.contact?.address || '', state: d?.contact?.state || '', pincode: d?.contact?.pincode || '', region: d?.business?.region || 'India',
    logo: d?.brand?.logoUrl || '', favicon: d?.brand?.faviconUrl || '', restaurantLogo: d?.brand?.restaurantLogoUrl || '', deliveryPartnerLogo: d?.brand?.deliveryPartnerLogoUrl || '',
});

/** `GET /food/admin/business-settings/public` carries only what any visitor may see (name, logo, contact). */
export const createBusinessPublicRouter = () => {
    const r = express.Router();
    r.get('/', asyncHandler(async (_req, res) => {
        const d = await PlatformProfile.findById('platform').lean();
        const v = businessView(d);
        ok(res, { companyName: v.companyName, email: v.email, phone: v.phone, address: v.address, logo: v.logo, favicon: v.favicon });
    }));
    return r;
};

export const createBusinessAdminRouter = ({ storage = fileStorage } = {}) => {
    const r = express.Router();

    r.get('/business-settings', need('settings'), asyncHandler(async (_req, res) => ok(res, businessView(await PlatformProfile.findById('platform').lean()))));

    r.patch('/business-settings', need('settings', 'write'), multipartBody({ maxFileBytes: 3 * 1024 * 1024, maxFiles: 4 }), asyncHandler(async (req, res) => {
        let raw = req.body;
        if (typeof raw?.data === 'string') { try { raw = JSON.parse(raw.data); } catch { throw ApiError.badRequest('The settings could not be read'); } }
        const b = parse(businessSchema, raw);
        const set = {};
        if (b.companyName !== undefined) set['brand.name'] = b.companyName;
        if (b.email !== undefined) set['contact.email'] = b.email;
        if (b.phone?.countryCode !== undefined) set['contact.phoneCountryCode'] = b.phone.countryCode;
        if (b.phone?.number !== undefined) set['contact.phone'] = b.phone.number;
        if (b.address !== undefined) set['contact.address'] = b.address;
        if (b.state !== undefined) set['contact.state'] = b.state;
        if (b.pincode !== undefined) set['contact.pincode'] = b.pincode;
        if (b.region !== undefined) set['business.region'] = b.region;
        const FIELD = { logo: 'brand.logoUrl', favicon: 'brand.faviconUrl', restaurantLogo: 'brand.restaurantLogoUrl', deliveryPartnerLogo: 'brand.deliveryPartnerLogoUrl' };
        for (const f of req.files || []) {
            if (!FIELD[f.field]) throw ApiError.badRequest(`Unexpected file field "${f.field}"`);
            const put = await storage.put({ buffer: f.buffer, folder: 'brand', visibility: 'public', allow: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] });
            set[FIELD[f.field]] = put.url;
        }
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');
        set.updatedBy = req.admin.id;
        const d = await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: set }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
        await recordAudit(req, 'settings.business_update', { entity: 'settings', entityId: 'business', meta: { fields: Object.keys(set).filter((k) => k !== 'updatedBy') } });
        ok(res, businessView(d), 'Saved');
    }));

    // Google Maps. The browser key is not a secret (every visitor's browser holds it); the server key is: masked here.
    r.get('/map-settings', need('settings'), asyncHandler(async (_req, res) => {
        const s = await mapSettings.getMapApiSettings();
        ok(res, { googleMapsApiKey: s.google_map_key_for_web_apps, googleMapsServerKey: s.google_map_key_for_distance_matrix, hasServerKey: s.hasServerKey, source: s.source, hasEnvFallback: s.hasEnvFallback, mapType: s.map_type || '' });
    }));
    r.patch('/map-settings', need('settings', 'write'), needSuper, asyncHandler(async (req, res) => {
        const b = parse(z.object({ googleMapsApiKey: text(200).optional(), googleMapsServerKey: text(200).optional(), mapType: text(30).optional() }), req.body);
        await mapSettings.saveGoogleMapsApiKey(b.googleMapsApiKey, { distanceMatrixKey: b.googleMapsServerKey, mapType: b.mapType });
        await recordAudit(req, 'settings.map_update', { entity: 'settings', entityId: 'map', meta: { fields: Object.keys(b) } });
        const s = await mapSettings.getMapApiSettings();
        ok(res, { googleMapsApiKey: s.google_map_key_for_web_apps, googleMapsServerKey: s.google_map_key_for_distance_matrix, hasServerKey: s.hasServerKey, source: s.source, hasEnvFallback: s.hasEnvFallback }, 'Saved');
    }));

    return r;
};

// ---------------------------------------------------------------------------------------------------- fees and pricing
const money = (max = 1_000_000) => z.coerce.number().finite().min(0).max(max);
const feeSchema = z.object({
    deliveryFeeComputationMode: z.enum(['order_value_range', 'distance_order_value']).optional(),
    distanceSlabAdminDeliveryCommission: z.array(z.object({ distanceRuleId: z.string().regex(/^[a-f\d]{24}$/i), adminDeliveryCommissionPercent: money(100), isEnabled: z.boolean().optional() })).max(100).optional(),
    deliveryPartnerIncentiveRule: z.object({ isEnabled: z.boolean(), minOrderAmount: money(), incentivePercent: money(100) }).optional(),
    freeDeliveryRule: z.object({ isEnabled: z.boolean(), maxDistanceKm: money(100), minOrderAmount: money() }).optional(),
    platformFee: money(1000).nullable().optional(), gstRate: money(100).nullable().optional(), platformFeeGstRate: money(100).nullable().optional(),
    codOrderLimit: money().nullable().optional(), maxOrderQuantityCeiling: z.coerce.number().int().min(1).max(9999).nullable().optional(),
    deliveryFee: money(10000).nullable().optional(), freeDeliveryThreshold: money().nullable().optional(),
    deliveryFeeRanges: z.array(z.object({ min: money(), max: money(), fee: money(10000) })).max(50).optional(),
    packagingCharge: z.object({ isEnabled: z.boolean().optional(), mode: z.enum(['ADMIN', 'RESTAURANT']).optional(), adminChargePerOrder: money(1000).optional(), adminItemsPerCharge: z.coerce.number().int().min(0).max(999).optional() }).optional(),
    otherPlatformPrice: z.object({ isEnabled: z.boolean().optional(), markupPercent: money(300).optional(), label: text(40).optional() }).optional(),
    isActive: z.boolean().optional(),
});

export const createPricingAdminRouter = () => {
    const r = express.Router();
    const current = () => FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 });

    r.get('/fee-settings', need('fee_settings'), asyncHandler(async (_req, res) => {
        const d = await current().lean();
        ok(res, { feeSettings: d || null });
    }));

    r.put('/fee-settings', need('fee_settings', 'write'), asyncHandler(async (req, res) => {
        const b = parse(feeSchema, req.body);
        for (const range of b.deliveryFeeRanges || []) if (range.max < range.min) throw ApiError.badRequest('A delivery fee range ends before it starts');
        const set = {}; const unset = {};
        for (const [k, v] of Object.entries(b)) {
            if (v === null) unset[k] = 1;
            else if (v !== undefined) {
                if (v && typeof v === 'object' && !Array.isArray(v) && ['packagingCharge', 'otherPlatformPrice', 'freeDeliveryRule', 'deliveryPartnerIncentiveRule'].includes(k)) for (const [kk, vv] of Object.entries(v)) set[`${k}.${kk}`] = vv;
                else set[k] = v;
            }
        }
        const before = await current().lean();
        let doc;
        if (before) doc = await FoodFeeSettings.findOneAndUpdate({ _id: before._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true }).lean();
        else doc = (await FoodFeeSettings.create({ ...set, isActive: true })).toObject();
        await recordAudit(req, 'pricing.fee_settings', { entity: 'settings', entityId: 'fee-settings', before: before && Object.fromEntries(Object.keys({ ...set, ...unset }).map((k) => [k, k.split('.').reduce((o, p) => o?.[p], before)])), after: { ...set, cleared: Object.keys(unset) } });
        ok(res, { feeSettings: doc }, 'Fee settings saved');
    }));

    r.get('/monetization-mode', need('fee_settings'), asyncHandler(async (_req, res) => ok(res, { monetizationMode: (await current().lean())?.monetizationMode || 'commission' })));
    r.patch('/monetization-mode', need('fee_settings', 'write'), needSuper, asyncHandler(async (req, res) => {
        const { monetizationMode } = parse(z.object({ monetizationMode: z.enum(['commission', 'plan']) }), req.body);
        const before = await current().lean();
        if (before) await FoodFeeSettings.updateOne({ _id: before._id }, { $set: { monetizationMode } }); else await FoodFeeSettings.create({ monetizationMode, isActive: true });
        await recordAudit(req, 'pricing.monetization_mode', { entity: 'settings', entityId: 'monetization', before: { mode: before?.monetizationMode || 'commission' }, after: { mode: monetizationMode } });
        ok(res, { monetizationMode }, 'Saved');
    }));

    // One-document settings kept in admin config.
    const configRoute = (path, key, schema, { resource = 'fee_settings', fallback = {}, label, onSave, view }) => {
        // `view` lets a page show the value that is really enforced, not a stored copy that may never have been saved.
        r.get(path, need(resource), asyncHandler(async (_req, res) => ok(res, { [label]: view ? await view(await readConfig(key, fallback)) : await readConfig(key, fallback) })));
        const write = asyncHandler(async (req, res) => {
            const b = parse(schema, req.body);
            const before = await readConfig(key, fallback);
            const saved = await writeConfig(key, { ...before, ...b }, req.admin.id);
            if (onSave) await onSave(b, req.admin.id);
            await recordAudit(req, `settings.${key}`, { entity: 'settings', entityId: key, before, after: b });
            ok(res, { [label]: saved.value }, 'Saved');
        });
        r.put(path, need(resource, 'write'), write);
        r.patch(path, need(resource, 'write'), write);
    };
    // The minimum is what withdrawals are really checked against (Master setting finance.minimumWithdrawal, whole rupees, at least 1);
    // `isEnabled` is read by the restaurant withdrawal itself (partnerFinance). Saving here without updating them would be a dead switch.
    configRoute('/restaurant-withdrawal-setting', 'restaurant_withdrawal', z.object({ minimumAmount: money(100_000).optional(), isEnabled: z.boolean().optional() }), {
        label: 'setting', fallback: { minimumAmount: 0, isEnabled: true }, resource: 'wallet',
        // Withdrawals are really held to finance.minimumWithdrawal (100 by default); the stored copy is 0 until someone saves the page.
        view: async (v) => ({ ...v, minimumAmount: Number((await settingsResolver.get('finance.minimumWithdrawal', { vertical: 'food' })).value) || 100 }),
        onSave: async (b, adminId) => {
            if (b.minimumAmount !== undefined) await settingsResolver.set('finance.minimumWithdrawal', { level: 'global', value: Math.max(1, Math.ceil(b.minimumAmount)), updatedBy: adminId, reason: 'Restaurant withdrawal setting' });
        },
    });
    configRoute('/delivery-emergency-help', 'delivery_emergency_help', z.object({
        medicalEmergency: text(30).optional(), accidentHelpline: text(30).optional(), contactPolice: text(30).optional(), insurance: text(30).optional(), supportEmail: text(254).optional(), note: text(500).optional(),
    }), { label: 'emergencyHelp', resource: 'delivery' });
    // Referral rewards: the panel's fields, stored on the collection the sign-up reward reads (food_referral_settings).
    // `referrerReward` is accepted as the older name of the customer reward. The Master referral settings, when set,
    // override what is paid; this page edits Food's own values.
    const referralBody = z.object({
        referralRewardUser: money(100000).optional(), referralRewardFriend: money(100000).optional(), referralRewardDelivery: money(100000).optional(),
        referralLimitUser: z.coerce.number().int().min(0).max(100000).optional(), referralLimitDelivery: z.coerce.number().int().min(0).max(100000).optional(),
        referralRewardRestaurant: money(100000).optional(), referralLimitRestaurant: z.coerce.number().int().min(0).max(100000).optional(),
        referrerReward: money(100000).optional(),
    });
    r.get('/referral-settings', need('referrals'), asyncHandler(async (_req, res) => ok(res, { referralSettings: await readFoodReferralSettings() })));
    const writeReferral = asyncHandler(async (req, res) => {
        const b = parse(referralBody, req.body);
        if (b.referralRewardUser === undefined && b.referrerReward !== undefined) b.referralRewardUser = b.referrerReward;
        delete b.referrerReward;
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const before = await readFoodReferralSettings();
        const saved = await writeFoodReferralSettings(b);
        await recordAudit(req, 'settings.referral', { entity: 'settings', entityId: 'referral', before, after: b });
        ok(res, { referralSettings: saved }, 'Saved');
    });
    r.put('/referral-settings', need('referrals', 'write'), writeReferral);
    r.patch('/referral-settings', need('referrals', 'write'), writeReferral);

    // The rider cash limit lives in the Master settings registry (finance.cashLimit); this is the food panel's view of it.
    // One page edits two limits: how much cash a rider may hold, and the smallest withdrawal. The second is the shared
    // `finance.minimumWithdrawal` setting (riders and restaurants are held to the same figure).
    const cashLimitView = async () => {
        const [cash, minimum] = await Promise.all([settingsResolver.get('finance.cashLimit', { vertical: 'food' }), settingsResolver.get('finance.minimumWithdrawal', { vertical: 'food' })]);
        return { deliveryCashLimit: cash.value, cashLimit: cash.value, deliveryWithdrawalLimit: minimum.value, source: cash.source, isDefault: cash.isDefault };
    };
    r.get('/delivery-cash-limit', need('delivery'), asyncHandler(async (_req, res) => ok(res, await cashLimitView())));
    r.patch('/delivery-cash-limit', need('delivery', 'write'), asyncHandler(async (req, res) => {
        const b = parse(z.object({ deliveryCashLimit: z.coerce.number().finite().min(0).max(10_000_000), deliveryWithdrawalLimit: z.coerce.number().finite().min(0).max(1_000_000).optional() }), req.body);
        const before = await cashLimitView();
        await settingsResolver.set('finance.cashLimit', { level: 'global', value: b.deliveryCashLimit, updatedBy: req.admin.id, reason: 'Food admin panel' });
        if (b.deliveryWithdrawalLimit !== undefined) await settingsResolver.set('finance.minimumWithdrawal', { level: 'global', value: Math.max(1, Math.ceil(b.deliveryWithdrawalLimit)), updatedBy: req.admin.id, reason: 'Food admin panel (rider cash limit page)' });
        await recordAudit(req, 'settings.cash_limit', { entity: 'setting', entityId: 'finance.cashLimit', before: { value: before.deliveryCashLimit, minimumWithdrawal: before.deliveryWithdrawalLimit }, after: { value: b.deliveryCashLimit, minimumWithdrawal: b.deliveryWithdrawalLimit } });
        ok(res, await cashLimitView(), 'Saved');
    }));

    return r;
};

/**
 * GET /api/v1/env/public: the browser-safe keys every frontend reads at runtime, so a key changed in the admin panel is picked up
 * on the next page load without a rebuild. The Maps browser key is served (it is public by nature, restricted by referrer in
 * the Google console), plus the Firebase web config when set (the push service worker needs it); every other key falls back to the
 * frontend's own build-time value.
 */
export const createPublicEnvRouter = () => {
    const r = express.Router();
    r.get('/public', asyncHandler(async (_req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=30');
        ok(res, { VITE_GOOGLE_MAPS_API_KEY: await mapSettings.getGoogleMapsApiKey(), FIREBASE_CONFIG_SOURCE: 'environment', ...firebaseWebConfig() });
    }));
    return r;
};
