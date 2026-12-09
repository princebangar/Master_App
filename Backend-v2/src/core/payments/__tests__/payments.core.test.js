import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { toPaise, fromPaise, capturedAmountMatches } from '../capturedAmount.js';
import { safeSignatureEqual, hmacSha256Hex } from '../../../platform/util/safeCompare.js';
import { createCredentials } from '../../settings/credentials.js';
import { createRazorpayGateway } from '../razorpay.js';

const silent = { warn() {}, error() {}, info() {} };

describe('capturedAmount', () => {
    test('paise conversion has no float drift', () => {
        assert.equal(toPaise(899.99), 89999);
        assert.equal(toPaise(0.1 + 0.2), 30);
        assert.equal(fromPaise(89999), 899.99);
        assert.equal(toPaise('abc'), 0);
    });
    test('exact match passes; under/over/missing fail', () => {
        assert.equal(capturedAmountMatches(90000, 900).matches, true);
        assert.equal(capturedAmountMatches('90000', 900).matches, true);
        assert.equal(capturedAmountMatches(100, 900).reason, 'underpaid');
        assert.equal(capturedAmountMatches(100000, 900).reason, 'overpaid');
        for (const bad of [null, undefined, '', true, 'x', NaN]) {
            assert.equal(capturedAmountMatches(bad, 900).reason, 'captured_amount_missing');
        }
    });
    test('fractional totals compare in paise', () => {
        assert.equal(capturedAmountMatches(89999, 899.99).matches, true);
    });
});

describe('safeCompare', () => {
    test('equal strings pass; everything else fails', () => {
        const sig = hmacSha256Hex('s', 'data');
        assert.equal(safeSignatureEqual(sig, sig), true);
        assert.equal(safeSignatureEqual(sig, sig.slice(1)), false);
        assert.equal(safeSignatureEqual(sig, sig.replace(/.$/, sig.endsWith('a') ? 'b' : 'a')), false);
        assert.equal(safeSignatureEqual('', ''), false);
        assert.equal(safeSignatureEqual(sig, undefined), false);
        assert.equal(safeSignatureEqual(null, sig), false);
        assert.equal(safeSignatureEqual(123, 123), false);
    });
});

const fakeModel = (doc, { fail = false } = {}) => ({
    calls: 0,
    findById() {
        this.calls += 1;
        const self = this;
        return {
            select() { return this; },
            async lean() { if (fail && self.fail !== false) throw new Error('db down'); return doc; },
        };
    },
});

describe('credentials', () => {
    const env = { razorpay: { keyId: 'env_id', keySecret: 'env_secret', webhookSecret: 'env_wh' } };

    test('env is used when nothing is saved', async () => {
        const c = createCredentials({ config: env, Model: fakeModel(null), log: silent });
        const r = await c.razorpay();
        assert.deepEqual([r.keyId, r.keySecret, r.webhookSecret, r.source], ['env_id', 'env_secret', 'env_wh', 'env']);
    });
    test('master pair wins only when BOTH id and secret are saved', async () => {
        const half = createCredentials({ config: env, Model: fakeModel({ integrations: { razorpay: { keyId: 'm_id' } } }), log: silent });
        assert.equal((await half.razorpay()).keyId, 'env_id');
        const full = createCredentials({ config: env, Model: fakeModel({ integrations: { razorpay: { keyId: 'm_id', keySecret: 'm_sec' } } }), log: silent });
        const r = await full.razorpay();
        assert.deepEqual([r.keyId, r.keySecret, r.source], ['m_id', 'm_sec', 'master']);
        assert.equal(r.webhookSecret, 'env_wh'); // independent
    });
    test('caches for ttl, then re-reads', async () => {
        let t = 0;
        const m = fakeModel({});
        const c = createCredentials({ config: env, Model: m, now: () => t, ttlMs: 1000, log: silent });
        await c.razorpay(); await c.razorpay();
        assert.equal(m.calls, 1);
        t = 1001;
        await c.razorpay();
        assert.equal(m.calls, 2);
    });
    test('a failed read keeps the last good value and is not cached as "no keys"', async () => {
        let t = 0;
        const m = fakeModel({ integrations: { razorpay: { keyId: 'm_id', keySecret: 'm_sec' } } });
        const c = createCredentials({ config: env, Model: m, now: () => t, ttlMs: 10, log: silent });
        assert.equal((await c.razorpay()).keyId, 'm_id');
        m.fail = true; t = 100;
        const failing = { findById() { return { select() { return this; }, async lean() { throw new Error('down'); } }; } };
        const c2 = createCredentials({ config: env, Model: failing, now: () => t, ttlMs: 10, log: silent });
        assert.equal((await c2.razorpay()).keyId, 'env_id'); // nothing good yet -> env
    });
});

