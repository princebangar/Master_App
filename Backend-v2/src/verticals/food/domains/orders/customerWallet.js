import { ApiError } from '../../../../platform/errors/ApiError.js';
import { round2 } from '../../../../core/pricing/money.js';
import { credit, debit } from '../../../../core/wallet/customerWallet.js';

/**
 * Pay-with-wallet and refund-to-wallet on the customer's wallet (rupees), for orders. A thin adapter over the core wallet
 * (core/wallet/customerWallet.js): every move carries a `key`; a move whose key is already on the wallet changes nothing, so a retried
 * order or a repeated refund cannot double-spend or double-credit, and a debit cannot take the balance below zero.
 */
const orderMeta = (orderId) => ({ orderId: orderId && String(orderId) });

export const debitCustomerWallet = async (userId, rupees, { key, description = 'Order payment', orderId = null } = {}) => {
    const amount = round2(rupees);
    if (!(amount > 0)) throw ApiError.badRequest('Invalid wallet amount');
    const r = await debit(userId, amount, { referenceKey: key, description, metadata: orderMeta(orderId) });
    return { applied: r.applied };
};

export const creditCustomerWallet = async (userId, rupees, { key, description = 'Order refund', orderId = null, type = 'refund' } = {}) => {
    const amount = round2(rupees);
    if (!(amount > 0)) return { applied: false };
    const r = await credit(userId, amount, { referenceKey: key, type, description, metadata: orderMeta(orderId) });
    return { applied: r.applied };
};
