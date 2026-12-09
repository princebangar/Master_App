import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { envSettings } from '../envSettings/store.js';

/**
 * Cloudinary as a place for PUBLIC pictures, chosen in the developer panel (Image Storage).
 *
 * The account keys (CLOUDINARY_CLOUD_NAME, _API_KEY, _API_SECRET) are the ones saved under Environment & Keys. The choice
 * between this server's disk and Cloudinary is one document in `upload_settings`; it defaults to the disk, so nothing
 * changes until someone switches it. Only pictures that are public and already converted to WebP go to Cloudinary:
 * identity documents, PDFs and sounds always stay on this server. Talks to Cloudinary's HTTP API directly (no package).
 */
export const PROVIDERS = ['local', 'cloudinary'];

const schema = new mongoose.Schema(
    {
        _id: { type: String, default: 'upload' },
        provider: { type: String, enum: PROVIDERS, default: 'local' },
        updatedBy: { type: String, default: '' },
    },
    { collection: 'upload_settings', timestamps: true, versionKey: false },
);
export const UploadSettings = mongoose.models.UploadSettings || mongoose.model('UploadSettings', schema);

const API = 'https://api.cloudinary.com/v1_1';
const TIMEOUT_MS = 20_000;
const CACHE_MS = 15_000;

/** What the environment (with the panel's saved keys laid over it) says about the account. null when any part is missing. */
export const credentials = (env = process.env) => {
    const cloud = String(env.CLOUDINARY_CLOUD_NAME || '').trim();
    const key = String(env.CLOUDINARY_API_KEY || '').trim();
    const secret = String(env.CLOUDINARY_API_SECRET || '').trim();
    return cloud && key && secret ? { cloud, key, secret } : null;
};

let cache = { value: 'local', until: 0 };

export const clearUploadProviderCache = () => { cache = { value: 'local', until: 0 }; };

/** The saved choice. The disk when nothing is saved or the database cannot be read. */
export const getProvider = async () => {
    if (cache.until > Date.now()) return cache.value;
    let value = 'local';
    try {
        value = (await UploadSettings.findById('upload').lean())?.provider || 'local';
    } catch { /* database unavailable: the disk */ }
    cache = { value, until: Date.now() + CACHE_MS };
    return value;
};

export const setProvider = async (provider, by = '') => {
    await UploadSettings.updateOne({ _id: 'upload' }, { $set: { provider, updatedBy: by } }, { upsert: true });
    cache = { value: provider, until: Date.now() + CACHE_MS };
    return provider;
};

/** Makes sure the panel's saved keys are in process.env before they are read. */
const refreshEnv = async () => {
    try { await envSettings(); } catch { /* database unavailable: whatever the environment holds */ }
};

const signature = (params, secret) => crypto.createHash('sha1')
    .update(`${Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&')}${secret}`)
    .digest('hex');

const call = async (url, init) => {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Cloudinary ${res.status}: ${json?.error?.message || res.statusText}`);
    return json;
};

const PREFIX = 'public/cdn/';

/** The Cloudinary side of storage.js. */
export const cloudinaryStore = {
    /** Is the choice "Cloudinary" and is the account complete? */
    enabled: async () => {
        await refreshEnv();
        return Boolean(credentials()) && (await getProvider()) === 'cloudinary';
    },
    cloudName: () => credentials()?.cloud || '',
    /** The link of a stored key (public/cdn/<folder>/<name>.webp). */
    url: (key) => {
        const cloud = credentials()?.cloud;
        return cloud ? `https://res.cloudinary.com/${cloud}/image/upload/${String(key).slice(PREFIX.length)}` : '';
    },
    /** `publicId` has no extension: <folder>/<name>. */
    upload: async (buffer, publicId) => {
        const c = credentials();
        if (!c) throw new Error('Cloudinary is not configured');
        const params = { public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: 'image/webp' }), 'image.webp');
        form.append('api_key', c.key);
        form.append('signature', signature(params, c.secret));
        for (const [k, v] of Object.entries(params)) form.append(k, String(v));
        const result = await call(`${API}/${c.cloud}/image/upload`, { method: 'POST', body: form });
        if (!result?.secure_url) throw new Error('Cloudinary gave no link');
        return result;
    },
    destroy: async (publicId) => {
        const c = credentials();
        if (!c) return;
        const params = { public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
        await call(`${API}/${c.cloud}/image/destroy`, {
            method: 'POST',
            body: new URLSearchParams({ ...params, timestamp: String(params.timestamp), api_key: c.key, signature: signature(params, c.secret) }),
        });
    },
    /** Do these keys work? */
    ping: async () => {
        await refreshEnv();
        const c = credentials();
        if (!c) throw new Error('Save the Cloudinary cloud name, API key and API secret first');
        await call(`${API}/${c.cloud}/ping`, { headers: { Authorization: `Basic ${Buffer.from(`${c.key}:${c.secret}`).toString('base64')}` } });
    },
};

export const warnFallback = (err) => logger.warn('Cloudinary upload failed, the picture was saved on this server', { error: err?.message });
