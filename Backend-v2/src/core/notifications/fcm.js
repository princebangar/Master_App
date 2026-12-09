import fs from 'node:fs';
import crypto from 'node:crypto';
import { logger } from '../../platform/logger/logger.js';

/**
 * The FCM transport: the one place that talks to Firebase Cloud Messaging.
 *
 * Credentials come from the admin panel's saved service account if there is one (`createStoredAwareTransport`), else from the
 * environment (`createTransportFromEnv`), and are never written to a log or a file:
 *   FIREBASE_SERVICE_ACCOUNT_JSON   the service-account JSON itself (raw, or base64 of it, for hosts that only hold env vars)
 *   FIREBASE_SERVICE_ACCOUNT_PATH   or a path to the JSON on the server (GOOGLE_APPLICATION_CREDENTIALS is read as a fallback)
 *   PUSH_ENABLED=false              switches push off even when credentials exist
 * With none of them set the transport is "not configured": sends are logged at debug level and reported as skipped, and
 * the in-app inbox (which is written separately) still works.
 *
 * A transport is { configured, name, sendEach(messages) -> [{ ok, messageId?, error?: { code, message } }] }, one result per
 * message in the same order, and optionally `isConfigured()` (async: for a transport whose answer can change at run time; the sender
 * prefers it over `configured`). The sender depends on that shape only, so tests pass a fake.
 */

/** Permanent: the token is dead and should be removed from the account. */
export const INVALID_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/mismatched-credential']);
/** Worth another try later. Anything not listed here and not an invalid token is treated as permanent. */
export const TRANSIENT_CODES = new Set([
    'messaging/internal-error', 'messaging/server-unavailable', 'messaging/message-rate-exceeded', 'messaging/device-message-rate-exceeded',
    'messaging/topics-message-rate-exceeded', 'messaging/quota-exceeded', 'messaging/unknown-error', 'app/network-error', 'app/network-timeout',
]);

/** 'invalid_token' | 'transient' | 'permanent' for one failed result. */
export const classifyError = (error) => {
    const code = String(error?.code || '');
    if (INVALID_TOKEN_CODES.has(code)) return 'invalid_token';
    // "invalid-argument" is also what a bad payload gets; only a complaint about the token itself means the token is dead.
    if (code === 'messaging/invalid-argument' && /registration token|token/i.test(String(error?.message || ''))) return 'invalid_token';
    return TRANSIENT_CODES.has(code) ? 'transient' : 'permanent';
};