describe('razorpay gateway', () => {
    const creds = (over = {}) => ({ razorpay: async () => ({ keyId: 'k', keySecret: 'sec', webhookSecret: 'wh', ...over }) });
    const base = { config: { payments: { mockGateway: false } }, log: silent };

    test('verifySignature: correct passes, tampered/missing fail, mock bypass off by default', async () => {
        const g = createRazorpayGateway({ ...base, credentials: creds() });
        const good = hmacSha256Hex('sec', 'order_1|pay_1');
        assert.equal(await g.verifySignature('order_1', 'pay_1', good), true);
        assert.equal(await g.verifySignature('order_1', 'pay_2', good), false);
        assert.equal(await g.verifySignature('order_1', 'pay_1', ''), false);
        assert.equal(await g.verifySignature('mock_order_1', 'pay_1', 'mock_signature_bypass'), false);
        const none = createRazorpayGateway({ ...base, credentials: creds({ keySecret: '' }) });
        assert.equal(await none.verifySignature('order_1', 'pay_1', good), false);
    });
    test('mock bypass works only with mock on and a mock order id', async () => {
        const g = createRazorpayGateway({ ...base, mock: true, credentials: creds() });
        assert.equal(await g.verifySignature('mock_order_1', 'p', 'mock_signature_bypass'), true);
        assert.equal(await g.verifySignature('order_real', 'p', 'mock_signature_bypass'), false);
    });
    test('webhook verification uses the webhook secret over raw bytes', async () => {
        const g = createRazorpayGateway({ ...base, credentials: creds() });
        const raw = Buffer.from('{"event":"payment.captured"}');
        assert.equal(await g.verifyWebhook(raw, hmacSha256Hex('wh', raw)), true);
        assert.equal(await g.verifyWebhook(raw, hmacSha256Hex('other', raw)), false);
        assert.equal(await g.verifyWebhook(raw, undefined), false);
        const noSecret = createRazorpayGateway({ ...base, credentials: creds({ webhookSecret: '' }) });
        assert.equal(await noSecret.verifyWebhook(raw, hmacSha256Hex('', raw)), false);
    });
    test('createCheckoutOrder: rejects tiny amounts, needs config, returns provider order', async () => {
        const client = { orders: { create: async (p) => ({ id: 'order_X', amount: p.amount, currency: 'INR' }) } };
        const g = createRazorpayGateway({ ...base, credentials: creds(), createClient: () => client });
        await assert.rejects(() => g.createCheckoutOrder({ amountPaise: 50 }), /too low/);
        const o = await g.createCheckoutOrder({ amountPaise: 50000, receipt: 'FOD-1' });
        assert.deepEqual([o.orderId, o.amount, o.key], ['order_X', 50000, 'k']);
        const unconf = createRazorpayGateway({ ...base, credentials: creds({ keyId: '' }), createClient: () => client });
        await assert.rejects(() => unconf.createCheckoutOrder({ amountPaise: 50000 }), /not configured/);
        assert.equal(await unconf.isConfigured(), false);
    });
    test('refund is never faked outside mock mode', async () => {
        const g = createRazorpayGateway({ ...base, credentials: creds(), createClient: () => ({ payments: { refund: async () => { throw { error: { description: 'nope' } }; } } }) });
        assert.equal((await g.refund('', 100)).success, false);
        assert.equal((await g.refund('mock_pay_1', 100)).success, false);
        const failed = await g.refund('pay_1', 100);
        assert.deepEqual([failed.success, failed.error, failed.status], [false, 'nope', 'failed']);
        assert.equal((await g.refund('pay_1', 0)).success, false);
    });
    test('refund sends paise and reports provider result', async () => {
        let sent;
        const g = createRazorpayGateway({ ...base, credentials: creds(), createClient: () => ({ payments: { refund: async (id, p) => { sent = [id, p.amount]; return { id: 'rfnd_1', status: 'processed' }; } } }) });
        const r = await g.refund('pay_1', 123.45);
        assert.deepEqual(sent, ['pay_1', 12345]);
        assert.deepEqual([r.success, r.refundId], [true, 'rfnd_1']);
    });
    test('mock refund only when mock is on', async () => {
        const g = createRazorpayGateway({ ...base, mock: true, credentials: creds() });
        assert.equal((await g.refund('mock_pay_1', 10)).success, true);
    });
});
