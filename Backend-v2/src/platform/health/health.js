import { config } from '../config/env.js';
import { isMongoUp } from '../db/mongo.js';
import { getRedis } from '../redis/redis.js';

const withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/**
 * UP       everything configured is answering
 * DEGRADED MongoDB is up but Redis (rate limits, cache, socket fan-out) is not. Keep
 *          serving, alert, do not fail a deploy.
 * DOWN     no MongoDB, nothing meaningful can be served. Deploy gates poll for this.
 *
 * Redis is pinged with a timeout so a hung connection cannot hang the health probe,
 * which would get a healthy instance pulled by the load balancer.
 */
export const healthCheck = async () => {
    const mongo = isMongoUp();

    let redis = 'disabled';
    if (config.redis.enabled) {
        const c = getRedis();
        redis = 'unavailable';
        if (c) {
            try {
                await withTimeout(c.ping(), 1500);
                redis = 'ok';
            } catch { /* stays unavailable */ }
        }
    }

    const status = !mongo ? 'DOWN' : (config.redis.enabled && redis !== 'ok' ? 'DEGRADED' : 'UP');
    return { status, mongo: mongo ? 'connected' : 'disconnected', redis };
};
