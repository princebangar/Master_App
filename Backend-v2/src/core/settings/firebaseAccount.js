import { ApiError } from '../../platform/errors/ApiError.js';
import { PlatformProfile } from './platformProfile.model.js';
import { credentials as defaultCredentials } from './credentials.js';

/**
 * The Firebase service account used for push, saved in the admin panel (one for the whole platform: Food and Taxi share the
 * push transport). It lives in the platform profile next to the other integration secrets (`integrations.firebase.serviceAccount`,
 * `select:false`), and `credentials.firebase()` reads it back for the push transport, with the environment as the fallback.
 *
 * Nothing here ever returns or logs the private key: `describe` gives only who the account is for, and a rejected value says what
 * is wrong with it without quoting it.
 */
const KEEP = ['type', 'project_id', 'private_key_id', 'private_key', 'client_email', 'client_id', 'auth_uri', 'token_uri', 'auth_provider_x509_cert_url', 'client_x509_cert_url', 'universe_domain'];

/** Parses and checks a pasted/uploaded service account. Returns only the standard fields; throws a 400 that never quotes the text. */
export const parseFirebaseServiceAccount = (raw) => {
    let a = raw;
    if (typeof raw === 'string') {
        try { a = JSON.parse(raw); } catch { throw ApiError.badRequest('The service account is not valid JSON'); }
    }
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw ApiError.badRequest('The service account is not valid JSON');
    if (a.type !== 'service_account' || typeof a.project_id !== 'string' || !a.project_id || typeof a.client_email !== 'string' || !a.client_email
        || typeof a.private_key !== 'string' || !a.private_key.includes('BEGIN PRIVATE KEY')) {
        throw ApiError.badRequest('That is not a Firebase service account key');
    }
    return Object.fromEntries(KEEP.filter((k) => typeof a[k] === 'string' && a[k] !== '').map((k) => [k, a[k]]));
};

const PATH = 'integrations.firebase.serviceAccount';

/** Who the saved account is for (never the key), or null. */
export const describeFirebaseServiceAccount = async () => {
    const doc = await PlatformProfile.findById('platform').select(`+${PATH}`).lean();
    const raw = doc?.integrations?.firebase?.serviceAccount;
    if (!raw) return null;
    try {
        const a = JSON.parse(raw);
        return a?.project_id ? { type: 'service_account', project_id: String(a.project_id), client_email: String(a.client_email || '') } : null;
    } catch { return null; }
};

/** Validates and saves a service account (replacing any saved one). Returns `describe()`. */
export const saveFirebaseServiceAccount = async (raw, { credentials = defaultCredentials } = {}) => {
    const normalised = parseFirebaseServiceAccount(raw);
    await PlatformProfile.findOneAndUpdate({ _id: 'platform' }, { $set: { [PATH]: JSON.stringify(normalised) } }, { upsert: true, setDefaultsOnInsert: true });
    credentials.invalidateCache();
    return { type: 'service_account', project_id: normalised.project_id, client_email: normalised.client_email };
};

/** Removes the saved account; push then falls back to the environment (or is off). */
export const clearFirebaseServiceAccount = async ({ credentials = defaultCredentials } = {}) => {
    await PlatformProfile.updateOne({ _id: 'platform' }, { $unset: { [PATH]: '' } });
    credentials.invalidateCache();
};
