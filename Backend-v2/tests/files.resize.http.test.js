import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { createFilesModule } from '../src/core/files/files.module.js';
import { createFileStorage } from '../src/core/files/storage.js';

/** GET /files/public/...?w=<px> : a smaller copy for the phone, the original untouched, bad widths ignored. */
describe('public files: ?w= gives a smaller copy', () => {
    let dir; let server; let base; let key;
    before(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'resize-'));
        const storage = createFileStorage({ root: dir, publicBaseUrl: 'http://x' });
        const big = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: '#e53935' } }).jpeg().toBuffer();
        key = (await storage.put({ buffer: big, folder: 'platform/customer-app', hd: true })).key;
        const mod = createFilesModule({ storage });
        const mounts = mod.mounts({ auth: { authenticate: (_q, _r, n) => n() }, limiters: { sensitiveActionRateLimiter: (_q, _r, n) => n() } });
        const app = express();
        for (const m of mounts) app.use(`/api${m.path.replace('/v1', '/v1')}`, ...m.handlers);
        server = http.createServer(app);
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1/files/${key}`;
    });
    after(async () => { await new Promise((r) => server?.close(r)); await fs.rm(dir, { recursive: true, force: true }); });
    const width = async (url) => (await sharp(Buffer.from(await (await fetch(url)).arrayBuffer())).metadata()).width;

    test('no ?w= gives the original; ?w=800 gives 800 px wide, smaller in bytes', async () => {
        assert.equal(await width(base), 2000);
        const full = (await (await fetch(base)).arrayBuffer()).byteLength;
        const small = (await (await fetch(`${base}?w=800`)).arrayBuffer()).byteLength;
        assert.equal(await width(`${base}?w=800`), 800);
        assert.ok(small < full, `${small} < ${full}`);
    });
    test('a picture is never enlarged, and widths outside 64..1600 or not numbers are ignored', async () => {
        assert.equal(await width(`${base}?w=1600`), 1600);
        assert.equal(await width(`${base}?w=10`), 2000);
        assert.equal(await width(`${base}?w=5000`), 2000);
        assert.equal(await width(`${base}?w=abc`), 2000);
    });
});
