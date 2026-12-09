import { get as getSetting } from '../settings/resolver.js';

/**
 * Which payment methods the customer app offers for an order, decided by the admin per module (Food, Quick Commerce).
 * Stored as the setting `orders.paymentMethods` = { cash, wallet, razorpay } (booleans). Unset = every method is on (the shipped behaviour).
 * Taxi keeps its own per-fare `allowedPaymentMethods` and is not covered here.
 */
export const PAYMENT_METHODS_KEY = 'orders.paymentMethods';
export const ORDER_PAYMENT_METHODS = Object.freeze(['cash', 'wallet', 'razorpay']);
export const PAYMENT_METHOD_LABELS = Object.freeze({ cash: 'Cash on delivery', wallet: 'Wallet', razorpay: 'Online (UPI / card)' });

export const normalizePaymentMethods = (raw) => {
    const v = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const m of ORDER_PAYMENT_METHODS) out[m] = v[m] !== false; // a method not named stays on
    if (!ORDER_PAYMENT_METHODS.some((m) => out[m])) throw new Error('Keep at least one payment method on, or customers cannot pay');
    return out;
};

export const WALLET_ENABLED_KEY = 'wallet.enabled';

/** Does the platform have a customer wallet? The admin's switch (default on). Unreadable means on, the shipped behaviour. */
export const isWalletEnabled = async () => {
    try {
        return (await getSetting(WALLET_ENABLED_KEY, {}))?.value !== false;
    } catch {
        return true;
    }
};

/** The methods that are on for a module, e.g. ['cash','wallet']. Falls back to all of them if the setting cannot be read. The wallet is dropped when the platform has no wallet. */
export const enabledPaymentMethods = async (vertical) => {
    const walletOn = await isWalletEnabled();
    try {
        const r = await getSetting(PAYMENT_METHODS_KEY, { vertical });
        return ORDER_PAYMENT_METHODS.filter((m) => normalizePaymentMethods(r?.value)[m] && (m !== 'wallet' || walletOn));
    } catch {
        return ORDER_PAYMENT_METHODS.filter((m) => m !== 'wallet' || walletOn);
    }
};

/** Express guard: the wallet routes answer 403 (WALLET_OFF) while the admin has the wallet switched off. */
export const requireWalletOn = (ApiError) => async (_req, _res, next) => {
    try {
        if (await isWalletEnabled()) return next();
        return next(ApiError.forbidden('The wallet is not available.', { code: 'WALLET_OFF' }));
    } catch (err) {
        return next(err);
    }
};

/** Throws a customer-readable 400 when the admin has switched this method off. */
export const assertPaymentMethodOn = async (vertical, method, ApiError) => {
    const on = await enabledPaymentMethods(vertical);
    if (!on.includes(method)) throw ApiError.badRequest(`${PAYMENT_METHOD_LABELS[method] || 'This payment method'} is not available right now. Choose another way to pay.`, { code: 'PAYMENT_METHOD_OFF', enabled: on });
};
