import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const blank = (v) => v === undefined || v === null || v === '';

const flag = (fallback = false) =>
    z.preprocess((v) => (blank(v) ? fallback : String(v).toLowerCase() === 'true'), z.boolean());

const int = (fallback, min = 0) =>
    z.preprocess((v) => (blank(v) ? fallback : Number(v)), z.number().int().min(min));

const list = z.preprocess(
    (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    z.array(z.string())
);

const schema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(5000, 1),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    SHUTDOWN_TIMEOUT_MS: int(10000, 1),

    MONGODB_URI: z.string().optional(),
    MONGODB_DB_NAME: z.string().optional(),
    MONGODB_DNS_SERVERS: list,
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: int(10000, 1),
    MONGODB_CONNECT_TIMEOUT_MS: int(10000, 1),

    REDIS_ENABLED: flag(false),
    REDIS_URL: z.string().optional(),
    REDIS_HOST: z.string().optional(),
    REDIS_PORT: int(6379, 1),
    REDIS_PASSWORD: z.string().optional(),

    // JWT_SECRET is the old name for JWT_ACCESS_SECRET and is still read.
    JWT_ACCESS_SECRET: z.string().optional(),
    JWT_SECRET: z.string().optional(),
    JWT_ACCESS_EXPIRES: z.string().default('15m'),
    JWT_REFRESH_SECRET: z.string().optional(),
    JWT_REFRESH_EXPIRES: z.string().default('7d'),

    // Rate limiting, with Hungryman's settings and defaults (changed from the developer panel).
    RATE_LIMIT_ENABLED: flag(true),
    RATE_LIMIT_WINDOW: int(15, 1), // minutes
    RATE_LIMIT_MAX: int(3500, 1), // requests per window: per signed-in user, else per IP
    RATE_LIMIT_DEV_MAX: int(2000, 1), // the same in development
    AUTH_RATE_LIMIT_WINDOW: int(15, 1), // minutes
    AUTH_RATE_LIMIT_MAX: int(30, 1),

    // A fake payment gateway for local work. Refused in production (see parseEnv). It is a SEPARATE switch from
    // anything about SMS: the old code let "do not send SMS" also mean "fake the payment gateway", which on a
    // live server let any client claim an order was paid.
    MOCK_PAYMENT_GATEWAY: flag(false),
    // Development: every sign-in limit is OFF unless this is set to false (auth and sign-up HTTP limiters, OTP cooldown,
    // hourly cap and wrong-code cap, password lockouts). Setting it true in production is refused; production always keeps
    // the limits, which stop SMS flooding and code / password guessing.
    DISABLE_AUTH_LIMITS: flag(true),

    CORS_ALLOWED_ORIGINS: list,
    CORS_ALLOWED_HOST_SUFFIXES: list,

    REQUEST_JSON_LIMIT: z.string().default('25mb'),
    REQUEST_URLENCODED_LIMIT: z.string().default('25mb'),
    MAX_UPLOAD_MB: int(10, 1),
    MAX_UPLOAD_FILES: int(20, 1),
    // Where uploaded files are reachable from outside (a CDN or this server's /uploads). Empty: paths are served relative.
    UPLOAD_PUBLIC_BASE_URL: z.string().default(''),

    // The fixed one-time code for local work, so no SMS provider is needed. 1234 when NODE_ENV is set to development;
    // set this only to use another. Refused in production.
    OTP_FIXED_CODE: z.string().regex(/^\d{4,6}$/).optional(),
});

const DEV_MONGODB_URI = 'mongodb://127.0.0.1:27017/superapp';
// Only when NODE_ENV says development in so many words: a server that left NODE_ENV out never gets a known code.
const DEV_OTP_CODE = '1234';

// The upload folder is fixed, not an .env setting (as in Hungryman):
//   NODE_ENV development / test  ->  Backend-v2/uploads
//   anything else, also unset    ->  /var/www/uploads
// Only the test run may point it elsewhere, so tests never write into the project.
const LOCAL_UPLOADS = fileURLToPath(new URL('../../../uploads', import.meta.url));
const uploadRootFrom = (source) => {
    const mode = String(source.NODE_ENV || '').trim().toLowerCase();
    if (mode === 'test' && source.UPLOAD_STORAGE_ROOT) return source.UPLOAD_STORAGE_ROOT;
    return mode === 'development' || mode === 'test' ? LOCAL_UPLOADS : '/var/www/uploads';
};

const redisUrlFrom = (e) => {
    if (e.REDIS_URL) return e.REDIS_URL;
    if (!e.REDIS_HOST) return undefined;
    const auth = e.REDIS_PASSWORD ? `:${encodeURIComponent(e.REDIS_PASSWORD)}@` : '';
    return `redis://${auth}${e.REDIS_HOST}:${e.REDIS_PORT}`;
};

const rateLimitShape = (e) => ({
    enabled: e.RATE_LIMIT_ENABLED,
    windowMinutes: e.RATE_LIMIT_WINDOW,
    max: e.RATE_LIMIT_MAX,
    devMax: e.RATE_LIMIT_DEV_MAX,
    authWindowMinutes: e.AUTH_RATE_LIMIT_WINDOW,
    authMax: e.AUTH_RATE_LIMIT_MAX,
});

