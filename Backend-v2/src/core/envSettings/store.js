import mongoose from 'mongoose';
import { logger } from '../../platform/logger/logger.js';
import { ALLOWED_ENV_KEYS, groupOfKey } from './groups.js';
import { encrypt, decrypt } from './encryption.js';

/**
 * The keys saved from the developer panel: ONE document, grouped by service, every value encrypted.
 *
 * PRECEDENCE: a value saved here wins over what the admin panel saved earlier and over .env. A key not saved here changes nothing.
 * Saved values are also laid over process.env (and taken off again when removed), so code that reads the environment at run time
 * sees them. Read with a short cache, so several processes pick a change up on their own.
 */
const schema = new mongoose.Schema(
    {
        _id: { type: String, default: 'app_env' },
        settings: { type: mongoose.Schema.Types.Mixed, default: {} }, // { group: { KEY: encrypted } }
        updatedBy: { type: String, default: '' },
    },
    { collection: 'app_env_settings', timestamps: true, minimize: false, versionKey: false },
);
export const EnvSettings = mongoose.models.EnvSettings || mongoose.model('EnvSettings', schema);

const CACHE_MS = 30_000;

/** Panel names that the code reads under another name. */
export const ALIASES = {
    FIREBASE_SERVICE_ACCOUNT: 'FIREBASE_SERVICE_ACCOUNT_JSON',
    VITE_FIREBASE_API_KEY: 'FIREBASE_API_KEY',
    VITE_FIREBASE_AUTH_DOMAIN: 'FIREBASE_AUTH_DOMAIN',
    VITE_FIREBASE_PROJECT_ID: 'FIREBASE_PROJECT_ID',
    VITE_FIREBASE_STORAGE_BUCKET: 'FIREBASE_STORAGE_BUCKET',
    VITE_FIREBASE_MESSAGING_SENDER_ID: 'FIREBASE_MESSAGING_SENDER_ID',
    VITE_FIREBASE_APP_ID: 'FIREBASE_APP_ID',
    VITE_FIREBASE_MEASUREMENT_ID: 'FIREBASE_MEASUREMENT_ID',
    VITE_FIREBASE_DATABASE_URL: 'FIREBASE_DATABASE_URL',
    VITE_FIREBASE_VAPID_KEY: 'FIREBASE_VAPID_KEY',
};

const original = new Map(); // env name -> its value before the panel's was laid over it
let applied = new Set();

const overlay = (values, env) => {
    const next = new Map();
    for (const [k, v] of Object.entries(values)) {
        next.set(k, v);
        if (ALIASES[k]) next.set(ALIASES[k], v);
    }
    for (const name of new Set([...applied, ...next.keys()])) {
        if (!original.has(name)) original.set(name, env[name]);
        const value = next.has(name) ? next.get(name) : original.get(name);
        if (value === undefined) delete env[name];
        else env[name] = value;
    }
    applied = new Set(next.keys());
};

/** What the environment itself says for a key (not what the panel laid over it). */
export const environmentValue = (name, env = process.env) => {
    for (const n of [name, ALIASES[name]].filter(Boolean)) {
        const v = original.has(n) ? original.get(n) : env[n];
        if (v) return String(v);
    }
    return '';
};

let cache = null; // { at, values }

export const clearEnvSettingsCache = () => { cache = null; };

/** { KEY: value } as saved in the developer panel. A failed read keeps the last good answer. */
export const envSettings = async () => {
    if (mongoose.connection.readyState !== 1) return cache?.values || {};
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.values;
    try {
        const doc = await EnvSettings.findById('app_env').lean();
        const values = {};
        const unreadable = [];
        for (const [group, entries] of Object.entries(doc?.settings || {})) {
            for (const [k, stored] of Object.entries(entries || {})) {
                if (groupOfKey(k) !== group) continue;
                const v = decrypt(stored);
                if (v === null) unreadable.push(k);
                else values[k] = v;
            }
        }
        if (unreadable.length) logger.error(`developer keys that cannot be decrypted (check ENCRYPTION_KEY): ${unreadable.join(', ')}`);
        cache = { at: Date.now(), values };
        overlay(values, process.env);
        return values;
    } catch (err) {
        logger.warn(`developer keys could not be read: ${err.message}`);
        return cache?.values || {};
    }
};

/** Saves { KEY: value }; an empty value removes the key. Unknown keys are ignored. Returns the names changed. */
export const saveEnvSettings = async (updates, { by = '' } = {}) => {
    const $set = {};
    const $unset = {};
    const changed = [];
    for (const [k, v] of Object.entries(updates || {})) {
        if (!ALLOWED_ENV_KEYS.includes(k)) continue;
        const path = `settings.${groupOfKey(k)}.${k}`;
        if (v === null || v === undefined || v === '') $unset[path] = '';
        else $set[path] = encrypt(v); // throws before anything is written when there is no ENCRYPTION_KEY
        changed.push(k);
    }
    if (changed.length) {
        await EnvSettings.updateOne(
            { _id: 'app_env' },
            { $set: { ...$set, updatedBy: String(by) }, ...(Object.keys($unset).length ? { $unset } : {}) },
            { upsert: true },
        );
        clearEnvSettingsCache();
        await envSettings(); // this process follows at once
    }
    return changed;
};
