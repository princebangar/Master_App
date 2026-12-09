import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../../../apps/api/app.js';
import { systemModule } from '../../../core/system/system.module.js';
import { quickCommerceModule } from '../quickCommerce.module.js';

test('the qc module is mounted under /api/v1/qc and answers its health check', async () => {
    const server = http.createServer(createApp({ modules: [systemModule, quickCommerceModule], rateLimit: false }));
    await new Promise((r) => server.listen(0, r));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/qc/health`);
        assert.equal(res.status, 200);
        assert.deepEqual((await res.json()).data, { module: 'qc', status: 'UP' });
    } finally { await new Promise((r) => server.close(r)); }
});