/** The rate limit settings as the environment holds them right now (the developer panel's keys are laid over it). Null if unreadable. */
export const rateLimitFrom = (source = process.env) => {
    const parsed = schema.pick({ RATE_LIMIT_ENABLED: true, RATE_LIMIT_WINDOW: true, RATE_LIMIT_MAX: true, RATE_LIMIT_DEV_MAX: true, AUTH_RATE_LIMIT_WINDOW: true, AUTH_RATE_LIMIT_MAX: true }).safeParse(source);
    return parsed.success ? rateLimitShape(parsed.data) : null;
};

/**
 * Validates an env source and returns the typed config. Throws one error naming every
 * problem, so a misconfigured deploy fails at boot with the whole list instead of on
 * the first request that happens to need the missing value.
 *
 * Pure: takes the source as an argument so tests do not have to touch process.env.
 */
export const parseEnv = (source = process.env) => {
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
        const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
        throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
    }
    const e = parsed.data;
    const isProd = e.NODE_ENV === 'production';

    const accessSecret = e.JWT_ACCESS_SECRET || e.JWT_SECRET;
    const problems = [];
    if (isProd && !e.MONGODB_URI) problems.push('MONGODB_URI is required in production');
    // The old backend invented a random secret at boot when none was set, which silently
    // logged every user out on each restart and made two instances reject each other's
    // tokens. A missing or weak secret is a deploy error here, not a runtime surprise.
    if (isProd && e.MOCK_PAYMENT_GATEWAY) problems.push('MOCK_PAYMENT_GATEWAY must not be enabled in production');
    if (isProd && e.OTP_FIXED_CODE) problems.push('OTP_FIXED_CODE must not be set in production');
    if (isProd && String(source.DISABLE_AUTH_LIMITS).toLowerCase() === 'true') problems.push('DISABLE_AUTH_LIMITS must not be enabled in production');
    if (isProd && !accessSecret) problems.push('JWT_ACCESS_SECRET is required in production');
    if (isProd && !e.JWT_REFRESH_SECRET) problems.push('JWT_REFRESH_SECRET is required in production');
    if (isProd && accessSecret && accessSecret.length < 32) problems.push('JWT_ACCESS_SECRET must be at least 32 characters');
    if (isProd && e.JWT_REFRESH_SECRET && e.JWT_REFRESH_SECRET.length < 32) problems.push('JWT_REFRESH_SECRET must be at least 32 characters');
    if (e.REDIS_ENABLED && !redisUrlFrom(e)) problems.push('REDIS_ENABLED=true needs REDIS_URL or REDIS_HOST');
    if (isProd && e.CORS_ALLOWED_ORIGINS.includes('*')) {
        problems.push('CORS_ALLOWED_ORIGINS must not contain * in production (credentials are enabled)');
    }
    if (problems.length) {
        throw new Error(`Invalid environment configuration:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    }

    return Object.freeze({
        nodeEnv: e.NODE_ENV,
        isProd,
        isTest: e.NODE_ENV === 'test',
        port: e.PORT,
        logLevel: e.LOG_LEVEL,
        shutdownTimeoutMs: e.SHUTDOWN_TIMEOUT_MS,
        mongo: Object.freeze({
            uri: e.MONGODB_URI || DEV_MONGODB_URI,
            dbName: e.MONGODB_DB_NAME,
            dnsServers: e.MONGODB_DNS_SERVERS,
            serverSelectionTimeoutMs: e.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
            connectTimeoutMs: e.MONGODB_CONNECT_TIMEOUT_MS,
        }),
        redis: Object.freeze({ enabled: e.REDIS_ENABLED, url: redisUrlFrom(e) }),
        auth: Object.freeze({
            // Outside production a fixed dev secret keeps tokens valid across restarts.
            accessSecret: accessSecret || 'dev-only-access-secret-not-for-production',
            accessExpiresIn: e.JWT_ACCESS_EXPIRES,
            refreshSecret: e.JWT_REFRESH_SECRET || 'dev-only-refresh-secret-not-for-production',
            refreshExpiresIn: e.JWT_REFRESH_EXPIRES,
        }),
        rateLimit: Object.freeze({
            ...rateLimitShape(e),
        }),
        cors: Object.freeze({
            origins: e.CORS_ALLOWED_ORIGINS,
            hostSuffixes: e.CORS_ALLOWED_HOST_SUFFIXES,
        }),
        http: Object.freeze({
            jsonLimit: e.REQUEST_JSON_LIMIT,
            urlencodedLimit: e.REQUEST_URLENCODED_LIMIT,
        }),
        payments: Object.freeze({ mockGateway: !isProd && e.MOCK_PAYMENT_GATEWAY }),
        razorpay: Object.freeze({
            keyId: source.RAZORPAY_KEY_ID || '',
            keySecret: source.RAZORPAY_KEY_SECRET || '',
            webhookSecret: source.RAZORPAY_WEBHOOK_SECRET || '',
        }),
        otp: Object.freeze({ fixedCode: isProd ? undefined : e.OTP_FIXED_CODE || (source.NODE_ENV === 'development' ? DEV_OTP_CODE : undefined), relaxedLimits: e.NODE_ENV === 'development' && e.DISABLE_AUTH_LIMITS }),
        upload: Object.freeze({
            root: uploadRootFrom(source),
            maxMb: e.MAX_UPLOAD_MB,
            maxFiles: e.MAX_UPLOAD_FILES,
            publicBaseUrl: e.UPLOAD_PUBLIC_BASE_URL.replace(/\/$/, ''),
        }),
    });
};

export const config = parseEnv();
