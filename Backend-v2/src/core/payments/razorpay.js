import { config as defaultConfig } from '../../platform/config/env.js';
import { logger } from '../../platform/logger/logger.js';
import { credentials as defaultCredentials } from '../settings/credentials.js';
import { safeSignatureEqual, hmacSha256Hex } from '../../platform/util/safeCompare.js';
import { toPaise } from './capturedAmount.js';

/**
 * The Razorpay gateway. Everything that talks to Razorpay or checks its signatures goes through here, so the
 * rules are in one place and every other module can be tested with a fake gateway.
 *
 * KEYS come from the admin panel if saved there, else the environment (see core/settings/credentials.js), read
 * on every call so a key change takes effect without a redeploy.
 *
 * THE MOCK GATEWAY (fake orders, fake signatures, fake refunds) exists for local work and is opened by ONE thing:
 * `config.payments.mockGateway`, which is refused in production at boot. The old code opened it for "NODE_ENV is
 * not production OR the default-OTP flag is on", and the default-OTP flag is an SMS switch that is allowed in
 * production: so "do not send SMS" silently also meant "any client may claim an order is paid", and a refund of a
 * missing or `mock_` payment id returned a fabricated success while no money moved. A refund here is NEVER faked
 * unless the mock gateway is explicitly on.
 *
 * Signatures are compared in constant time.
 */

const errorMessage = (error) =>
    error?.error?.description || error?.error?.message || error?.description || error?.message || 'Razorpay request failed';

const loadSdk = async () => {
    try {
        return (await import('razorpay')).default;
    } catch {
        return null;
    }
};

export const MIN_ONLINE_PAYMENT_PAISE = 100;

