import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { config } from '../src/platform/config/env.js';
import { connectMongo, disconnectMongo } from '../src/platform/db/mongo.js';
import { ALLOWED_ENV_KEYS, groupOfKey } from '../src/core/envSettings/groups.js';
import { ALIASES, EnvSettings, saveEnvSettings } from '../src/core/envSettings/store.js';
import { hasEncryptionKey } from '../src/core/envSettings/encryption.js';
import { loadServiceAccount } from '../src/core/notifications/fcm.js';
import { earlierSaved } from '../src/core/envSettings/routes.js';
import { decrypt } from '../src/core/envSettings/encryption.js';

/**
 * Copies the keys that the developer panel manages out of Backend-v2/.env and Frontend/.env into MongoDB, encrypted.
 *
 *   npm run env:to-db                       dry run: key names only, writes nothing
 *   npm run env:to-db -- --apply --clean    saves, then takes the saved keys' lines out of both .env files
 *   npm run env:to-db -- --apply            saves the keys that are not in the database yet
 *   npm run env:to-db -- --apply --overwrite   also replaces keys already saved there
 *
 * Startup keys (Mongo, JWT, Redis, PORT...) are never copied or removed. A key the admin panel saved with ANOTHER value is
 * not copied (the .env value would take over the one in force). Without --clean the .env files are not changed; with it,
 * only a line whose value is now in the database is removed, and each file is first copied to <name>.before-db.
 * A saved key wins over .env and over the admin panel, on every server that shares the database and ENCRYPTION_KEY.
 */
const BACKEND = fileURLToPath(new URL('..', import.meta.url));

/** Names the .env files use for a panel key, besides the key itself. */
const ALSO = { SMS_INDIA_HUB_OTP_TEMPLATE: 'SMS_INDIA_HUB_TEMPLATE_TEXT' };

const parseFile = (file) => (fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {});

/** { KEY: value } for every panel key the two files hold. The backend file wins. */
export const keysFromFiles = ({ backendFile, frontendFile, log = console.log }) => {
    const backend = parseFile(backendFile);
    const frontend = parseFile(frontendFile);
    const found = {};
    for (const key of ALLOWED_ENV_KEYS) {
        const names = [key, ALIASES[key], ALSO[key]].filter(Boolean);
        const value = [backend, frontend].flatMap((env) => names.map((n) => String(env[n] ?? '').trim())).find(Boolean);
        if (value) found[key] = value;
    }
    try {
        // The service account is often a path to a file: the database holds the JSON itself.
        const account = loadServiceAccount(
            { ...backend, FIREBASE_SERVICE_ACCOUNT_JSON: found.FIREBASE_SERVICE_ACCOUNT || '' },
            { readFile: (p) => fs.readFileSync(path.resolve(path.dirname(backendFile), p), 'utf8') },
        );
        if (account) found.FIREBASE_SERVICE_ACCOUNT = JSON.stringify(account);
    } catch (err) {
        delete found.FIREBASE_SERVICE_ACCOUNT;
        log(`FIREBASE_SERVICE_ACCOUNT skipped: ${err.code === 'ENOENT' ? 'the file in FIREBASE_SERVICE_ACCOUNT_PATH was not found' : err.message}`);
    }
    return found;
};

/** Every .env name that carries a panel key. */
const keyOfName = new Map(ALLOWED_ENV_KEYS.flatMap((key) => [key, ALIASES[key], ALSO[key]].filter(Boolean).map((name) => [name, key])));
keyOfName.set('FIREBASE_SERVICE_ACCOUNT_JSON', 'FIREBASE_SERVICE_ACCOUNT');
keyOfName.set('FIREBASE_SERVICE_ACCOUNT_PATH', 'FIREBASE_SERVICE_ACCOUNT');

