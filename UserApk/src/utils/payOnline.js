import { api } from '../api/client';
import { mapOrder } from '../api/mappers';

/**
 * Opens the Razorpay sheet for a payment the server has created and returns what Razorpay answered.
 * The server decides whether the money really arrived (it checks the signature); the app only reports what Razorpay returned.
 * Throws a message the customer can read.
 */
export async function openRazorpay(payment, user, description) {
  let Checkout = null;
  try {
    Checkout = require('react-native-razorpay').default;
  } catch (_) {
    Checkout = null;
  }
  if (!Checkout || typeof Checkout.open !== 'function') {
    throw new Error('Online payment is not available in this version of the app. Please choose another way to pay.');
  }
  try {
    return await Checkout.open({
      key: payment.key,
      order_id: payment.orderId,
      amount: payment.amount,
      currency: payment.currency || 'INR',
      name: 'Aodo',
      description,
      prefill: { contact: user?.phone || '', name: user?.name || '', email: user?.email || '' },
      theme: { color: '#F5731F' },
    });
  } catch (e) {
    // closing the sheet or a failed payment: nothing was charged, and an unpaid order expires on the server
    throw new Error(paymentFailureMessage(e));
  }
}

/** Turns what Razorpay's sheet reports (sometimes a JSON string, sometimes "undefined") into a sentence for the customer. */
export function paymentFailureMessage(e) {
  const none = 'The payment was not completed. You have not been charged.';
  let d = e?.description;
  let obj = null;
  if (d && typeof d === 'object') obj = d;
  else if (typeof d === 'string') {
    try {
      obj = JSON.parse(d);
    } catch (_) {
      obj = null;
    }
  }
  const err = obj?.error || obj;
  const text = obj ? err?.description : d;
  const clean = typeof text === 'string' && text.trim() && text.trim() !== 'undefined' ? text.trim() : '';
  const closed = e?.code === 0 || e?.code === 'PAYMENT_CANCELLED' || /cancel/i.test(clean) || (err?.reason === 'payment_error' && !clean);
  if (closed) return 'Payment cancelled. You have not been charged.';
  return clean ? `${clean.replace(/[.\s]+$/, '')}. You have not been charged.` : none;
}

/** Pays for a placed order online and has the server verify it. Returns the paid order. */
export async function payOnline(vertical, order, payment, user) {
  const result = await openRazorpay(payment, user, `Order ${order.code || ''}`.trim());
  const base = vertical === 'qc' ? '/qc' : '/food';
  const d = await api(`${base}/orders/verify-payment`, {
    method: 'POST',
    body: {
      orderId: order.id,
      razorpayOrderId: result.razorpay_order_id,
      razorpayPaymentId: result.razorpay_payment_id,
      razorpaySignature: result.razorpay_signature,
    },
  });
  return mapOrder(d.order, vertical);
}
