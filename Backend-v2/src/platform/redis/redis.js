import { createClient } from 'redis';
import { config } from '../config/env.js';
import { logger } from '../logger/logger.js';

let client = null;

/**
 * Connects when REDIS_ENABLED is true. Returns null (and the app runs degraded) if
 * Redis is off or unreachable: Redis backs rate limits, cache and socket fan-out, none
 * of which should stop the API from serving.
 */
export const connectRedis = async () => {
    if (!config.redis.enabled) {
        logger.info('Redis disabled (REDIS_ENABLED is not true)');
        return null;
    }
    try {
        client = createClient({ url: config.redis.url });
        client.on('error', (err) => logger.error(`Redis error: ${err.message}`));
        client.on('end', () => logger.warn('Redis connection closed'));
        await client.connect();
        logger.info('Redis connected');
        return client;
    } catch (err) {
        logger.error(`Redis connection failed: ${err.message}`);
        client = null;
        return null;
    }
};

export const getRedis = () => client;

export const closeRedis = async () => {
    if (!client) return;
    const c = client;
    client = null;
    try {
        await c.quit();
    } catch {
        c.disconnect();
    }
    logger.info('Redis connection closed');
};
