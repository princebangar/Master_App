import { ApiError } from '../../platform/errors/ApiError.js';
import { logger } from '../../platform/logger/logger.js';
import { config as defaultConfig } from '../../platform/config/env.js';
import { credentials as defaultCredentials } from '../settings/credentials.js';

/**
 * Sending the one-time code by SMS (SMS India Hub, a DLT-registered gateway).
 *
 * The whole set-up lives in the admin panel (Master > Platform settings > SMS): the on/off toggle, the API key, the sender id, the DLT template id and
 * the template text. OFF is the mock: nothing is sent and the code is whatever the environment allows (the fixed dev code, never in production).
 * ON sends a real random code. The server never logs the API key or the code.
 *
 * The template text is the DLT-approved wording with `##var##` where a value goes: the LAST ##var## is the code, any ##var## before it is the app name
 * ("Welcome to the ##var## ... Your OTP is ##var##"). `##otp##` and `##app##` also work when a template wants a fixed order. The gateway rejects a
 * message that does not match the approved template, so the text is sent exactly as rendered.
 */
export const DEFAULT_URL = 'http://cloud.smsindiahub.in/vendorsms/pushsms.aspx';
export const DEFAULT_DLT_PARAM = 'dlttemplateid';
export const DEFAULT_APP_NAME = 'Aodo';
const TIMEOUT_MS = 10_000;

/** Fill the template. Returns the message text. */
export const renderTemplate = (template, { code, appName = DEFAULT_APP_NAME }) => {
    let text = String(template || '');
    text = text.replace(/##otp##/gi, code).replace(/##app##/gi, appName);
    const total = (text.match(/##var##/gi) || []).length;
    let i = 0;
    return text.replace(/##var##/gi, () => { i += 1; return i === total ? code : appName; });
};

/** The template must have somewhere to put the code. */
export const templateProblem = (template) => {
    const t = String(template || '').trim();
    if (!t) return 'Enter the template text.';
    if (!/##var##|##otp##/i.test(t)) return 'The template text needs ##var## (or ##otp##) where the code goes.';
    return '';
};

const fullNumber = (phone) => `91${String(phone).replace(/\D/g, '').slice(-10)}`;

/** One message through the provider. Throws an Error whose message is safe to log (no key, no code). */
let providerFetch = (...a) => fetch(...a);
/** For tests: replace the network call the admin's test SMS uses. */
export const setProviderFetch = (f) => { providerFetch = f || ((...a) => fetch(...a)); };

export const sendViaProvider = async ({ cfg, phone, text, fetchImpl = (...a) => providerFetch(...a) }) => {
    const url = new URL(cfg.url || DEFAULT_URL);
    const q = url.searchParams;
    q.set('APIKey', cfg.apiKey);
    q.set('msisdn', fullNumber(phone));
    q.set('sid', cfg.senderId);
    q.set('msg', text);
    q.set('fl', '0');
    if (cfg.gwid) q.set('gwid', cfg.gwid);
    if (cfg.templateId) q.set(cfg.dltParam || DEFAULT_DLT_PARAM, cfg.templateId);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let body = '';
    try {
        const res = await fetchImpl(url.toString(), { method: 'GET', signal: ctl.signal, headers: { Accept: 'application/json' } });
        body = String(await res.text()).slice(0, 600);
        if (!res.ok) throw new Error(`the SMS provider answered HTTP ${res.status}`);
    } catch (err) {
        if (err?.name === 'AbortError') throw new Error('the SMS provider did not answer in time');
        if (/^the SMS provider/.test(err?.message || '')) throw err;
        throw new Error(`could not reach the SMS provider (${err?.cause?.code || err?.message || 'network error'})`);
    } finally { clearTimeout(timer); }
    let j = null;
    try { j = JSON.parse(body); } catch { /* a plain text answer */ }
    const code = j?.ErrorCode ?? j?.errorCode;
    const message = j?.ErrorMessage ?? j?.errorMessage ?? (j ? '' : body);
    const ok = j ? String(code) === '000' : /success/i.test(body) && !/fail|error|invalid/i.test(body);
    if (!ok) throw new Error(`the SMS provider refused the message${code !== undefined ? ` (code ${code})` : ''}: ${String(message || 'no reason given').replace(/APIKey=[^&\s]+/gi, 'APIKey=***').slice(0, 160)}`);
    return { jobId: j?.JobId ?? null };
};

/** What is missing before the toggle may be switched on. [] = complete. */
export const missingFields = (c) => [
    !c.apiKey && 'API key', !c.senderId && 'sender id', !c.templateId && 'DLT template id', templateProblem(c.templateText) && 'template text',
].filter(Boolean);

/**
 * The sender the OTP service uses. SMS is live only when the toggle is on, nothing is missing AND a real test SMS has succeeded with the settings now in force.
 * `isLive()` tells it whether a real SMS will go out (then a random code is made even when a dev fixed code is set).
 * Not live: the old behaviour (production refuses, development logs without the code).
 */
export const createSmsSender = ({ credentials = defaultCredentials, config = defaultConfig, log = logger, fetchImpl } = {}) => {
    const live = async () => {
        const c = await credentials.sms();
        return c.enabled && c.verified === true && !missingFields(c).length ? c : null;
    };
    return {
        isLive: async () => Boolean(await live()),
        send: async ({ phone, code, purpose }) => {
            const c = await live();
            if (!c) {
                if (config.isProd) throw ApiError.unavailable('SMS delivery is not configured. Please try again later.');
                log.warn(`[otp] SMS is off (mock); a ${purpose} code was issued for ***${String(phone).slice(-4)}`);
                return;
            }
            const text = renderTemplate(c.templateText, { code, appName: c.brandName || DEFAULT_APP_NAME });
            try {
                await sendViaProvider({ cfg: c, phone, text, fetchImpl });
            } catch (err) {
                log.error(`[otp] SMS for ***${String(phone).slice(-4)} failed: ${err.message}`);
                throw ApiError.unavailable('Could not send the code right now. Please try again.');
            }
        },
    };
};
