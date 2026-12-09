import crypto from 'node:crypto';
import { PlatformProfile } from './platformProfile.model.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { logger } from '../../platform/logger/logger.js';
import { envSettings } from '../envSettings/store.js';

/**
 * Integration credentials: the admin panel's (Master > Platform settings) if saved there, else .env.
 *
 * A key saved in the developer panel (core/envSettings) wins over both of the below.
 *
 * THE RULE: a value saved in the panel wins; empty means "not managed here" and the environment is used. So the
 * day this ships nothing changes, and a key moves over the moment an admin saves it, with no redeploy.
 *
 * The Firebase service account for push follows the same rule (`firebase()`): saved in the panel wins, else the environment (core/notifications/fcm.js).
 *
 * The Razorpay key id and secret MOVE AS ONE PAIR: both must be saved in the panel before either is used, so a
 * half-entered pair can never mix two accounts (a live id with a test secret signs nothing that verifies).
 * The webhook secret is independent.
 *
 * Async with a 30 s cache (the old code kept a synchronous global refreshed on a timer, which made a failed
 * first load read as "no credentials"). A failed read keeps the last good value rather than falling back to
 * nothing, and is never cached as "no keys".
 */
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

/** One value for "these exact SMS settings": the key, sender, template id and text, gateway id, URL and the DLT parameter name. */
export const smsFingerprint = (c) => crypto.createHash('sha256')
    .update(JSON.stringify([c.apiKey, c.senderId, c.templateId, c.templateText, c.gwid, c.url, c.dltParam].map((x) => String(x ?? '').trim())))
    .digest('hex');

/** The Razorpay pair saved in the developer panel, or null. The "active key" pair is used when it matches the mode; else the mode's own pair. */
export const developerRazorpay = (k) => {
    const mode = str(k.RAZORPAY_MODE) === 'live' ? 'live' : 'test';
    const pair = (id, secret) => (str(k[id]) && str(k[secret]) ? { keyId: str(k[id]), keySecret: str(k[secret]) } : null);
    const active = pair('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET');
    if (active && (!str(k.RAZORPAY_MODE) || active.keyId.startsWith(`rzp_${mode}_`))) return active;
    return pair(`RAZORPAY_${mode.toUpperCase()}_KEY_ID`, `RAZORPAY_${mode.toUpperCase()}_KEY_SECRET`);
};

/**
 * SMS as set in the developer panel, laid over what was in force. The panel takes SMS over once an SMS India Hub API key is saved
 * there: then SMS is on unless "Default OTP" is switched on. (MSG91 and SMSWala are stored only; their senders come later.)
 */
export const developerSms = (base, k) => {
    if (!str(k.SMS_INDIA_HUB_API_KEY) || (str(k.SMS_PROVIDER) || 'smsindiahub') !== 'smsindiahub') return base;
    const out = {
        ...base,
        enabled: str(k.USE_DEFAULT_OTP) !== 'true',
        apiKey: str(k.SMS_INDIA_HUB_API_KEY),
        senderId: str(k.SMS_INDIA_HUB_SENDER_ID) || base.senderId,
        templateId: str(k.SMS_INDIA_HUB_DLT_TEMPLATE_ID) || base.templateId,
        templateText: str(k.SMS_INDIA_HUB_OTP_TEMPLATE) || base.templateText,
        source: 'developer',
    };
    out.verified = true; // no test-SMS step here: saving the key is the developer's decision
    return out;
};

