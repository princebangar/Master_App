import express from 'express';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { sendResponse } from '../../platform/http/response.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { PlatformProfile } from './platformProfile.model.js';
import { mapSettings } from './mapSettings.js';
import { getFeatureFlags } from './featureFlags.js';

/**
 * What the partner app (restaurant / grocery) asks for before anyone has signed in. No token, small, cacheable.
 *
 *   GET /v1/partner-app/config        { features: { food, taxi, qc, services }, loginImageUrl, verifyImageUrl, welcomeImageUrl, primaryColor, headerColorFrom, headerColorTo, tagline, promo: { title, subtitle, button, imageUrl }, brandName, sounds: { orderUrl, rideUrl }, mapsApiKey, legal: { terms, privacy, refund, cancellation, shipping } }
 *   GET /v1/partner-app/delivery-config   { features: { food, taxi, qc, services }, loginImageUrl, verifyImageUrl, welcomeImageUrl, primaryColor, headerColorFrom, headerColorTo, tagline, requestSoundUrl, mapsApiKey, welcomeTitle, welcomeSubtitle, welcomePerks[], brandName, legal }   (the delivery partner app)
 *   GET /v1/partner-app/legal/:kind   { kind, title, text }     kind: terms | privacy | refund | cancellation | shipping
 *
 * `legal` in the config says which of the admin's policy pages have text, so the app lists only those.
 *
 * Empty strings mean "not set in Master settings": the app keeps its built-in image and colour.
 * The legal text is returned as plain text (tags stripped) because the app shows it in a native sheet, not a web view.
 */
const COLOR = /^#[0-9a-fA-F]{6}$/;
const LEGAL = { terms: 'Terms & Conditions', privacy: 'Privacy Policy', refund: 'Refund Policy', cancellation: 'Cancellation Policy', shipping: 'Shipping Policy' };
const toText = (html) => String(html || '')
    .replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/li)\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();

export const createPartnerAppRouter = () => {
    const r = express.Router();
    const load = () => PlatformProfile.findById('platform').select('brand.name partnerApp deliveryApp legal').lean();

    // Uploaded pictures are stored as '/api/v1/files/...'; the app needs a full link, so a relative one gets this server's own address.
    const absolute = (req) => (u) => (String(u || '').startsWith('/') ? `${req.protocol}://${req.get('host')}${u}` : (u || ''));

    r.get('/config', asyncHandler(async (req, res) => {
        const d = (await load()) || {};
        const p = d.partnerApp || {};
        const abs = absolute(req);
        res.setHeader('Cache-Control', 'public, max-age=60');
        sendResponse(res, 200, 'Partner app config', {
            loginImageUrl: abs(p.loginImageUrl),
            verifyImageUrl: abs(p.verifyImageUrl || p.loginImageUrl),
            welcomeImageUrl: abs(p.welcomeImageUrl),
            primaryColor: COLOR.test(p.primaryColor || '') ? p.primaryColor : '',
            headerColorFrom: COLOR.test(p.headerColorFrom || '') ? p.headerColorFrom : '',
            headerColorTo: COLOR.test(p.headerColorTo || '') ? p.headerColorTo : '',
            tagline: p.tagline || '',
            promo: { title: p.promoTitle || '', subtitle: p.promoSubtitle || '', button: p.promoButton || '', imageUrl: abs(p.promoImageUrl) },
            // The ring the admin chose for each app; '' = keep the app's built-in ring.
            sounds: { orderUrl: abs(p.orderSoundUrl), rideUrl: abs(p.rideSoundUrl) },
            // The platform's Google Maps key (Master settings > Map APIs, then the server's env): the store-location map uses it.
            mapsApiKey: (await mapSettings.getGoogleMapsApiKey().catch(() => '')) || '',
            brandName: d.brand?.name || '',
            legal: Object.fromEntries(Object.keys(LEGAL).map((k) => [k, Boolean(toText(d.legal?.[k]))])),
            // which whole modules this deployment offers (Master > Feature flags): the app hides a switched-off one
            features: await getFeatureFlags(),
        });
    }));

    r.get('/delivery-config', asyncHandler(async (req, res) => {
        const d = (await load()) || {};
        const p = d.deliveryApp || {};
        const abs = absolute(req);
        const color = (c) => (COLOR.test(c || '') ? c : '');
        res.setHeader('Cache-Control', 'public, max-age=60');
        sendResponse(res, 200, 'Delivery app config', {
            loginImageUrl: abs(p.loginImageUrl),
            verifyImageUrl: abs(p.verifyImageUrl || p.loginImageUrl),
            welcomeImageUrl: abs(p.welcomeImageUrl),
            primaryColor: color(p.primaryColor),
            headerColorFrom: color(p.headerColorFrom),
            headerColorTo: color(p.headerColorTo),
            tagline: p.tagline || '',
            // This app's own key if the admin set one in Delivery app look, otherwise the platform's Google Maps key (Master settings > Map APIs, then the server's env).
            mapsApiKey: /^[A-Za-z0-9_-]{20,80}$/.test(p.mapsApiKey || '') ? p.mapsApiKey : (await mapSettings.getGoogleMapsApiKey().catch(() => '')) || '',
            requestSoundUrl: abs(p.requestSoundUrl),
            // The taxi "Ride request ring" (Master settings > Partner app): the driver half of this app rings with it.
            rideSoundUrl: abs(d.partnerApp?.rideSoundUrl),
            welcomeTitle: p.welcomeTitle || '',
            welcomeSubtitle: p.welcomeSubtitle || '',
            welcomePerks: [p.welcomePerk1, p.welcomePerk2, p.welcomePerk3].map((x) => String(x || '').trim()).filter(Boolean),
            brandName: d.brand?.name || '',
            legal: Object.fromEntries(Object.keys(LEGAL).map((k) => [k, Boolean(toText(d.legal?.[k]))])),
            features: await getFeatureFlags(), // Master > Feature flags: food/qc decide the delivery businesses, taxi the driver side
        });
    }));

    r.get('/legal/:kind', asyncHandler(async (req, res) => {
        const kind = String(req.params.kind || '').toLowerCase();
        if (!LEGAL[kind]) throw ApiError.notFound('Unknown page');
        const d = (await load()) || {};
        res.setHeader('Cache-Control', 'public, max-age=60');
        sendResponse(res, 200, LEGAL[kind], { kind, title: LEGAL[kind], text: toText(d.legal?.[kind]) });
    }));

    return r;
};
