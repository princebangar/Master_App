import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { logger } from '../logger/logger.js';
import { config } from '../config/env.js';

/**
 * Socket.IO on the API's own HTTP server (same port, path /socket.io/, default namespace: that is what the shipped apps use).
 * Generic: it knows nothing of orders or riders. The caller supplies
 *
 *   authenticate(handshake) -> identity   throws to refuse the connection
 *   roomsFor(identity)             -> [room]     the rooms a verified identity is put in
 *   originAllowed(origin)          -> boolean    the HTTP API's own CORS rule, applied to websockets too
 *   onConnection(socket, identity)               registers the vertical's event handlers
 *
 * Protections: token on connect (auth.token / ?token= / Authorization), Origin check, a connection-attempt limit per IP,
 * a cap on sockets per account, a per-socket event rate limit (a flood is dropped, a persistent flooder is disconnected),
 * a byte limit on every packet (maxHttpBufferSize) and on the JSON of each event, and no binary attachments.
 *
 * With Redis (a client is passed) the redis adapter fans events out across API instances; without it the default
 * in-process adapter is used, which is complete for a single instance.
 */
export const DEFAULT_LIMITS = Object.freeze({
    maxPayloadBytes: 16 * 1024, // per packet, enforced by the transport (maxHttpBufferSize)
    maxEventBytes: 8 * 1024, // JSON size of one event's arguments
    eventsPerWindow: 60, // per socket
    eventWindowMs: 10_000,
    violationsBeforeDisconnect: 5,
    connectsPerWindow: 300, // per IP (carrier NAT puts many phones behind one address)
    connectWindowMs: 60_000,
    maxSocketsPerAccount: 20,
    pingIntervalMs: 25_000,
    pingTimeoutMs: 20_000,
});

const refuse = (message, code, status = 401) => Object.assign(new Error(message), { data: { code, status } });

/** Sliding-window counter per key. Entries expire on their own so the map cannot grow without bound. */
const createWindowCounter = ({ windowMs, now }) => {
    const hits = new Map();
    let lastSweep = now();
    return (key) => {
        const t = now();
        if (t - lastSweep > windowMs) {
            for (const [k, arr] of hits) if (!arr.length || t - arr[arr.length - 1] > windowMs) hits.delete(k);
            lastSweep = t;
        }
        const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
        arr.push(t);
        hits.set(key, arr);
        return arr.length;
    };
};