export const createCredentials = ({ config = defaultConfig, Model = PlatformProfile, ttlMs = 30_000, now = Date.now, log = logger, env = process.env, developer = envSettings } = {}) => {
    let cache = null;

    const load = async () => {
        if (cache && now() - cache.at < ttlMs) return cache.profile;
        try {
            const doc = await Model.findById('platform')
                .select('+integrations.razorpay.keySecret +integrations.razorpay.webhookSecret +integrations.firebase.serviceAccount +integrations.sms.apiKey +integrations.sms.verifiedHash')
                .lean();
            cache = { at: now(), profile: doc || {} };
        } catch (err) {
            log.warn(`credentials: could not read the platform profile, keeping the last good value: ${err.message}`);
            if (!cache) return {}; // nothing good yet: the environment answers, and the next call tries again
        }
        return cache.profile;
    };

    const smsOf = (s, p) => {
        const pick = (panel, key) => str(panel) || str(env?.[key]);
        const out = {
            enabled: s.enabled === true,
            url: pick(s.url, 'SMS_INDIA_HUB_URL'),
            apiKey: pick(s.apiKey, 'SMS_INDIA_HUB_API_KEY'),
            senderId: pick(s.senderId, 'SMS_INDIA_HUB_SENDER_ID'),
            gwid: pick(s.gwid, 'SMS_INDIA_HUB_GWID'),
            templateId: pick(s.templateId, 'SMS_INDIA_HUB_DLT_TEMPLATE_ID'),
            templateText: pick(s.templateText, 'SMS_INDIA_HUB_TEMPLATE_TEXT'),
            dltParam: str(s.dltParam),
            brandName: str(p.brand?.name),
            source: str(s.apiKey) ? 'master' : 'env',
            verifiedAt: s.verifiedAt || null,
            verifiedTo: str(s.verifiedTo),
        };
        // verified = a real test SMS succeeded with exactly the settings now in force (the panel's, with .env filling the gaps)
        out.verified = Boolean(str(s.verifiedHash)) && str(s.verifiedHash) === smsFingerprint(out);
        return out;
    };

    return {
        invalidateCache: () => { cache = null; },

        /** The service account saved in the panel, parsed, or null (then the environment answers). Damaged saved text is ignored and logged without its content. */
        firebase: async () => {
            const raw = str((await developer()).FIREBASE_SERVICE_ACCOUNT) || str((await load()).integrations?.firebase?.serviceAccount);
            if (!raw) return { serviceAccount: null, source: 'env' };
            try {
                const a = JSON.parse(raw);
                if (a?.private_key && a?.client_email && a?.project_id) return { serviceAccount: a, source: 'master' };
            } catch { /* fall through */ }
            log.warn('credentials: the saved Firebase service account is damaged and is being ignored');
            return { serviceAccount: null, source: 'env' };
        },

        /**
         * The SMS (OTP) settings. `enabled` comes ONLY from the panel's toggle (default off = the mock), so setting .env keys never turns real SMS on by
         * itself. The fields follow the panel-wins rule, with SMS_INDIA_HUB_* in .env as the fallback. Also the brand name, for the app-name variable.
         */
        sms: async () => {
            const keys = await developer(); // first: it lays the saved keys over the environment read below
            const p = await load();
            return developerSms(smsOf(p.integrations?.sms || {}, p), keys);
        },

        /** What the SMS settings in force WOULD be if the panel held `panelSms` (the stored values with a save applied): same shape as sms(), to check a save before it is made. */
        smsFrom: async (panelSms) => smsOf(panelSms || {}, await load()),

        razorpay: async () => {
            const keys = await developer();
            const r = (await load()).integrations?.razorpay || {};
            const master = Boolean(str(r.keyId) && str(r.keySecret));
            const own = developerRazorpay(keys);
            const inForce = {
                keyId: master ? str(r.keyId) : str(config.razorpay?.keyId),
                keySecret: master ? str(r.keySecret) : str(config.razorpay?.keySecret),
                webhookSecret: str(keys.RAZORPAY_WEBHOOK_SECRET) || str(r.webhookSecret) || str(config.razorpay?.webhookSecret),
                source: master ? 'master' : 'env',
            };
            return own ? { ...inForce, ...own, source: 'developer' } : inForce;
        },
    };
};

export const credentials = createCredentials();
