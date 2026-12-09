import { logger } from '../../src/platform/logger/logger.js';
import { createOriginCheck } from '../../src/platform/http/cors.js';
import { createSocketServer } from '../../src/platform/realtime/socketServer.js';
import { createSocketAuthenticator } from '../../src/core/realtime/socketAuth.js';
import { roomsForIdentity } from '../../src/core/realtime/socketAuth.js';
import { createSocketDispatcher } from '../../src/core/realtime/dispatcher.js';
import { events } from '../../src/core/realtime/events.js';

const intEnv = (name, env) => { const n = Number(env[name]); return Number.isFinite(n) && n > 0 ? n : undefined; };

/** Limits that can be tuned per deployment without a code change; anything unset keeps the default. */
export const limitsFromEnv = (env = process.env) => Object.fromEntries(Object.entries({
    maxPayloadBytes: intEnv('SOCKET_MAX_PAYLOAD_BYTES', env), maxEventBytes: intEnv('SOCKET_MAX_EVENT_BYTES', env),
    eventsPerWindow: intEnv('SOCKET_EVENTS_PER_WINDOW', env), eventWindowMs: intEnv('SOCKET_EVENT_WINDOW_MS', env),
    connectsPerWindow: intEnv('SOCKET_CONNECTS_PER_MINUTE_PER_IP', env), maxSocketsPerAccount: intEnv('SOCKET_MAX_PER_ACCOUNT', env),
}).filter(([, v]) => v !== undefined));

/**
 * Attaches Socket.IO to the API's HTTP server and connects it to the rest of the system:
 *   sign-in   the same access tokens and account checks as the HTTP API (auth.checkAccount)
 *   origins   the same CORS rule as the HTTP API
 *   redis     the redis adapter when Redis is enabled and connected, the in-process adapter otherwise
 *   events    the domain event bus -> socket events (core/realtime/dispatcher.js)
 *   modules   each module's `attachSockets(rt)` registers its own handlers
 * Returns { rt, close } ; close() stops the dispatcher, the module hooks and the sockets.
 */
export const startRealtime = async ({ server, config, auth, modules = [], redis = null, bus = events, env = process.env, log = logger, createServer = createSocketServer } = {}) => {
    const connectionHandlers = [];
    const cleanups = [];
    const rt = await createServer({
        server,
        authenticate: createSocketAuthenticator({ config, checkAccount: auth.checkAccount }),
        roomsFor: roomsForIdentity,
        originAllowed: createOriginCheck({ ...config.cors, isProd: config.isProd }),
        onConnection: (socket, identity) => { for (const h of connectionHandlers) h(socket, identity); },
        redis: config.redis?.enabled ? redis : null,
        limits: limitsFromEnv(env),
        trustProxy: true, // the API runs behind one proxy (app.set('trust proxy', 1))
        log,
    });

    const dispatcher = createSocketDispatcher({ bus, emit: rt.emit });
    const hookContext = { io: rt.io, emit: rt.emit, bus, onConnection: (fn) => connectionHandlers.push(fn) };
    for (const mod of modules) {
        if (typeof mod.attachSockets !== 'function') continue;
        const cleanup = mod.attachSockets(hookContext);
        if (typeof cleanup === 'function') cleanups.push(cleanup);
    }

    return {
        rt,
        async close() {
            dispatcher.stop();
            cleanups.forEach((c) => { try { c(); } catch { /* already gone */ } });
            await bus.idle(); // let the events already published reach their sockets before they are closed
            await rt.close();
        },
    };
};