/** Removes the lines whose value the database now holds (and empty panel lines). Anything else stays, and is named. */
const cleanFile = (file, stored, log) => {
    if (!fs.existsSync(file)) return [];
    const text = fs.readFileSync(file, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const removed = [];
    const left = [];
    const lines = text.split(/\r?\n/).filter((line) => {
        const [name, raw] = Object.entries(dotenv.parse(line))[0] || [];
        const key = keyOfName.get(name);
        if (!key) return true;
        let value = String(raw).trim();
        if (value && name.startsWith('FIREBASE_SERVICE_ACCOUNT')) {
            try {
                value = JSON.stringify(loadServiceAccount({ [name]: value }, { readFile: (p) => fs.readFileSync(path.resolve(path.dirname(file), p), 'utf8') }));
            } catch { value = null; }
        }
        if (value !== '' && value !== stored[key]) { left.push(name); return true; }
        removed.push(name);
        return false;
    });
    if (removed.length) {
        fs.copyFileSync(file, `${file}.before-db`);
        fs.writeFileSync(file, lines.join(eol).replace(/(\r?\n){3,}/g, eol + eol));
    }
    log(`${path.basename(path.dirname(file))}/${path.basename(file)}: removed ${removed.join(', ') || 'nothing'}`);
    if (left.length) log(`  left in the file (not the value in the database): ${left.join(', ')}`);
    return removed;
};

export const migrateEnvToDb = async ({ backendFile, frontendFile, apply = false, overwrite = false, clean = false, log = console.log }) => {
    const found = keysFromFiles({ backendFile, frontendFile, log });
    const doc = await EnvSettings.findById('app_env').lean();
    const saved = (key) => Boolean(doc?.settings?.[groupOfKey(key)]?.[key]);
    const names = Object.keys(found);
    const panel = await earlierSaved();
    const clash = names.filter((k) => !saved(k) && String(panel[k] || '').trim() && String(panel[k]).trim() !== found[k]);
    const add = names.filter((k) => !saved(k) && !clash.includes(k));
    const replace = overwrite ? names.filter(saved) : [];
    const kept = overwrite ? [] : names.filter(saved);
    log(`New (not in the database): ${add.join(', ') || 'none'}`);
    if (replace.length) log(`Replacing the saved value: ${replace.join(', ')}`);
    if (kept.length) log(`Already saved, left as they are: ${kept.join(', ')}`);
    if (clash.length) log(`Not copied, the admin panel has another value in force (set these in the developer panel): ${clash.join(', ')}`);
    const write = [...add, ...replace];
    if (apply && write.length) await saveEnvSettings(Object.fromEntries(write.map((k) => [k, found[k]])), { by: 'env:to-db' });
    log(apply ? `Saved ${write.length} key(s).` : 'Dry run: nothing was written. Add --apply to save.');
    let removed = [];
    if (apply && clean) {
        // read back from the database: a line goes only when its value is really there
        const now = await EnvSettings.findById('app_env').lean();
        const stored = Object.fromEntries(Object.values(now?.settings || {}).flatMap((g) => Object.entries(g || {})).map(([k, v]) => [k, decrypt(v)]));
        removed = [backendFile, frontendFile].flatMap((file) => cleanFile(file, stored, log));
    }
    return { add, replace, kept, clash, removed, applied: apply };
};

const run = async () => {
    if (!hasEncryptionKey()) throw new Error('Set ENCRYPTION_KEY in Backend-v2/.env first. Every server using this database needs the same one.');
    console.log(`Database: ${config.mongo.uri.replace(/\/\/[^@/]*@/, '//***@').split('?')[0]}`);
    await connectMongo();
    await migrateEnvToDb({
        backendFile: path.join(BACKEND, '.env'),
        frontendFile: path.join(BACKEND, '../Frontend/.env'),
        apply: process.argv.includes('--apply'),
        overwrite: process.argv.includes('--overwrite'),
        clean: process.argv.includes('--clean'),
    });
};

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    run()
        .catch((err) => { console.error(err.message); process.exitCode = 1; })
        .finally(() => disconnectMongo());
}
