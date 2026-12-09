import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as ioc } from 'socket.io-client';
import { createSocketServer, DEFAULT_LIMITS } from '../realtime/socketServer.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
const WAIT = 3000;

let cleanup = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

/** A server with a fake sign-in: token "user:<id>" -> { role: USER, userId: id }; anything else is refused. */
const start = async (opts = {}) => {
    const server = http.createServer();
    const rt = await createSocketServer({
        server, log: quiet,
        authenticate: async (h) => {
            const t = String(h.auth?.token || '');
            if (!t.startsWith('user:')) throw Object.assign(new Error('nope'), { statusCode: 401 });
            return { role: 'USER', userId: t.slice(5) };
        },
        roomsFor: (id) => [`user:${id.userId}`],
        onConnection: (socket) => { socket.on('ping-me', (x, ack) => ack?.({ got: x })); socket.on('echo', () => { socket.data.echoed = (socket.data.echoed || 0) + 1; }); },
        ...opts,
    });
    await new Promise((r) => server.listen(0, r));
    const url = `http://127.0.0.1:${server.address().port}`;
    cleanup.push(async () => { await rt.close(); });
    return { server, rt, url };
};
const client = (url, token, o = {}) => {
    const s = ioc(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true, ...o });
    s.log = []; s.onAny((ev, p) => s.log.push({ ev, p }));
    cleanup.push(() => { s.close(); });
    return s;
};
const ready = (s) => new Promise((resolve, reject) => {
    s.once('realtime-ready', resolve); s.once('connect_error', reject);
    setTimeout(() => reject(new Error('timeout')), WAIT);
});
const refused = (s) => new Promise((resolve, reject) => { s.once('connect_error', resolve); s.once('realtime-ready', () => reject(new Error('connected'))); setTimeout(() => reject(new Error('timeout')), WAIT); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('socket server', () => {
    test('Redis disabled (no client passed): the in-process adapter; everything below works with it', async () => {
        const { rt } = await start();
        assert.equal(rt.adapterMode, 'memory');
    });

    test('Redis enabled: the redis adapter is installed on two duplicated clients, and they are closed on shutdown', async () => {
        const made = [];
        const mkClient = () => ({ connected: false, quit: async function () { this.quit.called = true; }, connect: async function () { this.connected = true; }, on() {}, duplicate() { const c = mkClient(); made.push(c); return c; } });
        const installed = [];
        // Socket.IO builds the adapter itself; the factory only has to return an adapter class, like the real one does.
        const real = await import('socket.io-adapter');
        const adapterFactory = (pub, sub) => { installed.push([pub, sub]); return real.Adapter; };
        const base = mkClient();
        const { rt } = await start({ redis: base, createAdapterFn: adapterFactory });
        assert.equal(rt.adapterMode, 'redis');
        assert.equal(installed.length, 1);
        assert.equal(made.length, 2);
        assert.ok(made.every((c) => c.connected));
        await rt.close();
        assert.ok(made.every((c) => c.quit.called), 'duplicated clients are closed');
    });

    test('refuses a missing or bad token with a coded error, accepts a good one and puts it in its rooms', async () => {
        const { url } = await start();
        const e = await refused(client(url, undefined, { auth: {} }));
        assert.equal(e.message, 'unauthorized');
        assert.equal(e.data.code, 'UNAUTHORIZED');
        assert.equal((await refused(client(url, 'garbage'))).message, 'unauthorized');
        const ok = client(url, 'user:42');
        assert.deepEqual((await ready(ok)).rooms, ['user:42']);
    });

    test('a handler error status maps to forbidden / unavailable without leaking the reason', async () => {
        const { url } = await start({ authenticate: async () => { throw Object.assign(new Error('secret reason'), { statusCode: 403 }); } });
        const e = await refused(client(url, 'x'));
        assert.equal(e.message, 'forbidden');
        const { url: url2 } = await start({ authenticate: async () => { throw Object.assign(new Error('db down'), { statusCode: 503 }); } });
        assert.equal((await refused(client(url2, 'x'))).message, 'unavailable');
    });

    test('Origin: the same allow-list as HTTP; a refused browser origin cannot connect, no Origin (mobile) can', async () => {
        const { url } = await start({ originAllowed: (o) => !o || o === 'https://app.example' });
        const bad = ioc(url, { auth: { token: 'user:1' }, transports: ['polling'], reconnection: false, forceNew: true, extraHeaders: { origin: 'https://evil.example' } });
        cleanup.push(() => bad.close());
        await new Promise((resolve) => { bad.once('connect_error', resolve); bad.once('connect', () => resolve('connected')); });
        assert.equal(bad.connected, false);
        const good = client(url, 'user:1', { transports: ['polling'], extraHeaders: { origin: 'https://app.example' } });
        await ready(good);
        await ready(client(url, 'user:2'));
    });

    test('connection attempts per IP are limited (a failed attempt counts)', async () => {
        const { url } = await start({ limits: { connectsPerWindow: 3 } });
        for (let i = 0; i < 3; i += 1) await refused(client(url, 'bad'));
        const e = await refused(client(url, 'user:1'));
        assert.equal(e.data.code, 'RATE_LIMITED');
        assert.equal(e.data.status, 429);
    });

    test('the window slides: once it passes the IP may connect again', async () => {
        let t = 1_000_000;
        const { url } = await start({ limits: { connectsPerWindow: 1, connectWindowMs: 1000 }, now: () => t });
        await ready(client(url, 'user:1'));
        assert.equal((await refused(client(url, 'user:2'))).data.code, 'RATE_LIMITED');
        t += 1500;
        await ready(client(url, 'user:3'));
    });

    test('a cap on open sockets per account; closing one frees a slot', async () => {
        const { url } = await start({ limits: { maxSocketsPerAccount: 2 } });
        const a = client(url, 'user:9'); const b = client(url, 'user:9');
        await Promise.all([ready(a), ready(b)]); // listen on both at once: b may be ready before a
        assert.equal((await refused(client(url, 'user:9'))).data.code, 'TOO_MANY_CONNECTIONS');
        await ready(client(url, 'user:10'));
        a.close();
        await sleep(150);
        await ready(client(url, 'user:9'));
    });

    test('a flood of events is dropped and told so; handlers do not see the excess', async () => {
        const { url, rt } = await start({ limits: { eventsPerWindow: 5, eventWindowMs: 5000, violationsBeforeDisconnect: 1000 } });
        const s = client(url, 'user:1');
        await ready(s);
        for (let i = 0; i < 20; i += 1) s.emit('echo');
        await sleep(300);
        const server = [...rt.io.sockets.sockets.values()][0];
        assert.equal(server.data.echoed, 5);
        assert.ok(s.log.some((x) => x.ev === 'rate_limited'));
        assert.equal(s.connected, true, 'a short flood is dropped, not punished');
    });

    test('a persistent flooder is disconnected', async () => {
        const { url } = await start({ limits: { eventsPerWindow: 2, eventWindowMs: 5000, violationsBeforeDisconnect: 3 } });
        const s = client(url, 'user:1');
        await ready(s);
        for (let i = 0; i < 30; i += 1) s.emit('echo');
        await new Promise((resolve) => { if (!s.connected) resolve(); s.once('disconnect', resolve); setTimeout(resolve, WAIT); });
        assert.equal(s.connected, false);
    });

    test('an oversize event is rejected before any handler sees it; a normal one still works', async () => {
        const { url } = await start({ limits: { maxEventBytes: 200 } });
        const s = client(url, 'user:1');
        await ready(s);
        const big = await Promise.race([new Promise((resolve) => s.emit('ping-me', 'x'.repeat(5000), resolve)), sleep(400).then(() => 'dropped')]);
        assert.equal(big, 'dropped');
        assert.ok(s.log.some((x) => x.ev === 'realtime_error' && x.p.code === 'PAYLOAD_TOO_LARGE'));
        const small = await new Promise((resolve) => s.emit('ping-me', 'hi', resolve));
        assert.deepEqual(small, { got: 'hi' });
    });

    test('binary attachments are refused', async () => {
        const { url } = await start();
        const s = client(url, 'user:1');
        await ready(s);
        const r = await Promise.race([new Promise((resolve) => s.emit('ping-me', Buffer.from('abc'), resolve)), sleep(400).then(() => 'dropped')]);
        assert.equal(r, 'dropped');
    });

    test('a packet over the transport limit closes the connection (maxHttpBufferSize)', async () => {
        const { url } = await start({ limits: { maxPayloadBytes: 1024, maxEventBytes: 10_000_000 } });
        const s = client(url, 'user:1');
        await ready(s);
        s.emit('ping-me', 'y'.repeat(5000));
        await new Promise((resolve) => { s.once('disconnect', resolve); setTimeout(resolve, WAIT); });
        assert.equal(s.connected, false);
    });

    test('emit() reaches a socket in several named rooms exactly once, and skips empty lists', async () => {
        const { url, rt } = await start({ roomsFor: (id) => [`user:${id.userId}`, 'role:USER'] });
        const a = client(url, 'user:1'); const b = client(url, 'user:2');
        await Promise.all([ready(a), ready(b)]); // listen on both at once: b may be ready before a
        rt.emit(['user:1', 'role:USER', 'user:1'], 'hello', { n: 1 });
        rt.emit([], 'never', {}); rt.emit(undefined, 'never', {});
        rt.emit(['user:2'], 'only-b', {});
        await sleep(200);
        assert.equal(a.log.filter((x) => x.ev === 'hello').length, 1);
        assert.equal(b.log.filter((x) => x.ev === 'hello').length, 1);
        assert.equal(a.log.filter((x) => x.ev === 'only-b').length, 0);
        assert.equal(a.log.filter((x) => x.ev === 'never').length, 0);
    });

    test('graceful shutdown: connected sockets are told, disconnected, and the port stops accepting', async () => {
        const { url, rt, server } = await start();
        const s = client(url, 'user:1');
        await ready(s);
        const gone = new Promise((resolve) => s.once('disconnect', resolve));
        await rt.close();
        await gone;
        assert.ok(s.log.some((x) => x.ev === 'server_shutting_down'));
        assert.equal(server.listening, false, 'the HTTP server was closed with the sockets');
        await rt.close(); // closing twice is harmless
        const late = client(url, 'user:1');
        await assert.rejects(ready(late));
    });

    test('a throwing connection handler cannot take the server down', async () => {
        const { url } = await start({ onConnection: () => { throw new Error('handler bug'); } });
        const s = client(url, 'user:1');
        await ready(s);
        assert.ok(s.connected);
    });

    test('defaults are sane', () => {
        assert.ok(DEFAULT_LIMITS.maxPayloadBytes <= 64 * 1024);
        assert.ok(DEFAULT_LIMITS.eventsPerWindow > 10);
        assert.ok(DEFAULT_LIMITS.pingTimeoutMs < 60_000);
    });
});