export const createRazorpayGateway = ({
    config = defaultConfig,
    credentials = defaultCredentials,
    createClient = null, // (keyId, keySecret) => client; injected by tests
    mock = config.payments?.mockGateway === true,
    now = Date.now,
    log = logger,
} = {}) => {
    let sdk;
    const client = async () => {
        const { keyId, keySecret } = await credentials.razorpay();
        if (!keyId || !keySecret) return null;
        if (createClient) return createClient(keyId, keySecret);
        sdk ??= await loadSdk();
        return sdk ? new sdk({ key_id: keyId, key_secret: keySecret }) : null;
    };

    const gateway = {
        /** True when real keys are saved (or the mock gateway is on). */
        isConfigured: async () => {
            if (mock) return true;
            const { keyId, keySecret } = await credentials.razorpay();
            if (!keyId || !keySecret) return false;
            if (createClient) return true;
            sdk ??= await loadSdk();
            return Boolean(sdk);
        },

        keyId: async () => (await credentials.razorpay()).keyId,

        /** Create a gateway order the app opens its payment sheet with. `receipt` ties it to our order. */
        createCheckoutOrder: async ({ amountPaise, currency = 'INR', receipt = '' }) => {
            const paise = Math.round(Number(amountPaise) || 0);
            if (paise < MIN_ONLINE_PAYMENT_PAISE) throw new Error('Amount too low for online payment');

            if (mock) {
                return { key: 'rzp_test_mock', orderId: `mock_order_${now()}`, amount: paise, currency };
            }
            const rz = await client();
            if (!rz) throw new Error('Razorpay payment gateway is not configured');

            let order;
            try {
                order = await rz.orders.create({ amount: paise, currency, receipt: receipt ? String(receipt).slice(0, 40) : undefined });
            } catch (error) {
                const msg = errorMessage(error);
                log.error(`[Razorpay] order creation failed: ${msg}`);
                throw new Error(msg);
            }
            if (!order?.id) throw new Error('Razorpay order was created without an order id');
            return { key: await gateway.keyId(), orderId: String(order.id), amount: Number(order.amount) || paise, currency: order.currency || currency };
        },

        /**
         * A payment link the customer pays by scanning a QR / opening the short URL (cash-on-delivery collected by card or UPI at
         * the door). `referenceId` ties it to our order (also echoed in the webhook). Returns { id, shortUrl, expiresAt }.
         */
        createPaymentLink: async ({ amountPaise, referenceId, description = 'Order payment', customer = {}, expiresInMinutes = 30 }) => {
            const paise = Math.round(Number(amountPaise) || 0);
            if (paise < MIN_ONLINE_PAYMENT_PAISE) throw new Error('Amount too low for online payment');
            const expireBy = Math.floor(now() / 1000) + Math.max(16, expiresInMinutes) * 60; // Razorpay needs at least 15 minutes
            if (mock) return { id: `mock_plink_${now()}`, shortUrl: `https://rzp.test/mock/${now()}`, expiresAt: new Date(expireBy * 1000) };
            const rz = await client();
            if (!rz) throw new Error('Razorpay payment gateway is not configured');
            try {
                const link = await rz.paymentLink.create({
                    amount: paise, currency: 'INR', accept_partial: false, reference_id: String(referenceId).slice(0, 40), description: String(description).slice(0, 255),
                    customer: { name: String(customer.name || '').slice(0, 100) || undefined, contact: customer.phone ? String(customer.phone) : undefined },
                    notify: { sms: false, email: false }, reminder_enable: false, expire_by: expireBy,
                });
                if (!link?.id || !link.short_url) throw new Error('Razorpay created the link without an address');
                return { id: String(link.id), shortUrl: String(link.short_url), expiresAt: new Date(expireBy * 1000) };
            } catch (error) {
                const msg = errorMessage(error);
                log.error(`[Razorpay] payment link failed: ${msg}`);
                throw new Error(msg);
            }
        },

        /** The link as Razorpay sees it: the authority on whether it was paid, for how much, and by which payment. */
        fetchPaymentLink: async (linkId) => {
            if (!linkId) throw new Error('linkId is required');
            if (mock) return { id: linkId, status: 'created', amount_paid: 0, payments: [] };
            const rz = await client();
            if (!rz) throw new Error('Razorpay not configured');
            try {
                return await rz.paymentLink.fetch(String(linkId));
            } catch (error) {
                throw new Error(errorMessage(error));
            }
        },

        /** Stop a link from being paid. Resolves true when it is cancelled (or already was); false if Razorpay refused (it may have been paid). */
        cancelPaymentLink: async (linkId) => {
            if (!linkId) return false;
            if (mock) return true;
            const rz = await client();
            if (!rz) return false;
            try {
                await rz.paymentLink.cancel(String(linkId));
                return true;
            } catch (error) {
                log.warn(`[Razorpay] could not cancel link ${linkId}: ${errorMessage(error)}`);
                return false;
            }
        },

        /** Is this signature the one Razorpay would produce for orderId|paymentId? Constant time. */
        verifySignature: async (orderId, paymentId, signature) => {
            // The mock bypass marks a payment verified with no signature at all.
            if (mock && signature === 'mock_signature_bypass' && String(orderId || '').startsWith('mock_order_')) return true;
            const { keySecret } = await credentials.razorpay();
            if (!keySecret) return false;
            if (!orderId || !paymentId) return false;
            return safeSignatureEqual(hmacSha256Hex(keySecret, `${orderId}|${paymentId}`), String(signature || ''));
        },

        /** The payment as the gateway sees it: the authority on status and AMOUNT (a signature says nothing about either). */
        fetchPayment: async (paymentId) => {
            if (!paymentId) throw new Error('paymentId is required');
            const rz = await client();
            if (!rz) throw new Error('Razorpay not configured');
            try {
                return await rz.payments.fetch(String(paymentId));
            } catch (error) {
                throw new Error(errorMessage(error));
            }
        },

        /** Every payment attempt made against one gateway order: how the sweep finds a payment whose "I paid" call and webhook were both lost. */
        fetchOrderPayments: async (gatewayOrderId) => {
            if (!gatewayOrderId) throw new Error('gatewayOrderId is required');
            const rz = await client();
            if (!rz) throw new Error('Razorpay not configured');
            try {
                const res = await rz.orders.fetchPayments(String(gatewayOrderId));
                return Array.isArray(res?.items) ? res.items : [];
            } catch (error) {
                throw new Error(errorMessage(error));
            }
        },

        /**
         * Refund `amountRupees` of a captured payment. Never throws: returns { success, refundId, status } or
         * { success:false, error, status:'failed' }, so the caller records the outcome instead of losing it.
         */
        refund: async (paymentId, amountRupees, { reason = 'Order refund' } = {}) => {
            if (mock && (!paymentId || String(paymentId).startsWith('mock_'))) {
                const id = `mock_ref_${now()}`;
                return { success: true, refundId: id, status: 'processed', raw: { id, status: 'processed' } };
            }
            if (!paymentId) return { success: false, error: 'No payment to refund', status: 'failed' };
            const paise = toPaise(amountRupees);
            if (paise <= 0) return { success: false, error: 'Refund amount must be more than zero', status: 'failed' };
            const rz = await client();
            if (!rz) return { success: false, error: 'Razorpay is not configured on this server', status: 'failed' };
            try {
                const refund = await rz.payments.refund(String(paymentId), { amount: paise, notes: { reason, at: new Date(now()).toISOString() } });
                return { success: true, refundId: refund.id, status: refund.status || 'processed', raw: refund };
            } catch (error) {
                const msg = errorMessage(error);
                log.error(`[Razorpay] refund failed for ${paymentId}: ${msg}`);
                return { success: false, error: msg, status: 'failed' };
            }
        },

        /** Verify a webhook against the RAW request bytes. The signature is the only thing between a stranger and "this order is paid". */
        verifyWebhook: async (rawBody, signature) => {
            const { webhookSecret } = await credentials.razorpay();
            if (!webhookSecret || !signature || !rawBody) return false;
            return safeSignatureEqual(hmacSha256Hex(webhookSecret, rawBody), String(signature));
        },
    };

    return gateway;
};

export const razorpay = createRazorpayGateway();
