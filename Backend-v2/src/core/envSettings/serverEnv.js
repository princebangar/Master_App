import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ApiError } from '../../platform/errors/ApiError.js';
import { parseEnv } from '../../platform/config/env.js';

/**
 * The startup keys kept in Backend-v2/.env (needed before MongoDB is connected), edited from the developer panel.
 * Saving rewrites that file; the change applies after the server restarts. Secrets are masked unless the full ".env" view asks
 * for them. ENCRYPTION_KEY is read only: changing it would make every saved key unreadable.
 * A save that would stop the server from booting is refused, and the previous file is kept as .env.previous.
 */
export const SERVER_ENV_FIELDS = Object.freeze({
    NODE_ENV: { options: ['development', 'production', 'test'] },
    PORT: { type: 'port' },
    MONGODB_URI: { secret: true, type: 'mongo' },
    JWT_ACCESS_SECRET: { secret: true, minLength: 16 },
    JWT_ACCESS_EXPIRES: {},
    JWT_REFRESH_SECRET: { secret: true, minLength: 16 },
    JWT_REFRESH_EXPIRES: {},
    CORS_ALLOWED_ORIGINS: {},
    REDIS_ENABLED: { options: ['true', 'false'] },
    REDIS_URL: { secret: true },
    ENCRYPTION_KEY: { secret: true, readOnly: true },
});

// SERVER_ENV_FILE lets a test work on its own file, never the real one.
const envFile = () => process.env.SERVER_ENV_FILE || fileURLToPath(new URL('../../../.env', import.meta.url));
const readText = () => (fs.existsSync(envFile()) ? fs.readFileSync(envFile(), 'utf8') : '');

const mask = (key, value) => {
    if (!value) return '';
    if (/^[a-z+]+:\/\//i.test(value)) return value.replace(/\/\/[^@/]*@/, '//•••@').split('?')[0];
    return `••••••••${value.length > 8 ? value.slice(-4) : ''}`;
};

export const readServerEnv = ({ reveal = false } = {}) => {
    const values = dotenv.parse(readText());
    return Object.fromEntries(Object.entries(SERVER_ENV_FIELDS).map(([key, rules]) => {
        const value = String(values[key] ?? '').trim();
        return [key, {
            value: rules.secret ? '' : value,
            isSet: Boolean(value),
            isSecret: Boolean(rules.secret),
            readOnly: Boolean(rules.readOnly),
            masked: rules.secret ? mask(key, value) : '',
            ...(reveal && rules.secret ? { secretValue: value } : {}),
        }];
    }));
};

const problemWith = (key, value) => {
    const rules = SERVER_ENV_FIELDS[key];
    if (!rules) return `${key} is not a server setting`;
    if (rules.readOnly) return `${key} can't be changed from the panel`;
    if (/[\r\n]/.test(value)) return `${key}: must be a single line`;
    if (value.length > 2000) return `${key}: value is too long`;
    if (!value) return null;
    if (rules.options && !rules.options.includes(value)) return `${key}: must be one of ${rules.options.join(', ')}`;
    if (rules.type === 'port' && !(Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535)) return `${key}: must be a port number (1-65535)`;
    if (rules.type === 'mongo' && !/^mongodb(\+srv)?:\/\//.test(value)) return `${key}: must start with mongodb:// or mongodb+srv://`;
    if (rules.minLength && value.length < rules.minLength) return `${key}: must be at least ${rules.minLength} characters`;
    return null;
};

const quoted = (value) => {
    if (!/[\s#"'`]/.test(value)) return value;
    return value.includes("'") ? `"${value}"` : `'${value}'`;
};

/** Applies { KEY: value }. An empty secret keeps the current value; an empty plain value removes the line. Returns the names changed. */
export const writeServerEnv = (updates) => {
    const changes = {};
    const problems = [];
    for (const [key, raw] of Object.entries(updates || {})) {
        const value = String(raw ?? '').trim();
        if (SERVER_ENV_FIELDS[key]?.secret && !SERVER_ENV_FIELDS[key].readOnly && !value) continue;
        const problem = problemWith(key, value);
        if (problem) problems.push(problem);
        else changes[key] = value;
    }
    if (problems.length) throw ApiError.badRequest(problems.join('. '));
    const changed = Object.keys(changes);
    if (!changed.length) return changed;

    const before = readText();
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    let text = before;
    for (const [key, value] of Object.entries(changes)) {
        // Every line that sets the key, as dotenv reads it: "KEY=", "KEY = ", "export KEY=". A hand-edited file can hold the key
        // twice; dotenv takes the LAST one, so only replacing the first left the old value in force (and the save was refused).
        // The first line gets the new value and the others are dropped.
        const lines = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[^\\r\\n]*(\\r?\\n)?`, 'gm');
        let seen = false;
        text = text.replace(lines, (_m, nl = '') => {
            if (seen || !value) return '';
            seen = true;
            return `${key}=${quoted(value)}${nl}`;
        });
        if (value && !seen) text = `${text}${text && !text.endsWith('\n') ? eol : ''}${key}=${quoted(value)}${eol}`;
    }

    const parsed = dotenv.parse(text);
    const unsafe = changed.find((k) => (parsed[k] ?? '') !== changes[k]);
    if (unsafe) throw ApiError.badRequest(`${unsafe} could not be written safely. Nothing was changed.`);
    try {
        parseEnv(parsed);
    } catch (err) {
        throw ApiError.badRequest(`Not saved, the server would not start with these values. ${err.message.replace(/\s+/g, ' ')}`);
    }

    const file = envFile();
    if (before) fs.writeFileSync(`${file}.previous`, before, { mode: 0o600 });
    fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    return changed;
};
