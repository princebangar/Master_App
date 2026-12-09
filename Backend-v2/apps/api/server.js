import http from 'node:http';
import { config, parseEnv, rateLimitFrom } from '../../src/platform/config/env.js';
import { envSettings } from '../../src/core/envSettings/store.js';
import { logger } from '../../src/platform/logger/logger.js';
import { connectMongo, disconnectMongo } from '../../src/platform/db/mongo.js';
import { connectRedis, closeRedis, getRedis } from '../../src/platform/redis/redis.js';
import { createScheduler } from '../../src/platform/jobs/scheduler.js';
import { modules } from '../../src/registry.js';
import { fileStorage } from '../../src/core/files/storage.js';
import { syncSeedAssets } from '../../src/core/files/seedAssets.js';
import { createApp } from './app.js';
import { startRealtime } from './realtime.js';

/**
 * Boot order: database, redis, app, modules' onStart, listen, jobs.
 * A database that is unreachable at boot is fatal: mongoose only reconnects after a first
 * successful connection, so a process kept "alive" without one would never recover.
 */
const main = async () => {
    // pictures that came with the code (seed-assets) are put into the upload folder where they are missing; a failure here never stops the API
    try {
        const copied = await syncSeedAssets({ uploadsRoot: fileStorage.root });
        if (copied) logger.info(`seed-assets: ${copied} picture(s) copied into the upload folder`);
    } catch (err) {
        logger.error(`seed-assets copy failed: ${err.message}`);
    }
    await connectMongo();
    await connectRedis();

    // Keys saved in the developer panel are laid over the environment before the app is built (rate limits are read here).
    await envSettings();
    let runtime = config;
    try { runtime = parseEnv(); } catch (err) { logger.error(`developer panel settings ignored at boot: ${err.message}`); }

    // Rate limit settings saved in the developer panel apply without a restart (except the window lengths).
    const liveRateLimit = () => { envSettings(); return rateLimitFrom(process.env); };

    const app = createApp({ modules, config: runtime, liveRateLimit });
    const { registry } = app.locals;
    const server = http.createServer(app);
    // Node closes an idle connection after 5 s by default, but phones (OkHttp) keep and reuse theirs for minutes: the first request after
    // a pause then hits a dead socket and fails as "No internet" (a POST is not retried). Stay above the usual proxy / client idle time.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    const scheduler = createScheduler();
    const ctx = { config, logger, server };

    for (const mod of modules) await mod.onStart?.(ctx);

    // Socket.IO on the same HTTP server: same tokens, same origins, redis adapter when Redis is on.
    const realtime = await startRealtime({ server, config, auth: app.locals.auth, modules, redis: getRedis() });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, resolve);
    });
    logger.info(`API listening on :${config.port} (${config.nodeEnv}), modules: ${modules.map((m) => m.name).join(', ')}`);

    scheduler.start(registry.jobs);

    let shuttingDown = false;
    const shutdown = async (reason, exitCode = 0) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info(`shutting down (${reason})`);

        const force = setTimeout(() => {
            logger.error('shutdown timed out, forcing exit');
            process.exit(1);
        }, config.shutdownTimeoutMs);
        force.unref();

        try {
            await realtime.close(); // tell sockets to reconnect elsewhere, flush pending events, close the socket engine
            // Stop taking new connections, drop idle keep-alives so close() can finish.
            const closed = new Promise((resolve) => server.close(resolve));
            server.closeIdleConnections?.();
            await scheduler.stop();
            await closed;
            for (const mod of [...modules].reverse()) await mod.onStop?.(ctx);
            await closeRedis();
            await disconnectMongo();
            process.exit(exitCode);
        } catch (err) {
            logger.error(`shutdown error: ${err.message}`);
            process.exit(1);
        }
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('unhandledRejection', (err) => {
        logger.error(`unhandledRejection: ${err?.message ?? err}`, { stack: err?.stack });
    });
    process.on('uncaughtException', (err) => {
        logger.error(`uncaughtException: ${err.message}`, { stack: err.stack });
        shutdown('uncaughtException', 1);
    });
};

main().catch((err) => {
    logger.error(`failed to start: ${err.message}`, { stack: err.stack });
    process.exit(1);
});
