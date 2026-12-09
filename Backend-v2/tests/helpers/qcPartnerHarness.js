import http from 'node:http';
import { createApp } from '../../apps/api/app.js';
import { modules } from '../../src/registry.js';
import { createQuickCommerceModule } from '../../src/verticals/quickCommerce/quickCommerce.module.js';
import { createOtpService } from '../../src/core/otp/otp.js';
import { config } from '../../src/platform/config/env.js';

/** A real image header (PNG) padded out: passes the file-type check. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4n82AFWEXHbQSAJyVWoGKC0UPAAAAAElFTkSuQmCC', 'base64'); // a real 8x8 picture: uploads are decoded and re-encoded to WebP
export const JPG = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALwBMX3/2Q==', 'base64');
export const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 3)]);

/** multipart/form-data body from text fields and files: { name, filename, buffer, type }. Repeated field names are allowed. */
export const multipart = (fields = {}, files = []) => {
    const boundary = `----t${Math.random().toString(16).slice(2)}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
        for (const item of [].concat(v)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${item}\r\n`));
    }
    for (const f of files) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"; filename="${f.filename || 'x.png'}"\r\nContent-Type: ${f.type || 'image/png'}\r\n\r\n`), f.buffer, Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
};

/** A fake Razorpay: no network. Signatures are "sig:<order>:<payment>", the webhook signature is "good". */
export const makeGateway = () => {
    const g = {
        orders: 0, links: new Map(), refunds: [], payments: new Map(), failLink: false, cancelFails: false,
        isConfigured: async () => true,
        createCheckoutOrder: async ({ amountPaise }) => { g.orders += 1; return { key: 'rzp_test_key', orderId: `rzp_order_${g.orders}`, amount: amountPaise, currency: 'INR' }; },
        verifySignature: async (o, p, s) => s === `sig:${o}:${p}`,
        fetchPayment: async (id) => { const p = g.payments.get(id); if (!p) throw new Error('unknown payment'); return p; },
        refund: async () => ({ success: true, refundId: 'rfnd_1', status: 'processed' }),
        verifyWebhook: async (raw, sig) => sig === 'good' && Buffer.isBuffer(raw),
        capture: (orderId, paymentId, rupees) => { g.payments.set(paymentId, { id: paymentId, order_id: orderId, status: 'captured', amount: Math.round(rupees * 100) }); },
        createPaymentLink: async ({ amountPaise, referenceId }) => {
            if (g.failLink) throw new Error('gateway down');
            const id = `plink_${g.links.size + 1}`;
            g.links.set(id, { id, status: 'created', amount: amountPaise, amount_paid: 0, reference_id: referenceId, payments: [] });
            return { id, shortUrl: `https://rzp.test/${id}`, expiresAt: new Date(Date.now() + 30 * 60_000) };
        },
        fetchPaymentLink: async (id) => g.links.get(id),
        cancelPaymentLink: async (id) => { const l = g.links.get(id); if (!l || g.cancelFails || l.status === 'paid') return false; l.status = 'cancelled'; return true; },
        payLink: (id, rupees = null, paymentId = 'pay_qr_1') => {
            const l = g.links.get(id); const amount = rupees === null ? l.amount : Math.round(rupees * 100);
            Object.assign(l, { status: amount === l.amount ? 'paid' : 'created', amount_paid: amount, payments: [{ payment_id: paymentId, amount }] });
        },
    };
    return g;
};

/** The real app with a fake gateway and a one-time-code service that records the codes it "sends". */
export const startPartnerApp = async ({ gateway = makeGateway() } = {}) => {
    const sent = [];
    const otp = createOtpService({ sender: { send: async (m) => { sent.push(m); } }, config, cooldownMs: 0, maxPerHour: 1000 });
    const mods = modules.map((m) => (m.name === 'qc' ? createQuickCommerceModule({ gateway, otp }) : m));
    const server = http.createServer(createApp({ modules: mods, healthCheck: async () => ({ status: 'UP' }), rateLimit: false }));
    await new Promise((r) => server.listen(0, r));
    const root = `http://127.0.0.1:${server.address().port}/api/v1`;

    const call = async (method, path, { body, auth, headers = {}, mp } = {}) => {
        const h = { ...headers };
        if (auth) h.authorization = `Bearer ${auth}`;
        let payload;
        if (mp) { h['content-type'] = mp.contentType; payload = mp.body; } else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
        const res = await fetch(`${root}${path}`, { method, headers: h, body: payload });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        return { status: res.status, headers: res.headers, body: json, text };
    };
    return {
        call, sent, gateway, root,
        lastCode: () => sent.at(-1)?.code,
        close: () => new Promise((r) => server.close(r)),
    };
};