/** The parsed service account, or null. Throws only for text that is present but not valid JSON (message never includes the text). */
export const loadServiceAccount = (env = process.env, { readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) => {
    let raw = String(env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
    if (!raw) {
        const file = String(env.FIREBASE_SERVICE_ACCOUNT_PATH || env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
        if (!file) return null;
        raw = String(readFile(file)).trim();
    }
    if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error('Firebase service account is not valid JSON'); }
    if (!parsed?.private_key || !parsed?.client_email || !parsed?.project_id) throw new Error('Firebase service account is missing project_id, client_email or private_key');
    return parsed;
};

export const createLogTransport = ({ log = logger } = {}) => ({
    name: 'log-only',
    configured: false,
    async sendEach(messages) {
        log.debug(`push not configured: ${messages.length} message(s) not sent`);
        return messages.map(() => ({ ok: false, skipped: true }));
    },
    async sendTopic() {
        log.debug('push not configured: topic message not sent');
        return { ok: false, skipped: true };
    },
});

/** firebase-admin version. Loaded lazily so a deployment without push never pays for it. */
export const createFirebaseTransport = ({ serviceAccount, appName = 'superapp-push', loadAdmin = async () => ({ app: await import('firebase-admin/app'), messaging: await import('firebase-admin/messaging') }), log = logger } = {}) => {
    let messagingPromise = null;
    const messaging = () => {
        messagingPromise ??= (async () => {
            const { app, messaging: msg } = await loadAdmin();
            const existing = app.getApps().find((a) => a.name === appName);
            const fb = existing || app.initializeApp({ credential: app.cert(serviceAccount) }, appName);
            return msg.getMessaging(fb);
        })();
        return messagingPromise;
    };
    return {
        name: 'fcm',
        configured: true,
        async sendEach(messages) {
            if (!messages.length) return [];
            let m;
            try { m = await messaging(); } catch (err) {
                messagingPromise = null;
                log.error(`FCM could not start: ${err.message}`);
                return messages.map(() => ({ ok: false, error: { code: 'app/network-error', message: 'FCM unavailable' } }));
            }
            const out = [];
            for (let i = 0; i < messages.length; i += 500) { // sendEach takes at most 500
                try {
                    const res = await m.sendEach(messages.slice(i, i + 500));
                    res.responses.forEach((r) => out.push(r.success ? { ok: true, messageId: r.messageId } : { ok: false, error: { code: r.error?.code || 'messaging/unknown-error', message: r.error?.message || '' } }));
                } catch (err) {
                    messages.slice(i, i + 500).forEach(() => out.push({ ok: false, error: { code: err?.code || 'app/network-error', message: String(err?.message || '').slice(0, 200) } }));
                }
            }
            return out;
        },
        /** One message to every device subscribed to message.topic. */
        async sendTopic(message) {
            try {
                const m = await messaging();
                return { ok: true, messageId: await m.send(message) };
            } catch (err) {
                return { ok: false, error: { code: err?.code || 'app/network-error', message: String(err?.message || '').slice(0, 200) } };
            }
        },
    };
};

/** The transport for this process: real FCM when credentials are present and push is not switched off, else log-only. */
export const createTransportFromEnv = ({ env = process.env, log = logger, ...rest } = {}) => {
    if (String(env.PUSH_ENABLED ?? '').toLowerCase() === 'false') return createLogTransport({ log });
    // A test run must never reach the real FCM, even on a machine whose .env has credentials; tests inject a fake transport.
    if (env.NODE_ENV === 'test') return createLogTransport({ log });
    let serviceAccount;
    try { serviceAccount = loadServiceAccount(env); } catch (err) {
        log.error(`push disabled: ${err.message}`);
        return createLogTransport({ log });
    }
    if (!serviceAccount) return createLogTransport({ log });
    log.info(`push: FCM enabled for project ${serviceAccount.project_id}`);
    return createFirebaseTransport({ serviceAccount, log, ...rest });
};

/**
 * The transport the platform uses: the service account saved in the admin panel (`credentials.firebase()`) when there is one, else the
 * environment, else log-only. It decides per send (the credentials are cached for a short time by `credentials`), so saving or removing the
 * account in the panel takes effect without a restart. A transport is built once per distinct account (a changed account gets its own
 * Firebase app name, otherwise the SDK would keep using the old key).
 *
 * Same switches as `createTransportFromEnv`: PUSH_ENABLED=false and a test run are always log-only, without reading anything. If the saved
 * account cannot be read in time (database slow or down) the environment answers for that call.
 */
export const createStoredAwareTransport = ({ env = process.env, credentials, log = logger, timeoutMs = 2000, ...rest } = {}) => {
    if (String(env.PUSH_ENABLED ?? '').toLowerCase() === 'false' || env.NODE_ENV === 'test') return createLogTransport({ log });
    let envTransport = null;
    const fromEnv = () => (envTransport ??= createTransportFromEnv({ env, log, ...rest }));
    let stored = null; // { fingerprint, transport }

    const savedAccount = async () => {
        if (!credentials?.firebase) return null;
        let timer;
        try {
            const read = await Promise.race([credentials.firebase(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); })]);
            return read?.serviceAccount || null;
        } catch (err) {
            log.warn(`push: could not read the saved Firebase account, using the environment for now: ${err.message}`);
            return null;
        } finally { clearTimeout(timer); }
    };

    const resolve = async () => {
        const account = await savedAccount();
        if (!account) return fromEnv();
        const fingerprint = crypto.createHash('sha256').update(`${account.project_id}|${account.client_email}|${account.private_key_id || ''}|${account.private_key}`).digest('hex');
        if (stored?.fingerprint !== fingerprint) {
            log.info(`push: FCM enabled for project ${account.project_id} (account saved in the admin panel)`);
            stored = { fingerprint, transport: createFirebaseTransport({ serviceAccount: account, appName: `superapp-push-${fingerprint.slice(0, 12)}`, log, ...rest }) };
        }
        return stored.transport;
    };

    return {
        name: 'fcm',
        get configured() { return Boolean((stored?.transport || envTransport)?.configured); }, // last known; `isConfigured` is the live answer
        async isConfigured() { return Boolean((await resolve()).configured); },
        async sendEach(messages) { return (await resolve()).sendEach(messages); },
        async sendTopic(message) {
            const t = await resolve();
            return t.sendTopic ? t.sendTopic(message) : { ok: false, skipped: true };
        },
    };
};
