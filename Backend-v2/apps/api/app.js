import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { config as defaultConfig } from '../../src/platform/config/env.js';
import { requestContext } from '../../src/platform/http/requestContext.js';
import { createOriginCheck } from '../../src/platform/http/cors.js';
import { createSanitizer } from '../../src/platform/http/sanitize.js';
import { createPathAliases } from '../../src/platform/http/pathAliases.js';
import { createErrorHandler, notFoundHandler } from '../../src/platform/errors/errorHandler.js';
import { healthCheck as defaultHealthCheck } from '../../src/platform/health/health.js';
import { buildRegistry, mergeAccountResolvers } from '../../src/platform/modules/registry.js';
import { createAuth } from '../../src/core/auth/guards.js';
import { verifyAccessToken } from '../../src/core/auth/token.js';
import { createRateLimiters } from '../../src/platform/http/rateLimit.js';
import { getRedis } from '../../src/platform/redis/redis.js';
import { createFeatureGate } from '../../src/core/settings/featureFlags.js';

/**
 * Builds the Express app. A factory, not a singleton, so tests can build one with fake
 * modules and no database.
 *
 *   modules     manifests from defineModule()
 *   apiGuards   extra middleware applied to every /api request before the modules
 *   rateLimit   true (default) puts the general rate limiter on every /api request and hands the
 *               specific limiters (sensitive actions, auth, realtime...) to the modules' mounts
 *   beforeApi   (app) => void, for what is not a module yet: static uploads, signed files
 *   featureGate middleware that answers 404 for a module switched off in the feature flags (null = none)
 */
export const createApp = ({
    modules = [],
    config = defaultConfig,
    healthCheck = defaultHealthCheck,
    apiGuards = [],
    rateLimit = true,
    beforeApi = null,
    featureGate = createFeatureGate(),
    liveRateLimit,
} = {}) => {
    // One auth instance for the whole app. The modules say how their accounts are looked up;
    // the instance is handed to any module whose mounts need a guard.
    const auth = createAuth({ config, resolvers: mergeAccountResolvers(modules) });
    const passThrough = (_req, _res, next) => next();
    const limiters = rateLimit
        ? createRateLimiters({ config, getRedis, verifyToken: (t) => verifyAccessToken(t, config), live: liveRateLimit })
        : Object.fromEntries(['apiRateLimiter', 'webhookRateLimiter', 'authRateLimiter', 'moneyRateLimiter', 'sensitiveActionRateLimiter', 'realtimeRateLimiter', 'registrationRateLimiter'].map((k) => [k, passThrough]));
    const registry = buildRegistry(modules, { auth, config, limiters });
    const app = express();

    app.disable('x-powered-by');
    app.set('trust proxy', 1);

    app.use(requestContext());

    // Probes sit before every other middleware: no CORS, no rate limit, no body parsing.
    app.get('/health', async (_req, res) => {
        try {
            const data = await healthCheck();
            // DEGRADED stays 200 (keep serving, alert); only DOWN is non-2xx, which is
            // what a deploy gate polls for.
            res.status(data.status === 'DOWN' ? 503 : 200).json(data);
        } catch {
            res.status(503).json({ status: 'DOWN', error: 'Health check failed' });
        }
    });
    app.get('/ready', (_req, res) => res.status(200).json({ status: 'ready' }));

    app.use(helmet({
        contentSecurityPolicy: { directives: { defaultSrc: ["'self'"] } },
        hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }));

    // JSON menus, dish feeds and lists shrink to a fifth over the phone's mobile data; streams (server-sent events) are left alone
    app.use(compression({ threshold: 1024, filter: (req, res) => !/event-stream/.test(String(res.getHeader('Content-Type') || '')) && compression.filter(req, res) }));

    const originAllowed = createOriginCheck({ ...config.cors, isProd: config.isProd });
    // exposedHeaders: a browser on another origin (the panel in development) may only read these response headers if listed.
    app.use(cors({ origin: (origin, cb) => cb(null, originAllowed(origin)), credentials: true, exposedHeaders: ['X-Export-Truncated', 'Content-Disposition'] }));

    // Webhooks verify a signature over the exact bytes, so their routes keep the raw body.
    const needsRawBody = (url) => registry.rawBodyPaths.some((p) => (p instanceof RegExp ? p.test(url) : url.includes(p)));
    app.use(express.json({
        limit: config.http.jsonLimit,
        verify: (req, _res, buf) => {
            if (needsRawBody(req.originalUrl || '')) req.rawBody = buf;
        },
    }));
    app.use(express.urlencoded({ extended: true, limit: config.http.urlencodedLimit }));

    app.use(createSanitizer({
        stripNullPrefixes: registry.stripNullPrefixes,
        xssExempt: registry.xssExempt,
    }));

    if (beforeApi) beforeApi(app);

    const api = express.Router();
    api.use(limiters.apiRateLimiter);
    for (const guard of apiGuards) api.use(guard);
    if (registry.pathAliases.length) api.use(createPathAliases(registry.pathAliases));
    // A module switched off in Master > Feature flags is gone: its routes answer 404 (after the aliases, so it sees the real path).
    if (featureGate) api.use(featureGate);
    for (const mount of registry.mounts) api.use(mount.path, ...mount.handlers);
    app.use('/api', api);

    app.use(notFoundHandler);
    app.use(createErrorHandler(config));

    app.locals.registry = registry;
    app.locals.auth = auth;
    app.locals.limiters = limiters;
    return app;
};
