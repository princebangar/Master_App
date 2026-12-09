import { spawn } from 'node:child_process';
import express from 'express';
import { asyncHandler } from '../../platform/http/asyncHandler.js';
import { ApiError } from '../../platform/errors/ApiError.js';
import { PlatformProfile } from '../settings/platformProfile.model.js';
import { ThirdPartySetting } from '../settings/thirdParty.model.js';
import { credentials } from '../settings/credentials.js';
import { mapSettings } from '../settings/mapSettings.js';
import { recordAudit } from '../audit/audit.js';
import { ALLOWED_ENV_KEYS } from './groups.js';
import { envSettings, saveEnvSettings, environmentValue } from './store.js';
import { hasEncryptionKey } from './encryption.js';
import { readServerEnv, writeServerEnv } from './serverEnv.js';

/**
 * Developer panel > Environment & Keys (mounted inside /developer, so only a developer session gets here).
 *
 *   GET  /developer/env                 every managed key: what is in force and where it comes from
 *   PUT  /developer/env                 { KEY: value }; an empty value removes the saved one
 *   GET  /developer/env/server          the startup keys of the server's .env (?reveal=1 includes the secrets)
 *   PUT  /developer/env/server          rewrites that file
 *   POST /developer/env/reload          pm2 reload of this server
 *
 * The audit log records which keys changed, never their values.
 */
const ok = (res, data = null, message = 'OK', status = 200) => res.status(status).json({ success: true, message, data });

/** What the admin panel saved before the keys moved here: still in force until a value is saved here. */
export const earlierSaved = async () => {
    const [profile, third] = await Promise.all([
        PlatformProfile.findById('platform').select('+integrations.razorpay.keySecret +integrations.razorpay.webhookSecret +integrations.sms.apiKey +integrations.firebase.serviceAccount').lean(),
        ThirdPartySetting.findOne({ scope: 'default' }).lean(),
    ]);
    const ig = profile?.integrations || {};
    return {
        RAZORPAY_KEY_ID: ig.razorpay?.keyId,
        RAZORPAY_KEY_SECRET: ig.razorpay?.keySecret,
        RAZORPAY_WEBHOOK_SECRET: ig.razorpay?.webhookSecret,
        SMS_INDIA_HUB_API_KEY: ig.sms?.apiKey,
        SMS_INDIA_HUB_SENDER_ID: ig.sms?.senderId,
        SMS_INDIA_HUB_DLT_TEMPLATE_ID: ig.sms?.templateId,
        SMS_INDIA_HUB_OTP_TEMPLATE: ig.sms?.templateText,
        FIREBASE_SERVICE_ACCOUNT: ig.firebase?.serviceAccount,
        GOOGLE_MAPS_API_KEY: third?.map_apis?.google_map_key_for_web_apps,
        GOOGLE_MAPS_SERVER_API_KEY: third?.map_apis?.google_map_key_for_distance_matrix,
    };
};

const choices = { RAZORPAY_MODE: ['test', 'live'], SMS_PROVIDER: ['smsindiahub', 'smswala', 'msg91'] };
const NUMBERS = /^(OTP_(EXPIRY|MAX|RATE)|RATE_LIMIT_(WINDOW|MAX|DEV)|AUTH_RATE|BCRYPT|EMAIL_PORT|OBD_(RETRY|DTMF|WAIT))/;
const ONE_OR_MORE = /^(RATE_LIMIT_(WINDOW|MAX|DEV_MAX)|AUTH_RATE_LIMIT_)/;

const validate = (updates) => {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw ApiError.badRequest('Send the keys to change');
    const out = {};
    for (const [key, raw] of Object.entries(updates)) {
        if (!ALLOWED_ENV_KEYS.includes(key)) throw ApiError.badRequest(`${key} is not a managed key`);
        if (raw !== null && typeof raw !== 'string') throw ApiError.badRequest(`${key}: must be text`);
        const value = String(raw ?? '').trim();
        if (value.length > 20000) throw ApiError.badRequest(`${key}: value is too long`);
        if (value && choices[key] && !choices[key].includes(value)) throw ApiError.badRequest(`${key} must be one of ${choices[key].join(', ')}`);
        if (value && NUMBERS.test(key) && !/^\d+$/.test(value)) throw ApiError.badRequest(`${key}: numbers only`);
        if (value && ONE_OR_MORE.test(key) && Number(value) < 1) throw ApiError.badRequest(`${key}: must be 1 or more`);
        if (value && key === 'FIREBASE_SERVICE_ACCOUNT') {
            let account = null;
            try { account = JSON.parse(value); } catch { /* reported below */ }
            if (!account?.private_key || !account?.client_email || !account?.project_id) throw ApiError.badRequest('FIREBASE_SERVICE_ACCOUNT is not a Firebase service account key');
        }
        out[key] = value;
    }
    return out;
};

/** `pm2 reload` of the process this server runs under; nothing else on the machine. */
const pm2Name = () => (process.env.pm_id !== undefined && /^[\w.-]+$/.test(process.env.name || '') ? process.env.name : null);

export const createEnvRouter = () => {
    const router = express.Router();
    let reloading = false;

    router.get('/', asyncHandler(async (_req, res) => {
        const [saved, earlier] = await Promise.all([envSettings(), earlierSaved()]);
        const data = Object.fromEntries(ALLOWED_ENV_KEYS.map((key) => {
            const value = saved[key] ?? (String(earlier[key] || '') || environmentValue(key));
            return [key, { value, isOverridden: saved[key] !== undefined }];
        }));
        res.set('Cache-Control', 'no-store');
        return ok(res, { keys: data, canSave: hasEncryptionKey() });
    }));

    router.put('/', asyncHandler(async (req, res) => {
        const changed = await saveEnvSettings(validate(req.body), { by: req.admin.id });
        credentials.invalidateCache();
        mapSettings.invalidateCache();
        await recordAudit(req, 'developer.env_update', { entity: 'env_settings', entityId: 'app_env', meta: { changed } });
        return ok(res, { changed }, 'Settings saved');
    }));

    router.get('/server', asyncHandler(async (req, res) => {
        const reveal = req.query?.reveal === '1';
        if (reveal) await recordAudit(req, 'developer.server_env_reveal', { entity: 'server_env' });
        res.set('Cache-Control', 'no-store');
        return ok(res, readServerEnv({ reveal }));
    }));

    router.put('/server', asyncHandler(async (req, res) => {
        const changed = writeServerEnv(req.body);
        if (changed.length) await recordAudit(req, 'developer.server_env_update', { entity: 'server_env', meta: { changed } });
        return ok(res, { changed }, changed.length ? 'Server .env updated. Reload the servers to apply.' : 'No server .env changes');
    }));

    router.post('/reload', asyncHandler(async (req, res) => {
        const name = pm2Name();
        if (!name) throw ApiError.badRequest('This server is not running under PM2. Restart it by hand to apply the changes.');
        if (reloading) throw ApiError.conflict('A reload is already in progress');
        reloading = true;
        await recordAudit(req, 'developer.reload', { entity: 'server' });
        res.on('finish', () => {
            const child = spawn('pm2', ['reload', name], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' });
            child.on('error', () => { reloading = false; });
            child.unref();
            setTimeout(() => { reloading = false; }, 60_000).unref();
        });
        return ok(res, null, 'Reloading the server. This takes a few seconds.', 202);
    }));

    return router;
};
