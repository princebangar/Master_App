import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestDb } from './helpers/testDb.js';
import { createApp } from '../apps/api/app.js';
import { modules } from '../src/registry.js';
import { signAccessToken } from '../src/core/auth/token.js';
import { Customer } from '../src/core/customers/customer.model.js';
import { settings as settingsResolver } from '../src/core/settings/resolver.js';
import { enabledPaymentMethods, isWalletEnabled } from '../src/core/orders/paymentMethods.js';

/** The admin's wallet switch: off means the customer apps have no wallet at all, and the server refuses it too. */
describe('wallet.enabled: the admin decides whether customers have a wallet', () => {
    let db; let server; let base; let token;
    const call = async (method, path, { auth = token, body } = {}) => {
        const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const setWallet = async (value) => { await settingsResolver.set('wallet.enabled', { level: 'global', value, updatedBy: 'test', reason: 'test' }); settingsResolver.invalidateCache(); };

    before(async () => {
        db = await startTestDb();
        await Customer.init();
        server = http.createServer(createApp({ modules, healthCheck: async () => ({ status: 'UP' }) }));
        await new Promise((r) => server.listen(0, r));
        base = `http://127.0.0.1:${server.address().port}/api/v1`;
    }, { timeout: 180000 });
    after(async () => { await new Promise((r) => server?.close(r)); await db?.stop(); });
    beforeEach(async () => {
        await db.clear();
        settingsResolver.invalidateCache();
        token = signAccessToken({ userId: String((await Customer.create({ phone: '9500000001' }))._id), role: 'USER' });
    });

    test('on by default: the public config says so, the wallet answers, and "wallet" is a payment method', async () => {
        assert.equal((await call('GET', '/app-config', { auth: null })).body.data.walletEnabled, true);
        assert.equal((await call('GET', '/food/user/wallet')).status, 200);
        assert.ok((await enabledPaymentMethods('food')).includes('wallet'));
    });

    test('switched off: the public config says so (a guest sees no wallet either), and the wallet routes answer 403 WALLET_OFF', async () => {
        await setWallet(false);
        assert.equal(await isWalletEnabled(), false);
        assert.equal((await call('GET', '/app-config', { auth: null })).body.data.walletEnabled, false);
        for (const [m, p] of [['GET', '/food/user/wallet'], ['GET', '/food/user/wallet/transactions'], ['POST', '/food/user/wallet/topup/order'], ['GET', '/food/user/cashback'], ['GET', '/qc/user/wallet']]) {
            const r = await call(m, p, { body: m === 'POST' ? { amount: 100 } : undefined });
            assert.equal(r.status, 403, `${m} ${p}`);
            assert.equal(r.body.code, 'WALLET_OFF', `${m} ${p}`);
        }
    });

    test('switched off: wallet is not a payment method in Food or Quick Commerce, and the checkout list says so', async () => {
        await setWallet(false);
        assert.ok(!(await enabledPaymentMethods('food')).includes('wallet'));
        assert.ok(!(await enabledPaymentMethods('quickCommerce')).includes('wallet'));
        const r = await call('GET', '/food/user/payment-methods');
        assert.equal(r.status, 200);
        assert.ok(!r.body.data.methods.includes('wallet'));
        assert.ok(r.body.data.methods.includes('cash'));
    });

    test('switched back on, everything returns', async () => {
        await setWallet(false);
        await setWallet(true);
        assert.equal((await call('GET', '/app-config', { auth: null })).body.data.walletEnabled, true);
        assert.equal((await call('GET', '/food/user/wallet')).status, 200);
        assert.ok((await enabledPaymentMethods('food')).includes('wallet'));
    });

    test('only an admin-level (global) setting; a non-boolean value is refused', async () => {
        await assert.rejects(settingsResolver.set('wallet.enabled', { level: 'global', value: 'maybe', updatedBy: 't', reason: 't' }));
        await assert.rejects(settingsResolver.set('wallet.enabled', { level: 'zone', scopeId: 'z1', value: false, updatedBy: 't', reason: 't' }));
    });
});