const jsonSize = (args) => {
    try { return Buffer.byteLength(JSON.stringify(args) ?? ''); } catch { return Infinity; }
};
const hasBinary = (v, depth = 0) => {
    if (Buffer.isBuffer(v) || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return true;
    if (depth > 4 || !v || typeof v !== 'object') return false;
    return Object.values(v).some((x) => hasBinary(x, depth + 1));
};

export const createSocketServer = async ({
    server, authenticate, roomsFor, originAllowed = () => true, onConnection = () => {}, redis = null,
    limits = {}, trustProxy = false, now = Date.now, log = logger, createAdapterFn = createAdapter,
} = {}) => {
    const L = { ...DEFAULT_LIMITS, ...limits };
    const io = new Server(server, {
        path: '/socket.io/',
        serveClient: false,
        maxHttpBufferSize: L.maxPayloadBytes,
        pingInterval: L.pingIntervalMs,
        pingTimeout: L.pingTimeoutMs,
        connectTimeout: 20_000,
        transports: ['polling', 'websocket'],
        // Browsers' CORS preflight, and the Origin of the websocket upgrade (which CORS does not cover).
        cors: { origin: (origin, cb) => cb(null, originAllowed(origin)), credentials: true },
        allowRequest: (req, cb) => cb(null, originAllowed(req.headers.origin)),
    });

    // ---- redis adapter, only when Redis is on
    const extraClients = [];
    let adapterMode = 'memory';
    if (redis) {
        const pub = redis.duplicate();
        const sub = redis.duplicate();
        pub.on?.('error', (e) => log.error(`socket redis pub error: ${e.message}`));
        sub.on?.('error', (e) => log.error(`socket redis sub error: ${e.message}`));
        await Promise.all([pub.connect(), sub.connect()]);
        extraClients.push(pub, sub);
        io.adapter(createAdapterFn(pub, sub));
        adapterMode = 'redis';
    }

    const connectHits = createWindowCounter({ windowMs: L.connectWindowMs, now });
    const perAccount = new Map();
    const clientIp = (handshake) => {
        if (trustProxy) {
            const xff = String(handshake.headers?.['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
            if (xff.length) return xff[xff.length - 1];
        }
        return handshake.address || 'unknown';
    };

    io.use(async (socket, next) => {
        try {
            if (!config.otp?.relaxedLimits && connectHits(clientIp(socket.handshake)) > L.connectsPerWindow) return next(refuse('Too many connection attempts', 'RATE_LIMITED', 429));
            const identity = await authenticate(socket.handshake);
            const key = `${identity.role}:${identity.userId}`;
            if ((perAccount.get(key) || 0) >= L.maxSocketsPerAccount) return next(refuse('Too many open connections for this account', 'TOO_MANY_CONNECTIONS', 429));
            socket.data.identity = identity;
            socket.data.accountKey = key;
            return next();
        } catch (err) {
            const status = err?.statusCode || err?.status || 401;
            return next(refuse(status === 403 ? 'forbidden' : status === 503 ? 'unavailable' : 'unauthorized', status === 403 ? 'FORBIDDEN' : status === 503 ? 'UNAVAILABLE' : 'UNAUTHORIZED', status));
        }
    });

    io.on('connection', (socket) => {
        const identity = socket.data.identity;
        perAccount.set(socket.data.accountKey, (perAccount.get(socket.data.accountKey) || 0) + 1);
        const joined = roomsFor(identity);
        joined.forEach((r) => socket.join(r));

        // Incoming-packet guard: size, binary, rate. A dropped packet is never delivered to a handler.
        const eventHits = createWindowCounter({ windowMs: L.eventWindowMs, now });
        let violations = 0;
        socket.use(([event, ...args], next) => {
            if (jsonSize(args) > L.maxEventBytes || hasBinary(args)) {
                socket.emit('realtime_error', { code: 'PAYLOAD_TOO_LARGE', event });
                return undefined;
            }
            if (eventHits('events') > L.eventsPerWindow) {
                violations += 1;
                socket.emit('rate_limited', { event, retryAfterMs: L.eventWindowMs });
                if (violations >= L.violationsBeforeDisconnect) socket.disconnect(true);
                return undefined;
            }
            return next();
        });

        socket.on('disconnect', () => {
            const n = (perAccount.get(socket.data.accountKey) || 1) - 1;
            if (n <= 0) perAccount.delete(socket.data.accountKey); else perAccount.set(socket.data.accountKey, n);
        });
        socket.on('error', (err) => log.warn(`socket error: ${err?.message ?? err}`));

        try { onConnection(socket, identity); } catch (err) { log.error(`socket onConnection failed: ${err.message}`); }
        socket.emit('realtime-ready', { role: identity.role, rooms: joined });
    });

    /** Emit once to everyone in any of `roomList` (a socket in several of them still gets a single copy). */
    const emit = (roomList, event, payload) => {
        const list = [...new Set((roomList || []).filter(Boolean))];
        if (!list.length) return;
        let op = io;
        for (const r of list) op = op.to(r);
        op.emit(event, payload);
    };

    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        try { io.emit('server_shutting_down', { reconnectInMs: 3000 }); } catch { /* nothing connected */ }
        io.disconnectSockets(true);
        // Closes the engine and the underlying HTTP server; an "already closed" answer from the HTTP server is fine.
        await new Promise((resolve) => { io.close(() => resolve()); });
        for (const c of extraClients) { try { await c.quit(); } catch { try { c.disconnect(); } catch { /* gone */ } } }
    };

    log.info(`realtime: Socket.IO ready (adapter: ${adapterMode})`);
    return { io, emit, close, adapterMode, get connectionCount() { return io.engine?.clientsCount ?? 0; } };
};
