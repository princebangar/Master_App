import { paymentFailureMessage } from '../src/utils/payOnline';

describe('what the customer reads when the Razorpay sheet does not finish', () => {
  test('closing the sheet (raw JSON with description "undefined") is a plain "cancelled", never JSON', () => {
    const raw = { code: 2, description: JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'undefined', source: 'customer', step: 'payment_authentication', reason: 'payment_error', metadata: {} } }) };
    expect(paymentFailureMessage(raw)).toBe('Payment cancelled. You have not been charged.');
  });

  test('a cancel code is a cancel', () => {
    expect(paymentFailureMessage({ code: 0, description: 'Payment Cancelled' })).toBe('Payment cancelled. You have not been charged.');
  });

  test('a real reason from the gateway is kept, with the reassurance', () => {
    const msg = paymentFailureMessage({ code: 2, description: JSON.stringify({ error: { description: 'Your payment was declined by the bank.' } }) });
    expect(msg).toBe('Your payment was declined by the bank. You have not been charged.');
  });

  test('a plain text description is kept', () => {
    expect(paymentFailureMessage({ description: 'Network error' })).toBe('Network error. You have not been charged.');
  });

  test('nothing useful at all still gives a calm sentence', () => {
    expect(paymentFailureMessage(undefined)).toBe('The payment was not completed. You have not been charged.');
    expect(paymentFailureMessage({ description: '' })).toBe('The payment was not completed. You have not been charged.');
  });
});
