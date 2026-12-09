import express from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../platform/http/asyncHandler.js';
import { ApiError } from '../../../../platform/errors/ApiError.js';
import { need } from '../../../../core/identity/adminGuard.js';
import { recordAudit } from '../../../../core/audit/audit.js';
import { sanitizeHtml } from '../../../../core/content/sanitizeHtml.js';
import { LandingPageSetting } from './settings.models.js';
import { DEFAULT_LANDING } from './settings.defaults.js';
import { media } from './settings.schemas.js';
import { ok, parse } from './settings.kit.js';

/**
 * The landing site's content, kept in one document (`TaxiLandingPageSetting`, scope 'default').
 *
 *   GET   /admin/landing-page/settings                (taxi_cms)  the whole document, defaults filled in
 *   PATCH /admin/landing-page/settings                (taxi_cms)  any subset of: hero, contact, social links, store links, FAQs, pages
 *   GET   /admin/landing-page/settings/header-footer  (taxi_cms)  the header and footer colours
 *   PATCH /admin/landing-page/settings/header-footer  (taxi_cms)
 *   GET   /common/landing-page/settings               no sign-in: the same document, for the landing site
 *   GET   /common/settings                            no sign-in: display and switch values the apps and the panel's theme read
 *
 * The page texts are HTML typed by an admin, so they are cleaned (core/content/sanitizeHtml) before they are stored,
 * because the sites render them as HTML (this path is exempt from the global tag-escaping, see ADMIN_XSS_EXEMPT, which
 * would otherwise turn every page into escaped text). Inline images are stored as files and replaced by their URLs.
 * The header/footer is a sub-path of /settings so that same exemption covers it.
 */
const text = (max) => z.string().trim().max(max);
const link = z.string().trim().max(500).refine((s) => s === '' || s.startsWith('/') || /^https?:\/\/[^\s]+$/i.test(s), 'must be a link starting with http:// or https://');
const html = z.string().max(200_000);

const landingBody = z.object({
    video_url: link, logo_url: media, hero_image_url: media, why_us_image_url: media,
    hero_title: text(200), hero_description: text(2000),
    social_links: z.object({ facebook: link, twitter: link, instagram: link, linkedin: link, youtube: link }).partial(),
    contact_email: z.string().trim().max(254).refine((s) => s === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), 'must be an email address'),
    contact_phone: z.string().trim().max(24).regex(/^[0-9+\-\s()]*$/, 'must contain only digits, spaces, + - ( )'),
    contact_address: text(300),
    contact_location: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
    play_store_url: link, app_store_url: link,
    faqs: z.array(z.object({ question: z.string().trim().min(1, 'FAQ question and answer are required').max(300), answer: z.string().trim().min(1, 'FAQ question and answer are required').max(3000) })).max(60),
    pages: z.object({ about_us: html, careers: html, newsroom: html, terms_conditions: html, privacy_policy: html, refund_policy: html, cancellation_policy: html }).partial(),
}).partial();

const hex = z.string().trim().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i, 'must be a colour like #405189').transform((s) => s.toLowerCase());
const headerFooterBody = z.object({ headerBg: hex, headerText: hex, headerActive: hex, footerBg: hex, footerText: hex }).partial();
export const DEFAULT_HEADER_FOOTER = Object.freeze({ headerBg: '#ffffff', headerText: '#212529', headerActive: '#4f46e5', footerBg: '#111827', footerText: '#ffffff' });

const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const landingView = (doc) => {
    const d = doc || {};
    return {
        _id: d._id ? String(d._id) : undefined, scope: 'default',
        ...Object.fromEntries(['video_url', 'logo_url', 'hero_title', 'hero_description', 'hero_image_url', 'why_us_image_url', 'contact_email', 'contact_phone', 'contact_address', 'play_store_url', 'app_store_url'].map((k) => [k, d[k] ?? DEFAULT_LANDING[k]])),
        social_links: { ...DEFAULT_LANDING.social_links, ...(d.social_links || {}) },
        contact_location: { ...DEFAULT_LANDING.contact_location, ...(d.contact_location || {}) },
        faqs: (d.faqs || []).map((f, i) => ({ question: f.question, answer: f.answer, order: f.order ?? i })),
        pages: { ...DEFAULT_LANDING.pages, ...(d.pages || {}) },
        header_footer: { ...DEFAULT_HEADER_FOOTER, ...(d.header_footer || {}) },
        updatedAt: d.updatedAt,
    };
};

const load = () => LandingPageSetting.findOne({ scope: 'default' }).lean();

export const createLandingAdminRouter = ({ service }) => {
    const r = express.Router();
    const read = need('taxi_cms'); const write = need('taxi_cms', 'write');

    r.get('/settings', read, asyncHandler(async (_req, res) => ok(res, landingView(await load()))));

    r.patch('/settings/header-footer', write, asyncHandler(async (req, res) => {
        const b = parse(headerFooterBody, isPlainObject(req.body?.settings) ? req.body.settings : req.body);
        if (!Object.keys(b).length) throw ApiError.badRequest('Nothing to update');
        const before = landingView(await load()).header_footer;
        const set = Object.fromEntries(Object.entries(b).map(([k, v]) => [`header_footer.${k}`, v]));
        await LandingPageSetting.findOneAndUpdate({ scope: 'default' }, { $set: set, $setOnInsert: { scope: 'default' } }, { upsert: true, setDefaultsOnInsert: false });
        const after = landingView(await load()).header_footer;
        await recordAudit(req, 'taxi.landing.header_footer_update', { entity: 'taxi_landing', entityId: 'header-footer', before, after });
        ok(res, after, 'Saved');
    }));
    r.get('/settings/header-footer', read, asyncHandler(async (_req, res) => ok(res, landingView(await load()).header_footer)));

    r.patch('/settings', write, asyncHandler(async (req, res) => {
        const b = parse(landingBody, req.body);
        const set = {};
        for (const k of ['video_url', 'hero_title', 'hero_description', 'contact_email', 'contact_phone', 'contact_address', 'play_store_url', 'app_store_url']) if (b[k] !== undefined) set[k] = b[k];
        for (const k of ['logo_url', 'hero_image_url', 'why_us_image_url']) if (b[k] !== undefined) set[k] = await service.inlineToUrl(b[k], 'taxi-landing');
        for (const [k, v] of Object.entries(b.social_links || {})) set[`social_links.${k}`] = v;
        for (const [k, v] of Object.entries(b.contact_location || {})) set[`contact_location.${k}`] = v;
        for (const [k, v] of Object.entries(b.pages || {})) set[`pages.${k}`] = sanitizeHtml(v);
        if (b.faqs) set.faqs = b.faqs.map((f, order) => ({ ...f, order }));
        if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to update');

        await LandingPageSetting.findOneAndUpdate({ scope: 'default' }, { $set: set, $setOnInsert: { scope: 'default' } }, { upsert: true, setDefaultsOnInsert: false });
        await recordAudit(req, 'taxi.landing.update', { entity: 'taxi_landing', entityId: 'settings', meta: { fields: Object.keys(set) } });
        ok(res, landingView(await load()), 'Saved');
    }));
    return r;
};

export const createLandingPublicRouter = () => {
    const r = express.Router();
    r.get('/settings', asyncHandler(async (_req, res) => ok(res, landingView(await load()))));
    return r;
};

export const createCommonSettingsRouter = ({ service }) => {
    const r = express.Router();
    r.get('/', asyncHandler(async (_req, res) => ok(res, await service.publicBootstrap())));
    return r;
};
